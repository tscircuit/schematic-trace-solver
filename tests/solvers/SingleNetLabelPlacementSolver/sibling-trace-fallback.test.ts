import { expect, test } from "bun:test"
import { SingleNetLabelPlacementSolver } from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/SingleNetLabelPlacementSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"
import bugReport611 from "tests/bug-reports/bug-report-20260707T020342Z/bug-report-20260707T020342Z.json"

test("falls back to sibling traces in the same connected group when the primary host trace is blocked", () => {
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "C_LEFT",
        center: { x: -1.35, y: 0 },
        width: 2.6,
        height: 0.4,
        pins: [
          { pinId: "L.1", x: -0.05, y: 0 },
          { pinId: "L.2", x: -2.65, y: 0 },
        ],
      },
      {
        chipId: "C_RIGHT",
        center: { x: 1.35, y: 0 },
        width: 2.6,
        height: 0.4,
        pins: [
          { pinId: "R.1", x: 0.05, y: 0 },
          { pinId: "R.2", x: 2.65, y: 0 },
        ],
      },
      {
        chipId: "C_LOAD",
        center: { x: 4.2, y: 0.6 },
        width: 0.8,
        height: 1.0,
        pins: [
          { pinId: "LD.1", x: 4.0, y: 1.1 },
          { pinId: "LD.2", x: 4.0, y: 0.1 },
        ],
      },
    ],
    directConnections: [
      { pinIds: ["L.1", "R.1"], netId: "NET_BRIDGE" },
      { pinIds: ["R.1", "LD.2"], netId: "NET_BRIDGE" },
    ],
    netConnections: [],
    availableNetLabelOrientations: {},
  }

  const shortStub: SolvedTracePath = {
    mspPairId: "L.1-R.1",
    dcConnNetId: "connectivity_net0",
    globalConnNetId: "connectivity_net0",
    userNetId: "NET_BRIDGE",
    pins: [
      {
        pinId: "L.1",
        x: -0.05,
        y: 0,
        chipId: "C_LEFT",
        _facingDirection: "x+",
      },
      {
        pinId: "R.1",
        x: 0.05,
        y: 0,
        chipId: "C_RIGHT",
        _facingDirection: "x-",
      },
    ],
    tracePath: [
      { x: -0.05, y: 0 },
      { x: 0.05, y: 0 },
    ],
    mspConnectionPairIds: ["L.1-R.1"],
    pinIds: ["L.1", "R.1"],
  }

  const longSibling: SolvedTracePath = {
    mspPairId: "LD.2-R.1",
    dcConnNetId: "connectivity_net0",
    globalConnNetId: "connectivity_net0",
    userNetId: "NET_BRIDGE",
    pins: [
      {
        pinId: "LD.2",
        x: 4.0,
        y: 0.1,
        chipId: "C_LOAD",
        _facingDirection: "y-",
      },
      {
        pinId: "R.1",
        x: 0.05,
        y: 0,
        chipId: "C_RIGHT",
        _facingDirection: "x-",
      },
    ],
    tracePath: [
      { x: 4.0, y: 0.1 },
      { x: 4.0, y: -1.0 },
      { x: 0, y: -1.0 },
      { x: 0, y: 0 },
      { x: 0.05, y: 0 },
    ],
    mspConnectionPairIds: ["LD.2-R.1"],
    pinIds: ["LD.2", "R.1"],
  }

  const solver = new SingleNetLabelPlacementSolver({
    inputProblem,
    inputTraceMap: {
      "L.1-R.1": shortStub,
      "LD.2-R.1": longSibling,
    },
    overlappingSameNetTraceGroup: {
      globalConnNetId: "connectivity_net0",
      netId: "NET_BRIDGE",
      overlappingTraces: longSibling,
      mspConnectionPairIds: ["L.1-R.1", "LD.2-R.1"],
    },
    availableOrientations: ["x+", "x-", "y+", "y-"],
  })

  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)
  expect(solver.netLabelPlacement).not.toBeNull()
  expect(solver.netLabelPlacement?.mspConnectionPairIds).toEqual(["LD.2-R.1"])
})

test("bug-report-20260707T020342Z (#611) places labels for every connected trace group with zero failedGroups", () => {
  const solver = new SchematicTracePipelineSolver(bugReport611 as any)
  solver.solve()

  expect(solver.netLabelPlacementSolver?.failedGroups ?? []).toHaveLength(0)
  const placedNets = new Set(
    (solver.netLabelPlacementSolver?.netLabelPlacements ?? []).map(
      (label) => label.globalConnNetId,
    ),
  )
  expect(placedNets.has("connectivity_net3")).toBe(true)
})
