import type { Point } from "@tscircuit/math-utils"
import { expect, test } from "bun:test"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import { TraceOverlapShiftSolver } from "lib/solvers/TraceOverlapShiftSolver/TraceOverlapShiftSolver"
import type { InputProblem } from "lib/types/InputProblem"

const inputProblem: InputProblem = {
  chips: [],
  directConnections: [],
  netConnections: [],
  availableNetLabelOrientations: {},
}

const makeTrace = (
  mspPairId: string,
  globalConnNetId: string,
  tracePath: Point[],
) =>
  ({
    mspPairId,
    globalConnNetId,
    tracePath,
  }) as SolvedTracePath

test("selects the lexicographically earliest overlapping net pair across vertical and horizontal axes", () => {
  // net-0 and net-2 overlap horizontally at y=5, while net-1 and net-2 overlap
  // vertically at x=0. The sweep must still pick (net-0, net-2) first.
  const traces = [
    makeTrace("t0", "net-0", [
      { x: 1, y: 5 },
      { x: 4, y: 5 },
    ]),
    makeTrace("t1", "net-1", [
      { x: 0, y: 0 },
      { x: 0, y: 3 },
    ]),
    makeTrace("t2a", "net-2", [
      { x: 0, y: 1 },
      { x: 0, y: 4 },
    ]),
    makeTrace("t2b", "net-2", [
      { x: 2, y: 5 },
      { x: 5, y: 5 },
    ]),
  ]

  const solver = new TraceOverlapShiftSolver({
    inputProblem,
    inputTracePaths: traces,
    globalConnMap: {} as any,
  })

  const issue = solver.findNextOverlapIssue()
  expect(issue?.interactionKind).toBe("overlap")
  expect(issue?.overlappingTraceSegments.map((g) => g.connNetId)).toEqual([
    "net-0",
    "net-2",
  ])
})

test("respects traceIdsToShift filter and ignores non-shifted overlapping pairs", () => {
  const traces = [
    makeTrace("fixed-a", "net-0", [
      { x: 0, y: 0 },
      { x: 0, y: 2 },
    ]),
    makeTrace("fixed-b", "net-1", [
      { x: 0, y: 0.5 },
      { x: 0, y: 1.5 },
    ]),
    makeTrace("movable-a", "net-2", [
      { x: 2, y: 0 },
      { x: 2, y: 2 },
    ]),
    makeTrace("movable-b", "net-3", [
      { x: 2, y: 0.5 },
      { x: 2, y: 1.5 },
    ]),
  ]

  const solver = new TraceOverlapShiftSolver({
    inputProblem,
    inputTracePaths: traces,
    globalConnMap: {} as any,
    traceIdsToShift: new Set(["movable-b"]),
  })

  const issue = solver.findNextOverlapIssue()
  expect(issue?.interactionKind).toBe("overlap")
  expect(issue?.overlappingTraceSegments.map((g) => g.connNetId)).toEqual([
    "net-2",
    "net-3",
  ])
})

test("accounts for unmoved background traces when choosing separation direction", () => {
  // Overlapping vertical rails at x=0; an unrelated horizontal wall sits on
  // the +x side so shifting right adds crossings with the unmoved trace.
  const traces = [
    makeTrace("outer", "net-outer", [
      { x: -1, y: -1 },
      { x: 0, y: -1 },
      { x: 0, y: 1 },
      { x: -1, y: 1 },
    ]),
    makeTrace("inner", "net-inner", [
      { x: -1, y: -0.5 },
      { x: 0, y: -0.5 },
      { x: 0, y: 0.5 },
      { x: -1, y: 0.5 },
    ]),
    makeTrace("bg-wall-1", "net-bg-1", [
      { x: 0.05, y: -0.2 },
      { x: 0.05, y: 0.8 },
    ]),
    makeTrace("bg-wall-2", "net-bg-2", [
      { x: 0.05, y: -0.8 },
      { x: 0.05, y: 0.2 },
    ]),
  ]

  const solver = new TraceOverlapShiftSolver({
    inputProblem,
    inputTracePaths: traces,
    globalConnMap: {} as any,
  })

  solver.solve()
  expect(solver.findNextOverlapIssue()).toBeNull()
})
