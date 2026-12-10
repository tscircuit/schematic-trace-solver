import { expect, test } from "bun:test"
import { AvailableNetOrientationSolver } from "lib/solvers/AvailableNetOrientationSolver/AvailableNetOrientationSolver"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import type { InputProblem } from "lib/types/InputProblem"

type Point = { x: number; y: number }

/**
 * Issue #1457 repro.
 *
 *   u1 (0.215, 0.575) 1x1  -> pin `u1.gnd` on its left edge at (-0.285, 0.575)
 *   u2 (-0.7,   0.2 ) 1x0.4 -> blocks the direct leftward route, forcing the
 *                            GND label to be placed further left
 *   r2  (-1.2,  0.875) 0.4x0.6 -> bottom edge exactly at y = 0.575, so its pin
 *                                `r2.2` at (-1.2, 0.575) is only grazed by a
 *                                horizontal connector at y = 0.575
 *
 * The GND connector runs left from (-0.285, 0.575) and then down at x = -1.236,
 * so it passes straight through `r2.2`, which sits on a different net (IN_N).
 */
const R2_PIN_2: Point = { x: -1.2, y: 0.575 }

const buildInputProblem = (
  overrides: Partial<InputProblem> = {},
): InputProblem => ({
  chips: [
    {
      chipId: "u1",
      center: { x: 0.215, y: 0.575 },
      width: 1,
      height: 1,
      pins: [
        {
          pinId: "u1.gnd",
          x: -0.285,
          y: 0.575,
          _facingDirection: "x-",
        },
      ],
    },
    {
      chipId: "r2",
      center: { x: -1.2, y: 0.875 },
      width: 0.4,
      height: 0.6,
      pins: [
        {
          pinId: "r2.2",
          x: R2_PIN_2.x,
          y: R2_PIN_2.y,
          _facingDirection: "y-",
        },
      ],
    },
    {
      chipId: "u2",
      center: { x: -0.7, y: 0.2 },
      width: 1,
      height: 0.4,
      pins: [{ pinId: "u2.1", x: -0.7, y: 0.2, _facingDirection: "y-" }],
    },
  ],
  directConnections: [],
  netConnections: [
    { netId: "GND", pinIds: ["u1.gnd"] },
    { netId: "IN_N", pinIds: ["r2.2", "u2.1"] },
  ],
  availableNetLabelOrientations: {
    GND: ["y-"],
    IN_N: ["y-"],
  },
  ...overrides,
})

const solve = (inputProblem: InputProblem) => {
  const netLabelPlacements: NetLabelPlacement[] = [
    {
      globalConnNetId: "GND",
      netId: "GND",
      mspConnectionPairIds: [],
      pinIds: ["u1.gnd"],
      orientation: "x+",
      anchorPoint: { x: -0.285, y: 0.575 },
      width: 0.3,
      height: 0.45,
      center: { x: -0.285, y: 0.575 },
    },
  ]

  const solver = new AvailableNetOrientationSolver({
    inputProblem,
    traces: [],
    netLabelPlacements,
  })

  solver.solve()

  return solver.getOutput()
}

const segmentsTouchPoint = (
  segments: ReadonlyArray<readonly [Point, Point]>,
  target: Point,
) =>
  segments.some(([a, b]) => {
    const cross =
      (b.x - a.x) * (target.y - a.y) - (b.y - a.y) * (target.x - a.x)
    if (Math.abs(cross) > 1e-9) return false

    return (
      target.x >= Math.min(a.x, b.x) - 1e-9 &&
      target.x <= Math.max(a.x, b.x) + 1e-9 &&
      target.y >= Math.min(a.y, b.y) - 1e-9 &&
      target.y <= Math.max(a.y, b.y) + 1e-9
    )
  })

test("connector avoids a foreign pin endpoint it would otherwise cross", () => {
  const { traces } = solve(buildInputProblem())

  expect(traces).toHaveLength(1)
  expect(
    traces.some((trace) =>
      segmentsTouchPoint(
        trace.tracePath
          .slice(1)
          .map((point, index) => [trace.tracePath[index]!, point]),
        R2_PIN_2,
      ),
    ),
  ).toBe(false)
})

test("connector avoids a foreign pin endpoint on a vertical segment", () => {
  // Same obstacle layout, but the foreign pin now sits on the vertical leg of
  // the connector instead of the horizontal leg.
  const inputProblem = buildInputProblem({
    chips: [
      {
        chipId: "u1",
        center: { x: 0.215, y: 0.575 },
        width: 1,
        height: 1,
        pins: [
          {
            pinId: "u1.gnd",
            x: -0.285,
            y: 0.575,
            _facingDirection: "x-",
          },
        ],
      },
      {
        chipId: "r2",
        center: { x: -1.236, y: 0.675 },
        width: 0.4,
        height: 0.2,
        pins: [
          {
            pinId: "r2.2",
            x: -1.236,
            y: 0.3,
            _facingDirection: "y-",
          },
        ],
      },
      {
        chipId: "u2",
        center: { x: -0.7, y: 0.2 },
        width: 1,
        height: 0.4,
        pins: [{ pinId: "u2.1", x: -0.7, y: 0.2, _facingDirection: "y-" }],
      },
    ],
  })

  const foreignPin: Point = { x: -1.236, y: 0.3 }
  const { traces } = solve(inputProblem)

  expect(traces).toHaveLength(1)
  expect(
    traces.some((trace) =>
      segmentsTouchPoint(
        trace.tracePath
          .slice(1)
          .map((point, index) => [trace.tracePath[index]!, point]),
        foreignPin,
      ),
    ),
  ).toBe(false)
})

test("connector may cross a pin that shares its net", () => {
  // Join r2.2 onto the GND net so the pin is no longer foreign. The
  // connector is then allowed to pass through it.
  const inputProblem = buildInputProblem({
    directConnections: [{ pinIds: ["u1.gnd", "r2.2"] }],
  })

  const { traces } = solve(inputProblem)

  expect(traces).toHaveLength(1)
  expect(
    traces.some((trace) =>
      segmentsTouchPoint(
        trace.tracePath
          .slice(1)
          .map((point, index) => [trace.tracePath[index]!, point]),
        R2_PIN_2,
      ),
    ),
  ).toBe(true)
})
