/* B-spline evaluation, and the conversion of a spline given by fit points into one given by control
 * points.
 */

/** Degree of every spline given by fit points, whatever its group 71 says. */
const FIT_POINTS_DEGREE = 3

/** Fit points closer to their predecessor than this fraction of the total chord length are
 * dropped, since two fit points at one parameter value make the interpolation system singular.
 */
const FIT_POINTS_COINCIDENCE = 1e-12


/** Get a point on a B-spline.
 * https://github.com/thibauts/b-spline
 * @param {number} t Point position on spline, [0..1].
 * @param {number} degree B-spline degree.
 * @param {number[][]} points Control points. Each point should have the same dimension which
 *  defines dimension of the result.
 * @param {?number[]} knots Knot vector. Should have size `points.length + degree + 1`. Default
 *  is uniform spline.
 * @param {?number[]} weights Optional weights vector.
 * @returns {number[]} Resulting point on the specified position.
 */
export function InterpolateBSpline(t, degree, points, knots = null, weights = null) {
    let i, j, s, l             // function-scoped iteration variables
    const n = points.length    // points count
    const d = points[0].length // point dimensionality

    if (degree < 1) {
        throw new Error("Degree must be at least 1 (linear)")
    }
    if (degree > (n - 1)) {
        throw new Error("Degree must be less than or equal to point count - 1")
    }

    if (!weights) {
        // build weight vector of length [n]
        weights = []
        for (i = 0; i < n; i++) {
            weights[i] = 1
        }
    }

    if (!knots) {
        // build knot vector of length [n + degree + 1]
        knots = []
        for (i = 0; i < n + degree + 1; i++) {
            knots[i] = i
        }
    } else {
        if (knots.length !== n + degree + 1) {
            throw new Error("Bad knot vector length")
        }
    }

    const domain = [
        degree,
        knots.length - 1 - degree
    ]

    // remap t to the domain where the spline is defined
    const low  = knots[domain[0]]
    const high = knots[domain[1]]
    t = t * (high - low) + low

    if (t < low) {
        t = low
    } else if (t > high) {
        t = high
    }

    // find s (the spline segment) for the [t] value provided
    for (s = domain[0]; s < domain[1]; s++) {
        if (t >= knots[s] && t <= knots[s + 1]) {
            break
        }
    }

    // convert points to homogeneous coordinates
    const v = []
    for (i = 0; i < n; i++) {
        v[i] = []
        for (j = 0; j < d; j++) {
            v[i][j] = points[i][j] * weights[i]
        }
        v[i][d] = weights[i]
    }

    // l (level) goes from 1 to the curve degree + 1
    let alpha
    for (l = 1; l <= degree + 1; l++) {
        // build level l of the pyramid
        for (i = s; i > s - degree - 1 + l; i--) {
            alpha = (t - knots[i]) / (knots[i + degree + 1 - l] - knots[i])
            // interpolate each component
            for (j = 0; j < d + 1; j++) {
                v[i][j] = (1 - alpha) * v[i - 1][j] + alpha * v[i][j]
            }
        }
    }

    // convert back to cartesian and return
    const result = []
    for (i = 0; i < d; i++) {
        result[i] = v[s][i] / v[s][d]
    }
    return result
}

/** Convert a spline given by fit points into the cubic B-spline passing through them, the way
 * AutoCAD and BricsCAD do: global interpolation with chord-length parametrization and "natural"
 * knots (the interior parameters themselves), so the curve passes through each fit point at a
 * knot. The two missing equations come from the end conditions — the given end tangent where there
 * is one, scaled to the total chord length, otherwise a zero second derivative.
 *
 * Source: ezdxf `fit_points_to_cad_cv()` (`ezdxf/math/bspline.py`), after Piegl & Tiller, "The
 * NURBS Book", 9.2.2. With natural knots every row of the system has at most three non-zero
 * coefficients, so it is solved as a tridiagonal one, in linear time.
 *
 * Points are taken in three dimensions, because the chord lengths that parametrize the curve are
 * three-dimensional.
 *
 * @param {Array<{x: number, y: number, z: ?number}>} fitPoints Points the curve passes through.
 * @param {?{x: number, y: number, z: ?number}} startTangent Start tangent direction, any length.
 * @param {?{x: number, y: number, z: ?number}} endTangent End tangent direction, any length.
 * @returns {?{degree: number, controlPoints: number[][], knots: number[]}} Control points as
 *  `[x, y, z]` triples and a clamped knot vector over [0, 1]. Null when fewer than two distinct
 *  fit points remain.
 */
export function FitPointsToBSpline(fitPoints, startTangent = null, endTangent = null) {
    const points = DistinctPoints(fitPoints)
    if (points === null) {
        return null
    }
    const n = points.length - 1
    const p = FIT_POINTS_DEGREE

    const chords = []
    let totalLength = 0
    for (let i = 1; i <= n; i++) {
        const d = Distance(points[i - 1], points[i])
        chords.push(d)
        totalLength += d
    }
    const params = [0]
    let s = 0
    for (let i = 1; i < n; i++) {
        s += chords[i - 1]
        params.push(s / totalLength)
    }
    params.push(1)

    const knots = [0, 0, 0, 0]
    for (let i = 1; i < n; i++) {
        knots.push(params[i])
    }
    knots.push(1, 1, 1, 1)

    /* Control points P[0..n+2]. The first and the last are the end fit points, and the n + 1
     * between them are the unknowns, solved from one end condition, the n - 1 interior fit points
     * and the other end condition.
     */
    const first = points[0]
    const last = points[n]
    const sub = [], diag = [], sup = [], rhs = []

    const startDir = Direction(startTangent)
    if (startDir) {
        /* C'(0) = p / u[p+1] * (P1 - P0), set to the tangent scaled to the total chord length. */
        const scale = totalLength * knots[p + 1] / p
        sub.push(0)
        diag.push(1)
        sup.push(0)
        rhs.push(Add(first, startDir, scale))
    } else {
        /* C''(0) = 0, i.e. P0 / u1 - P1 * (u1 + u2) / (u1 * u2) + P2 / u2 = 0, NURBS Book (3.9). */
        const u1 = knots[p + 1]
        const u2 = knots[p + 2]
        sub.push(0)
        diag.push(-(u1 + u2) / (u1 * u2))
        sup.push(1 / u2)
        rhs.push(Scale(first, -1 / u1))
    }

    /* Interior fit point k lies at knot u[k + p], where only the basis functions of P[k],
     * P[k + 1] and P[k + 2] are non-zero.
     */
    for (let k = 1; k < n; k++) {
        const basis = BasisFunctions(k + p, params[k], p, knots)
        sub.push(basis[0])
        diag.push(basis[1])
        sup.push(basis[2])
        rhs.push(points[k].slice())
    }

    const endDir = Direction(endTangent)
    if (endDir) {
        /* C'(1) = p / (1 - u[m-p-1]) * (P[n+2] - P[n+1]). */
        const scale = totalLength * (1 - knots[knots.length - p - 2]) / p
        sub.push(0)
        diag.push(1)
        sup.push(0)
        rhs.push(Add(last, endDir, -scale))
    } else {
        /* C''(1) = 0, mirrored from the start, NURBS Book (3.10). */
        const v1 = 1 - knots[knots.length - p - 2]
        const v2 = 1 - knots[knots.length - p - 3]
        sub.push(1 / v2)
        diag.push(-(v1 + v2) / (v1 * v2))
        sup.push(0)
        rhs.push(Scale(last, -1 / v1))
    }

    const inner = SolveTridiagonal(sub, diag, sup, rhs)
    if (inner === null) {
        return null
    }
    return {
        degree: p,
        controlPoints: [first, ...inner, last],
        knots
    }
}

/** @returns {?number[][]} Fit points as `[x, y, z]` with coincident neighbours dropped, null if
 *  fewer than two remain.
 */
function DistinctPoints(fitPoints) {
    if (!fitPoints || fitPoints.length < 2) {
        return null
    }
    const all = fitPoints.map(p => [p.x, p.y, p.z ?? 0])
    let totalLength = 0
    for (let i = 1; i < all.length; i++) {
        totalLength += Distance(all[i - 1], all[i])
    }
    if (!(totalLength > 0)) {
        return null
    }
    const tolerance = totalLength * FIT_POINTS_COINCIDENCE
    const result = [all[0]]
    for (let i = 1; i < all.length; i++) {
        if (Distance(result[result.length - 1], all[i]) > tolerance) {
            result.push(all[i])
        }
    }
    if (result.length < 2) {
        return null
    }
    /* A dropped last point would leave the curve ending short of it. */
    result[result.length - 1] = all[all.length - 1]
    return result
}

/** Non-zero basis functions at `u`, NURBS Book algorithm A2.2.
 * @param {number} span Knot span index, `knots[span] <= u < knots[span + 1]`.
 * @param {number} u Parameter value.
 * @param {number} p Degree.
 * @param {number[]} knots Knot vector.
 * @returns {number[]} Values of N[span - p] .. N[span] at `u`.
 */
function BasisFunctions(span, u, p, knots) {
    const N = [1]
    const left = [], right = []
    for (let j = 1; j <= p; j++) {
        left[j] = u - knots[span + 1 - j]
        right[j] = knots[span + j] - u
        let saved = 0
        for (let r = 0; r < j; r++) {
            const temp = N[r] / (right[r + 1] + left[j - r])
            N[r] = saved + right[r + 1] * temp
            saved = left[j - r] * temp
        }
        N[j] = saved
    }
    return N
}

/** Thomas algorithm over vector right-hand sides. Row i reads
 * `sub[i] * x[i-1] + diag[i] * x[i] + sup[i] * x[i+1] = rhs[i]`.
 * @returns {?number[][]} The solution, null if a pivot vanishes.
 */
function SolveTridiagonal(sub, diag, sup, rhs) {
    const size = diag.length
    const c = new Array(size)
    const d = new Array(size)
    let pivot = diag[0]
    for (let i = 0; i < size; i++) {
        if (i > 0) {
            pivot = diag[i] - sub[i] * c[i - 1]
        }
        if (pivot === 0 || !Number.isFinite(pivot)) {
            return null
        }
        c[i] = sup[i] / pivot
        d[i] = rhs[i].map((value, j) => (value - (i > 0 ? sub[i] * d[i - 1][j] : 0)) / pivot)
    }
    for (let i = size - 2; i >= 0; i--) {
        d[i] = d[i].map((value, j) => value - c[i] * d[i + 1][j])
    }
    return d
}

/** @returns {?number[]} Unit vector along `v`, null if it is absent or zero. */
function Direction(v) {
    if (!v) {
        return null
    }
    const x = v.x ?? 0, y = v.y ?? 0, z = v.z ?? 0
    const length = Math.hypot(x, y, z)
    if (!(length > 0) || !Number.isFinite(length)) {
        return null
    }
    return [x / length, y / length, z / length]
}

function Distance(a, b) {
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

function Add(a, b, factor) {
    return a.map((value, i) => value + b[i] * factor)
}

function Scale(a, factor) {
    return a.map(value => value * factor)
}
