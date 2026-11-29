import type { Point } from "@tscircuit/math-utils"
import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { countPathIntersections } from "lib/solvers/Example28Solver/geometry"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import { applyJogToTerminalSegment } from "lib/solvers/TraceOverlapShiftSolver/TraceOverlapIssueSolver/applyJogToTrace"
import { TraceOverlapShiftSolver } from "lib/solvers/TraceOverlapShiftSolver/TraceOverlapShiftSolver"
import type { InputProblem } from "lib/types/InputProblem"
import { doesPathCoincideWithTraces } from "lib/utils/doesPathCoincideWithTraces"

test("separates a short terminal segment from a straight trace without overshooting its elbow", () => {
  const inputProblem: InputProblem = {
    chips: [],
    directConnections: [],
    netConnections: [],
    availableNetLabelOrientations: {},
  }
  const shortStubTrace: SolvedTracePath = {
    mspPairId: "trace-short-stub",
    dcConnNetId: "net-a",
    globalConnNetId: "net-a",
    pins: [
      { pinId: "pin-a1", x: 0, y: 0, chipId: "U1" },
      { pinId: "pin-a2", x: 0.5, y: 0.08, chipId: "U2" },
    ],
    pinIds: ["pin-a1", "pin-a2"],
    mspConnectionPairIds: ["trace-short-stub"],
    tracePath: [
      { x: 0, y: 0 },
      { x: 0, y: 0.08 },
      { x: 0.5, y: 0.08 },
    ],
  }
  const straightPinTrace: SolvedTracePath = {
    mspPairId: "trace-straight",
    dcConnNetId: "net-b",
    globalConnNetId: "net-b",
    pins: [
      { pinId: "pin-b1", x: 0, y: 0.05, chipId: "U3" },
      { pinId: "pin-b2", x: 0, y: 0.35, chipId: "U4" },
    ],
    pinIds: ["pin-b1", "pin-b2"],
    mspConnectionPairIds: ["trace-straight"],
    tracePath: [
      { x: 0, y: 0.05 },
      { x: 0, y: 0.35 },
    ],
  }

  const solver = new TraceOverlapShiftSolver({
    inputProblem,
    inputTracePaths: [shortStubTrace, straightPinTrace],
    globalConnMap: new ConnectivityMap({}),
  })
  solver.solve()

  const correctedShort =
    solver.correctedTraceMap[shortStubTrace.mspPairId] ?? shortStubTrace
  const correctedStraight =
    solver.correctedTraceMap[straightPinTrace.mspPairId] ?? straightPinTrace

  expect(
    doesPathCoincideWithTraces(correctedShort.tracePath, [correctedStraight]),
  ).toBe(false)
  expect(
    countPathIntersections(
      correctedShort.tracePath,
      correctedStraight.tracePath,
    ),
  ).toBe(0)
})

test("jogs a short two-point terminal trace monotonically without self-backtracking", () => {
  const pts: Point[] = [
    { x: 0, y: 0 },
    { x: 0, y: 0.15 },
  ]
  applyJogToTerminalSegment({
    pts,
    segmentIndex: 0,
    offset: 0.1,
    JOG_SIZE: 0.1,
  })

  expect(pts).toHaveLength(6)
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1]
    const curr = pts[i]
    expect((curr?.y ?? 0) >= (prev?.y ?? 0) - 1e-9).toBe(true)
  }
})
