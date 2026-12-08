import { expect, test } from "bun:test"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import { SameNetJunctionAlignmentSolver } from "lib/solvers/SameNetJunctionAlignmentSolver/SameNetJunctionAlignmentSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import {
  getVisibleTraceLength,
  getVisibleTraceSegmentCount,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import type { InputChip, InputPin, InputProblem } from "lib/types/InputProblem"

const makePin = (
  pinId: string,
  chipId: string,
  x: number,
  y: number,
  facing: NonNullable<InputPin["_facingDirection"]>,
): InputPin & { chipId: string } => ({
  pinId,
  chipId,
  x,
  y,
  _facingDirection: facing,
})

const makeChip = (
  pin: InputPin & { chipId: string },
  cx: number,
  cy: number,
): InputChip => ({
  chipId: pin.chipId,
  center: { x: cx, y: cy },
  width: 0.4,
  height: 0.4,
  pins: [pin],
})

const makeTrace = (
  mspPairId: string,
  pins: [InputPin & { chipId: string }, InputPin & { chipId: string }],
  tracePath: Array<{ x: number; y: number }>,
  globalConnNetId = "vcc",
): SolvedTracePath => ({
  mspPairId,
  dcConnNetId: globalConnNetId,
  globalConnNetId,
  userNetId: globalConnNetId.toUpperCase(),
  mspConnectionPairIds: [mspPairId],
  pins,
  pinIds: pins.map((pin) => pin.pinId),
  tracePath,
})

function createHorizontalParallelFixture() {
  const a1 = makePin("A.1", "A", 0, 1.0, "x+")
  const b1 = makePin("B.1", "B", 4, 1.0, "x-")
  const c1 = makePin("C.1", "C", 1, 0.2, "y+")
  const d1 = makePin("D.1", "D", 3, 0.2, "y+")

  const donor = makeTrace("donor", [a1, b1], [
    { x: 0, y: 1.0 },
    { x: 4, y: 1.0 },
  ])
  const nearby = makeTrace("nearby", [c1, d1], [
    { x: 1, y: 0.2 },
    { x: 1, y: 1.25 },
    { x: 3, y: 1.25 },
    { x: 3, y: 0.2 },
  ])

  const inputProblem: InputProblem = {
    chips: [
      makeChip(a1, -0.2, 1.0),
      makeChip(b1, 4.2, 1.0),
      makeChip(c1, 1.0, 0.0),
      makeChip(d1, 3.0, 0.0),
    ],
    directConnections: [
      { pinIds: [a1.pinId, b1.pinId], netId: "vcc" },
      { pinIds: [c1.pinId, d1.pinId], netId: "vcc" },
    ],
    netConnections: [],
    availableNetLabelOrientations: {},
  }

  return {
    inputProblem,
    traces: [donor, nearby],
    netLabelPlacements: [] as NetLabelPlacement[],
    netLabelConnectorTraceIds: new Set<string>(),
  }
}

test("merges close horizontal same-net trace segments onto the same Y coordinate", () => {
  const fixture = createHorizontalParallelFixture()
  const beforeLength = getVisibleTraceLength(fixture.traces)
  const beforeSegments = getVisibleTraceSegmentCount(fixture.traces)

  const solver = new SameNetJunctionAlignmentSolver(fixture)
  solver.solve()
  const output = solver.getOutput()

  const mergedNearby = output.traces.find(
    (trace) => trace.mspPairId === "nearby",
  )!
  expect(mergedNearby.tracePath).toEqual([
    { x: 1, y: 0.2 },
    { x: 1, y: 1.0 },
    { x: 3, y: 1.0 },
    { x: 3, y: 0.2 },
  ])
  expect(getVisibleTraceSegmentCount(output.traces)).toBe(beforeSegments - 1)
  expect(getVisibleTraceLength(output.traces)).toBeCloseTo(
    beforeLength - 2.5,
    6,
  )
  expect(solver.stats.alignedJunctionCount).toBe(1)
})

test("merges close vertical same-net trace segments onto the same X coordinate", () => {
  const a1 = makePin("A.1", "A", 2.0, 0, "y+")
  const b1 = makePin("B.1", "B", 2.0, 4, "y-")
  const c1 = makePin("C.1", "C", 0.5, 1, "x+")
  const d1 = makePin("D.1", "D", 0.5, 3, "x+")

  const donor = makeTrace("donor-v", [a1, b1], [
    { x: 2.0, y: 0 },
    { x: 2.0, y: 4 },
  ])
  const nearby = makeTrace("nearby-v", [c1, d1], [
    { x: 0.5, y: 1 },
    { x: 2.2, y: 1 },
    { x: 2.2, y: 3 },
    { x: 0.5, y: 3 },
  ])

  const solver = new SameNetJunctionAlignmentSolver({
    inputProblem: {
      chips: [
        makeChip(a1, 2.0, -0.2),
        makeChip(b1, 2.0, 4.2),
        makeChip(c1, 0.3, 1.0),
        makeChip(d1, 0.3, 3.0),
      ],
      directConnections: [
        { pinIds: [a1.pinId, b1.pinId], netId: "vcc" },
        { pinIds: [c1.pinId, d1.pinId], netId: "vcc" },
      ],
      netConnections: [],
      availableNetLabelOrientations: {},
    },
    traces: [donor, nearby],
    netLabelPlacements: [],
    netLabelConnectorTraceIds: new Set<string>(),
  })
  solver.solve()
  const output = solver.getOutput()

  const mergedNearby = output.traces.find(
    (trace) => trace.mspPairId === "nearby-v",
  )!
  expect(mergedNearby.tracePath).toEqual([
    { x: 0.5, y: 1 },
    { x: 2.0, y: 1 },
    { x: 2.0, y: 3 },
    { x: 0.5, y: 3 },
  ])
  expect(getVisibleTraceSegmentCount(output.traces)).toBe(3)
})

test("does not merge traces belonging to different nets", () => {
  const fixture = createHorizontalParallelFixture()
  fixture.traces[1]!.globalConnNetId = "other-net"
  const original = structuredClone(fixture.traces)

  const solver = new SameNetJunctionAlignmentSolver(fixture)
  solver.solve()

  expect(solver.getOutput().traces).toEqual(original)
})

test("does not merge when an obstacle blocks the target rail", () => {
  const fixture = createHorizontalParallelFixture()
  fixture.inputProblem.chips.push({
    chipId: "blocker",
    center: { x: 2.0, y: 1.0 },
    width: 0.4,
    height: 0.1,
    pins: [],
  })
  const original = structuredClone(fixture.traces)

  const solver = new SameNetJunctionAlignmentSolver(fixture)
  solver.solve()

  expect(solver.getOutput().traces).toEqual(original)
})

test("does not merge when a foreign-net parallel trace occupies the target rail", () => {
  const fixture = createHorizontalParallelFixture()
  const f1 = makePin("F.1", "F", 1.2, 1.01, "x+")
  const f2 = makePin("F.2", "F2", 2.8, 1.01, "x-")
  fixture.traces.push(
    makeTrace(
      "foreign",
      [f1, f2],
      [
        { x: 1.2, y: 1.01 },
        { x: 2.8, y: 1.01 },
      ],
      "foreign-net",
    ),
  )
  const originalNearby = structuredClone(fixture.traces[1]!)

  const solver = new SameNetJunctionAlignmentSolver(fixture)
  solver.solve()

  expect(
    solver.getOutput().traces.find((trace) => trace.mspPairId === "nearby"),
  ).toEqual(originalNearby)
})

test("preserves an attached net label when merging nearby parallel rails", () => {
  const fixture = createHorizontalParallelFixture()
  fixture.traces[1]!.tracePath = [
    { x: 1, y: 0.2 },
    { x: 1, y: 1.15 },
    { x: 3, y: 1.15 },
    { x: 3, y: 0.2 },
  ]
  fixture.netLabelPlacements.push({
    globalConnNetId: "vcc",
    dcConnNetId: "vcc",
    netId: "VCC",
    mspConnectionPairIds: ["nearby"],
    pinIds: ["C.1", "D.1"],
    anchorPoint: { x: 2.0, y: 1.15 },
    center: { x: 2.0, y: 1.25 },
    width: 0.4,
    height: 0.2,
    orientation: "y+",
  })

  const solver = new SameNetJunctionAlignmentSolver(fixture)
  solver.solve()
  const output = solver.getOutput()

  const mergedNearby = output.traces.find(
    (trace) => trace.mspPairId === "nearby",
  )!
  expect(mergedNearby.tracePath[1]!.y).toBe(1.0)
  expect(
    tracePathContainsPoint(
      mergedNearby.tracePath,
      output.netLabelPlacements[0]!.anchorPoint,
    ),
  ).toBe(true)
  expect(output.netLabelPlacements[0]!.anchorPoint).toEqual({ x: 2.0, y: 1.0 })
})

test("does not merge parallel traces separated by more than the proximity threshold", () => {
  const fixture = createHorizontalParallelFixture()
  fixture.traces[1]!.tracePath = [
    { x: 1, y: 0.2 },
    { x: 1, y: 2.1 },
    { x: 3, y: 2.1 },
    { x: 3, y: 0.2 },
  ]
  const original = structuredClone(fixture.traces)

  const solver = new SameNetJunctionAlignmentSolver(fixture)
  solver.solve()

  expect(solver.getOutput().traces).toEqual(original)
})
