/* B-spline evaluation and tessellation, and the conversion of a spline given by fit points into
 * one given by control points.
 */

/** Degree of every spline given by fit points, whatever its group 71 says. */
const FIT_POINTS_DEGREE = 3

/** Fit points closer to their predecessor than this fraction of the total chord length are
 * dropped, since two fit points at one parameter value make the interpolation system singular.
 */
const FIT_POINTS_COINCIDENCE = 1e-12

/** Points per knot span at which the tangent is sampled to measure how far the span turns. */
const SPAN_SAMPLES = 8

/** Distance, as a fraction of the whole curve's control polygon, the curve has to move before its
 * turning is measured again. Below it nothing is visible in float32 vertices, and at survey
 * coordinates the direction is not even computable: knots written as 0.0625, 0.0625, 0.0625,
 * 0.06250001 make a span 1e-10 long at 4e5, whose tangent is rounding noise reading as up to 180
 * degrees per sample, and which would otherwise be subdivided a dozen times over.
 */
const NEGLIGIBLE_SPAN = 1e-6


/** Tessellate a B-spline into a polyline, by the same criterion arcs are tessellated with: no
 * segment turns through more than `tessellationAngle`. Vertices therefore gather where the curve
 * bends, and a straight run is one segment however long it is.
 *
 * Each knot span is measured separately and its ends are always vertices, so a corner at a knot
 * (a degree 1 spline, or a knot of full multiplicity) is kept exactly. Within a span the tangent
 * direction is sampled at `SPAN_SAMPLES` points, its turning is accumulated, and the span gets
 * `ceil(turning / tessellationAngle)` segments, placed at equal steps of turning rather than of
 * the parameter. Turning is measured in the XY plane, which is what is drawn.
 *
 * //XXX weights are not applied: the parser does not read group 41, so a rational spline is drawn
 * as its non-rational counterpart.
 *
 * @param {number} degree B-spline degree.
 * @param {number[][]} points Control points, all of the same dimension, which is also the
 *  dimension of the result. At least two components.
 * @param {?number[]} knots Knot vector of `points.length + degree + 1` values. A uniform one when
 *  absent.
 * @param {number} tessellationAngle Largest turn of a segment, in radians.
 * @returns {number[][]} Polyline vertices, from the start of the curve to its end.
 */
export function TessellateBSpline(degree, points, knots, tessellationAngle) {
    const n = points.length
    if (degree < 1) {
        throw new Error("Degree must be at least 1 (linear)")
    }
    if (degree > n - 1) {
        throw new Error("Degree must be less than or equal to point count - 1")
    }
    if (!knots) {
        knots = []
        for (let i = 0; i < n + degree + 1; i++) {
            knots.push(i)
        }
    } else if (knots.length !== n + degree + 1) {
        throw new Error("Bad knot vector length")
    }
    if (!(tessellationAngle > 0)) {
        throw new Error("Tessellation angle must be positive")
    }

    let curveLength = 0
    for (let i = 1; i < n; i++) {
        curveLength += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
    }
    const negligibleLength = curveLength * NEGLIGIBLE_SPAN

    const result = []
    const evaluator = new DeBoorEvaluator(degree, points, knots)
    const params = new Float64Array(SPAN_SAMPLES + 1)
    const turning = new Float64Array(SPAN_SAMPLES + 1)
    for (let span = degree; span < n; span++) {
        const a = knots[span]
        const b = knots[span + 1]
        if (!(b > a)) {
            continue
        }
        /* The tangent the turning is measured from, and where the curve was when it was taken.
         * A sample is measured only once the curve has moved a visible distance from there:
         * where it barely moves its direction is rounding noise, and a corner too small to see
         * then counts as one turn rather than as noise at every sample within it.
         */
        let refTx = 0, refTy = 0, refX = 0, refY = 0, hasRef = false
        let end = null
        for (let i = 0; i <= SPAN_SAMPLES; i++) {
            const u = a + (b - a) * i / SPAN_SAMPLES
            params[i] = u
            evaluator.Evaluate(span, u)
            if (i === 0 && result.length === 0) {
                result.push(evaluator.Point())
            } else if (i === SPAN_SAMPLES) {
                end = evaluator.Point()
            }
            const {x, y, tx, ty} = evaluator
            let turn = 0
            if ((tx !== 0 || ty !== 0) &&
                (!hasRef || Math.hypot(x - refX, y - refY) > negligibleLength)) {

                if (hasRef) {
                    turn = Math.abs(Math.atan2(refTx * ty - refTy * tx, refTx * tx + refTy * ty))
                }
                refTx = tx
                refTy = ty
                refX = x
                refY = y
                hasRef = true
            }
            turning[i] = i > 0 ? turning[i - 1] + turn : 0
        }

        const total = turning[SPAN_SAMPLES]
        const numSegments = Math.max(1, Math.ceil(total / tessellationAngle))
        let i = 0
        for (let k = 1; k < numSegments; k++) {
            const target = total * k / numSegments
            while (turning[i + 1] < target) {
                i++
            }
            const f = (target - turning[i]) / (turning[i + 1] - turning[i])
            evaluator.Evaluate(span, params[i] + (params[i + 1] - params[i]) * f)
            result.push(evaluator.Point())
        }
        result.push(end)
    }
    return result
}

/** Evaluate a non-rational B-spline at a parameter value, in the knot vector's own units.
 * @param {number} u Parameter value, clamped to the curve's domain.
 * @param {number} degree B-spline degree.
 * @param {number[][]} points Control points.
 * @param {number[]} knots Knot vector of `points.length + degree + 1` values.
 * @returns {number[]} The point on the curve.
 */
export function EvaluateBSpline(u, degree, points, knots) {
    const n = points.length
    u = Math.min(Math.max(u, knots[degree]), knots[n])
    let span = degree
    while (span < n - 1 && !(u < knots[span + 1])) {
        span++
    }
    const evaluator = new DeBoorEvaluator(degree, points, knots)
    evaluator.Evaluate(span, u)
    return evaluator.Point()
}

/** De Boor's algorithm over the `degree + 1` control points that act on one knot span. It works
 * in a buffer allocated once per curve, since a tessellation evaluates a few dozen points per span
 * and a drawing may hold thousands of splines.
 */
class DeBoorEvaluator {
    constructor(degree, points, knots) {
        this.degree = degree
        this.points = points
        this.knots = knots
        this.dim = points[0].length
        this.d = new Float64Array((degree + 1) * this.dim)
        /* XY of the last evaluated point, and of a vector along the first derivative there (zero
         * where the derivative is).
         */
        this.x = 0
        this.y = 0
        this.tx = 0
        this.ty = 0
    }

    /** Evaluate the curve at `u`, which `knots[span] <= u <= knots[span + 1]` must hold for. */
    Evaluate(span, u) {
        const {degree: p, points, knots, dim, d} = this
        for (let j = 0; j <= p; j++) {
            const src = points[span - p + j]
            for (let k = 0; k < dim; k++) {
                d[j * dim + k] = src[k]
            }
        }
        for (let r = 1; r <= p; r++) {
            if (r === p) {
                /* The last two points of the second to last level span the tangent:
                 * C'(u) = p / (knots[span + 1] - knots[span]) * (d[p] - d[p - 1]).
                 */
                this.tx = d[p * dim] - d[(p - 1) * dim]
                this.ty = d[p * dim + 1] - d[(p - 1) * dim + 1]
            }
            for (let j = p; j >= r; j--) {
                const i = span - p + j
                const alpha = (u - knots[i]) / (knots[i + p + 1 - r] - knots[i])
                const o = j * dim
                for (let k = 0; k < dim; k++) {
                    d[o + k] = (1 - alpha) * d[o - dim + k] + alpha * d[o + k]
                }
            }
        }
        this.x = d[p * dim]
        this.y = d[p * dim + 1]
    }

    /** @returns {number[]} The last evaluated point. */
    Point() {
        const o = this.degree * this.dim
        return Array.from(this.d.subarray(o, o + this.dim))
    }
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
