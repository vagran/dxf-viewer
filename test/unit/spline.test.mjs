/** Spline math: B-spline evaluation, and the conversion of a SPLINE given by fit points alone into
 * control points and knots (#183).
 *
 * The reference values are ezdxf's `fit_points_to_cad_cv()`, which follows AutoCAD and BricsCAD;
 * the rest are properties any interpolating curve has to have, so they hold whoever is right
 * about the end conditions.
 */
import {test} from "node:test"
import assert from "node:assert"

import {FitPointsToBSpline, InterpolateBSpline} from "../../src/math/Spline.js"

const P = (x, y, z = 0) => ({x, y, z})

function AssertPointsClose(actual, expected, tolerance, message) {
    assert.strictEqual(actual.length, expected.length, `${message}: point count`)
    for (let i = 0; i < actual.length; i++) {
        for (let j = 0; j < expected[i].length; j++) {
            assert.ok(Math.abs(actual[i][j] - expected[i][j]) < tolerance,
                      `${message}: point ${i}[${j}] is ${actual[i][j]}, expected ` +
                      `${expected[i][j]}`)
        }
    }
}

function Evaluate(spline, t) {
    return InterpolateBSpline(t, spline.degree, spline.controlPoints, spline.knots)
}

/** Deterministic pseudo-random sequence in [0, 1), so a failure reproduces. */
function* Random(seed) {
    let state = seed
    for (;;) {
        state = (state * 1103515245 + 12345) % 2147483648
        yield state / 2147483648
    }
}

const ISSUE_FIT_POINTS = [P(0, 0), P(30, 40), P(60, -10), P(90, 30)]

test("fit points with no end tangents match ezdxf", () => {
    const spline = FitPointsToBSpline(ISSUE_FIT_POINTS)
    assert.strictEqual(spline.degree, 3)
    AssertPointsClose(spline.controlPoints, [
        [0, 0, 0],
        [10.4500900364, 22.0582926026, 0],
        [33.0869745326, 69.8407538148, 0],
        [56.9130254674, -39.8407538148, 0],
        [79.5499099636, 7.9417073974, 0],
        [90, 30, 0]
    ], 1e-9, "control points")
    AssertPointsClose([spline.knots], [[0, 0, 0, 0, 0.315836977663, 0.684163022337, 1, 1, 1, 1]],
                      1e-12, "knots")
})

test("fit points with end tangents match ezdxf", () => {
    const spline = FitPointsToBSpline(ISSUE_FIT_POINTS, P(1, 0), P(0, 1))
    AssertPointsClose(spline.controlPoints, [
        [0, 0, 0],
        [16.6666666667, 0, 0],
        [31.1517403677, 82.7455060776, 0],
        [52.046315823, -45.9435622683, 0],
        [90, 13.3333333333, 0],
        [90, 30, 0]
    ], 1e-9, "control points")
})

test("fit points are parametrized by three-dimensional chord length", () => {
    const spline = FitPointsToBSpline([P(0, 0, 0), P(10, 0, 0), P(10, 5, 3)], P(0, 2), P(3, 4))
    AssertPointsClose(spline.controlPoints, [
        [0, 0, 0],
        [0, 3.3333333333, 0],
        [13.9154759474, -3.925956611, -2.5724787771],
        [8.833809621, 3.4450794947, 3],
        [10, 5, 3]
    ], 1e-9, "control points")
})

test("the curve passes through every fit point, however uneven their spacing", () => {
    const random = Random(183)
    const fitPoints = []
    let x = 0
    for (let i = 0; i < 200; i++) {
        /* Steps spanning six orders of magnitude, which is what makes the system ill-conditioned
         * if anything does.
         */
        x += 10 ** (random.next().value * 6 - 3)
        fitPoints.push(P(x, random.next().value * 100 - 50))
    }
    for (const tangents of [[null, null], [P(1, 1), P(1, -1)]]) {
        const spline = FitPointsToBSpline(fitPoints, ...tangents)
        assert.strictEqual(spline.controlPoints.length, fitPoints.length + 2)
        /* Each fit point lies at a knot: the end ones at the clamped ends, the interior ones at the
         * interior knots in order.
         */
        const params = [0, ...spline.knots.slice(4, -4), 1]
        assert.strictEqual(params.length, fitPoints.length)
        for (let i = 0; i < fitPoints.length; i++) {
            const point = Evaluate(spline, params[i])
            const expected = fitPoints[i]
            assert.ok(Math.hypot(point[0] - expected.x, point[1] - expected.y) < 1e-6,
                      `fit point ${i} (${expected.x}, ${expected.y}) evaluates to ` +
                      `(${point[0]}, ${point[1]})`)
        }
    }
})

test("with no end tangents the curve ends with zero curvature", () => {
    const spline = FitPointsToBSpline(ISSUE_FIT_POINTS)
    const h = 1e-5
    const SecondDifference = t => {
        const [a, b, c] = [t - h, t, t + h].map(u => Evaluate(spline, u))
        return Math.hypot(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1]) / (h * h)
    }
    /* Not 0.5: this curve is point-symmetric, so its middle is an inflection point. */
    const interior = SecondDifference(0.25)
    assert.ok(interior > 100, `the curve is curved inside: ${interior}`)
    assert.ok(SecondDifference(h) < interior * 1e-3, "near the start")
    assert.ok(SecondDifference(1 - h) < interior * 1e-3, "near the end")
})

test("with end tangents the curve leaves and arrives along them, whatever their length", () => {
    const start = P(0, 5)
    const end = P(-0.2, 0)
    const spline = FitPointsToBSpline(ISSUE_FIT_POINTS, start, end)
    const h = 1e-6
    const Along = (a, b, direction, message) => {
        const dx = b[0] - a[0], dy = b[1] - a[1]
        const length = Math.hypot(dx, dy)
        const directionLength = Math.hypot(direction.x, direction.y)
        const cos = (dx * direction.x + dy * direction.y) / (length * directionLength)
        assert.ok(cos > 1 - 1e-9, `${message}: cos ${cos}`)
    }
    Along(Evaluate(spline, 0), Evaluate(spline, h), start, "start")
    Along(Evaluate(spline, 1 - h), Evaluate(spline, 1), end, "end")
    AssertPointsClose([spline.controlPoints[0], spline.controlPoints.at(-1)],
                      [[0, 0, 0], [90, 30, 0]], 1e-12, "end points")
})

test("two fit points make a straight segment", () => {
    const spline = FitPointsToBSpline([P(1, 2), P(7, 10)])
    for (let i = 0; i <= 10; i++) {
        const [x, y] = Evaluate(spline, i / 10)
        assert.ok(Math.abs((x - 1) * 8 - (y - 2) * 6) < 1e-9, `(${x}, ${y}) is off the line`)
    }
    AssertPointsClose([Evaluate(spline, 0), Evaluate(spline, 1)], [[1, 2, 0], [7, 10, 0]], 1e-12,
                      "end points")
})

test("coincident consecutive fit points are dropped", () => {
    const expected = FitPointsToBSpline([P(0, 0), P(10, 5), P(20, 0)])
    const repeated = FitPointsToBSpline([P(0, 0), P(0, 0), P(10, 5), P(10, 5), P(20, 0),
                                         P(20, 0)])
    AssertPointsClose(repeated.controlPoints, expected.controlPoints, 1e-12, "control points")
    assert.deepStrictEqual(repeated.knots, expected.knots)
})

test("fewer than two distinct fit points give no curve", () => {
    assert.strictEqual(FitPointsToBSpline(undefined), null)
    assert.strictEqual(FitPointsToBSpline([]), null)
    assert.strictEqual(FitPointsToBSpline([P(1, 1)]), null)
    assert.strictEqual(FitPointsToBSpline([P(1, 1), P(1, 1), P(1, 1)]), null)
})

test("a zero end tangent counts as absent", () => {
    const expected = FitPointsToBSpline(ISSUE_FIT_POINTS)
    const zero = FitPointsToBSpline(ISSUE_FIT_POINTS, P(0, 0), P(0, 0))
    AssertPointsClose(zero.controlPoints, expected.controlPoints, 1e-12, "control points")
})

test("InterpolateBSpline clamps to the end control points on an open uniform knot vector", () => {
    const points = [[0, 0], [20, 40], [40, 0], [60, 40], [80, 0]]
    const knots = [0, 0, 0, 0, 1, 2, 2, 2, 2]
    AssertPointsClose([InterpolateBSpline(0, 3, points, knots),
                       InterpolateBSpline(1, 3, points, knots)],
                      [[0, 0], [80, 0]], 1e-12, "end points")
    /* Symmetric control polygon, symmetric knots: the middle of the curve is on the axis. */
    assert.ok(Math.abs(InterpolateBSpline(0.5, 3, points, knots)[0] - 40) < 1e-12)
})
