import { expect, test } from "bun:test"
import { getRectBounds } from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/geometry"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"

// Exact solver input from tscircuit/schematic-trace-solver#592
// (bug-report-20260706T190843Z)
const issue592Input: InputProblem = {
  chips: [
    {
      chipId: "schematic_component_0",
      center: { x: 0, y: 0 },
      width: 1.2000000000000002,
      height: 1,
      pins: [
        { pinId: "U1.1", x: -0.6000000000000001, y: 0.30000000000000004 },
        { pinId: "U1.2", x: -0.6000000000000001, y: 0.10000000000000003 },
        { pinId: "U1.3", x: -0.6000000000000001, y: -0.09999999999999998 },
        { pinId: "U1.4", x: -0.6000000000000001, y: -0.30000000000000004 },
        { pinId: "U1.5", x: 0.6000000000000001, y: -0.30000000000000004 },
        { pinId: "U1.6", x: 0.6000000000000001, y: -0.10000000000000003 },
        { pinId: "U1.7", x: 0.6000000000000001, y: 0.09999999999999998 },
        { pinId: "U1.8", x: 0.6000000000000001, y: 0.30000000000000004 },
      ],
    },
    {
      chipId: "schematic_component_1",
      center: { x: -1.9000000000000001, y: 0 },
      width: 1.2000000000000002,
      height: 1,
      pins: [
        { pinId: "U2.1", x: -2.5, y: 0.30000000000000004 },
        { pinId: "U2.2", x: -2.5, y: 0.10000000000000003 },
        { pinId: "U2.3", x: -2.5, y: -0.09999999999999998 },
        { pinId: "U2.4", x: -2.5, y: -0.30000000000000004 },
        { pinId: "U2.5", x: -1.3, y: -0.30000000000000004 },
        { pinId: "U2.6", x: -1.3, y: -0.10000000000000003 },
        { pinId: "U2.7", x: -1.3, y: 0.09999999999999998 },
        { pinId: "U2.8", x: -1.3, y: 0.30000000000000004 },
      ],
    },
  ],
  directConnections: [
    { pinIds: ["U2.1", "U1.1"], netId: ".U2 > .pin1 to U1.pin1" },
    { pinIds: ["U2.2", "U1.4"], netId: ".U2 > .pin2 to U1.pin4" },
  ],
  netConnections: [],
  availableNetLabelOrientations: {},
  maxMspPairDistance: 2.4,
}

test("issue #592: trace-anchored net labels on adjacent pins maintain visible separation", () => {
  const solver = new SchematicTracePipelineSolver(issue592Input)
  solver.solve()

  expect(solver.solved).toBe(true)

  const output = solver.netLabelToTraceSolver!.getOutput()
  expect(output.traces).toHaveLength(2)
  expect(output.netLabelPlacements).toHaveLength(2)

  const [first, second] = output.netLabelPlacements
  const firstBounds = getRectBounds(first!.center, first!.width, first!.height)
  const secondBounds = getRectBounds(
    second!.center,
    second!.width,
    second!.height,
  )

  const gapX = Math.max(
    firstBounds.minX - secondBounds.maxX,
    secondBounds.minX - firstBounds.maxX,
  )
  const gapY = Math.max(
    firstBounds.minY - secondBounds.maxY,
    secondBounds.minY - firstBounds.maxY,
  )

  expect(Math.max(gapX, gapY)).toBeGreaterThan(0.01)
})
