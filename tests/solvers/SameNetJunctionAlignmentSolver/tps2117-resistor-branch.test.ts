import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import { SameNetJunctionAlignmentSolver } from "lib/solvers/SameNetJunctionAlignmentSolver/SameNetJunctionAlignmentSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import type { InputPin, InputProblem } from "lib/types/InputProblem"
import { getVisibleTraceLength } from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"

// External VIN1 wires from the TPS2117 functional diagram, translated so the
// primary supply pin is at the origin. MODE shares the supply's first stub.
const point = (x: number, y: number) => ({ x, y })
const primary = {
  chipId: "Primary",
  pinId: "Primary.1",
  ...point(0, 0),
  _facingDirection: "x+",
} as const
const vin = {
  chipId: "U1",
  pinId: "U1.VIN1",
  ...point(2.213333, 0.13),
  _facingDirection: "x-",
} as const
const mode = { ...vin, pinId: "U1.MODE", y: -1.568333 }
const r1 = {
  chipId: "R1",
  pinId: "R1.1",
  ...point(1.193878, -0.16),
  _facingDirection: "y+",
} as const
const junction = point(r1.x, vin.y)
const trace = (
  end: SolvedTracePath["pins"][number],
  bends: ReturnType<typeof point>[],
): SolvedTracePath => ({
  mspPairId: end.pinId,
  mspConnectionPairIds: [end.pinId],
  pins: [primary, end],
  pinIds: [primary.pinId, end.pinId],
  dcConnNetId: "VIN1",
  globalConnNetId: "VIN1",
  tracePath: [point(0, 0), ...bends, point(end.x, end.y)],
})

function fixture() {
  const traces = [
    trace(vin, [point(0.16, 0), point(0.16, vin.y)]),
    trace(r1, [point(r1.x, 0)]),
    trace(mode, [
      point(0.16, 0),
      point(0.16, -5.06),
      point(1.893333, -5.06),
      point(1.893333, mode.y),
    ]),
  ]
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "Primary",
        center: point(-0.5, 0),
        width: 1,
        height: 0.95,
        pins: [primary],
      },
      {
        chipId: "U1",
        center: point(vin.x + 0.5, -0.75),
        width: 1,
        height: 3,
        pins: [vin, mode],
      },
      {
        chipId: "R1",
        symbolName: "resistor_down",
        center: point(r1.x, r1.y - 0.47),
        width: 0.269455,
        height: 0.94,
        pins: [r1],
      },
    ],
    directConnections: traces.map((t) => ({
      pinIds: [t.pins[0].pinId, t.pins[1].pinId],
    })),
    netConnections: [],
    availableNetLabelOrientations: {},
  }
  return {
    inputProblem,
    traces,
    netLabelPlacements: [],
    netLabelConnectorTraceIds: new Set<string>(),
  }
}

test("R1 runs beside VIN1 before returning to the primary supply", async () => {
  const input = fixture()
  const solver = new SameNetJunctionAlignmentSolver(input)
  solver.solve()
  await expect(solver).toMatchSolverSnapshot(import.meta.path)
  const traces = solver.getOutput().traces
  const branch = traces.find((t) => t.pinIds.includes(r1.pinId))!
  expect(branch.tracePath).toEqual([
    point(primary.x, primary.y),
    point(r1.x, primary.y),
    point(r1.x, r1.y),
  ])
  expect(tracePathContainsPoint(branch.tracePath, junction)).toBe(false)
  expect(
    getVisibleTraceLength(input.traces) - getVisibleTraceLength(traces),
  ).toBeCloseTo(0, 6)
  for (const pin of [primary, vin, mode, r1])
    expect(traces.some((t) => tracePathContainsPoint(t.tracePath, pin))).toBe(
      true,
    )
})

test("the full pipeline sends the resistor branch back to the supply", () => {
  const chip = (
    chipId: string,
    pin: ReturnType<typeof point>,
    facing: NonNullable<InputPin["_facingDirection"]>,
    center: ReturnType<typeof point>,
  ) => ({
    chipId,
    pins: [{ pinId: chipId + ".1", ...pin, _facingDirection: facing }],
    center,
    width: 0.4,
    height: 0.4,
  })
  const chips = [
    chip("Primary", point(0, 0), "x+", point(-0.2, 0)),
    chip("VIN1", point(2.2, 0.13), "x-", point(2.4, 0.13)),
    chip("R1", point(0.7, -1.5), "y+", point(0.7, -1.7)),
    chip("MODE", point(0.28, 0.8), "y-", point(0.28, 1)),
  ]
  const solver = new SchematicTracePipelineSolver({
    chips: [
      ...chips,
      {
        chipId: "obstacle",
        pins: [],
        center: point(1.21, 0.065),
        width: 0.792,
        height: 0.065,
      },
    ],
    directConnections: chips
      .slice(1)
      .map((chip) => ({ pinIds: ["Primary.1", chip.pins[0].pinId] })),
    netConnections: [],
    availableNetLabelOrientations: {},
    maxMspPairDistance: 5,
  })
  solver.solve()
  expect(solver.solved).toBe(true)
  const traces = solver.netLabelToTraceSolver!.getOutput().traces
  expect(traces).toHaveLength(3)
  const branch = traces.find((t) => t.pinIds.includes("R1.1"))!
  expect(branch.tracePath).toEqual([
    point(0.7, -1.5),
    point(0.7, 0),
    point(0, 0),
  ])
  expect(getVisibleTraceLength(traces)).toBeCloseTo(4.92, 6)
})
