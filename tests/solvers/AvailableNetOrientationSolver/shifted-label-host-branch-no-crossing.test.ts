import { expect, test } from "bun:test"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import { findPerpendicularPathCrossings } from "lib/solvers/TraceCleanupSolver/sub-solver/findIntersectionsWithObstacles"
import type { InputProblem } from "lib/types/InputProblem"
import bug811Input from "../../bug-reports/bug-report-20260815T073240Z/bug-report-20260815T073240Z.json"

test("branches GND label off host vertical leg instead of crossing RAW (#811)", () => {
  const solver = new SchematicTracePipelineSolver(
    bug811Input as unknown as InputProblem,
  )
  solver.solve()
  expect(solver.solved).toBe(true)

  const { traces, netLabelPlacements } =
    solver.netLabelToTraceSolver!.getOutput()
  const gndLabel = netLabelPlacements.find(
    (label) =>
      label.netId === "GND" &&
      label.mspConnectionPairIds.includes("schematic_port_5-schematic_port_10"),
  )!
  expect(gndLabel).toBeDefined()
  expect(gndLabel.orientation).toBe("y-")

  const connectorTraces = traces.filter((trace) =>
    solver.availableNetOrientationSolver!.netLabelConnectorTraceIds.has(
      trace.mspPairId,
    ),
  )
  const gndConnector = connectorTraces.find(
    (trace) =>
      trace.globalConnNetId === gndLabel.globalConnNetId &&
      tracePathContainsPoint(trace.tracePath, gndLabel.anchorPoint),
  )
  expect(gndConnector).toBeDefined()

  const otherNetTraces = traces.filter(
    (trace) => trace.globalConnNetId !== gndLabel.globalConnNetId,
  )
  const connectorCrossings = otherNetTraces.flatMap((other) =>
    findPerpendicularPathCrossings(gndConnector!.tracePath, other.tracePath, {
      includeTerminalSegments: true,
    }),
  )
  expect(connectorCrossings).toHaveLength(0)

  const gndTraces = traces.filter(
    (trace) => trace.globalConnNetId === gndLabel.globalConnNetId,
  )
  expect(
    gndTraces.some((trace) =>
      tracePathContainsPoint(trace.tracePath, gndLabel.anchorPoint),
    ),
  ).toBe(true)
})

test("branches upward VCC label off host vertical leg instead of crossing another net", () => {
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "U1",
        center: { x: 0, y: 0 },
        width: 2.0,
        height: 1.0,
        pins: [
          { pinId: "U1.1", x: -1.0, y: 0.2 },
          { pinId: "U1.2", x: -1.0, y: 0.0 },
        ],
      },
      {
        chipId: "C1",
        center: { x: -2.4, y: -1.3 },
        width: 0.8,
        height: 0.6,
        pins: [{ pinId: "C1.1", x: -2.4, y: -1.0 }],
      },
      {
        chipId: "U2",
        center: { x: -4.5, y: -1.3 },
        width: 0.8,
        height: 0.8,
        pins: [{ pinId: "U2.1", x: -4.5, y: -0.9 }],
      },
    ],
    directConnections: [],
    netConnections: [
      {
        netId: "SIG",
        pinIds: ["U1.1", "U2.1"],
        netLabelWidth: 0.5,
      },
      {
        netId: "VCC",
        pinIds: ["U1.2", "C1.1"],
        netLabelWidth: 0.48,
        netLabelHeight: 0.42,
      },
    ],
    availableNetLabelOrientations: {
      SIG: ["x-", "x+"],
      VCC: ["y+"],
    },
    maxMspPairDistance: 10,
  }

  const solver = new SchematicTracePipelineSolver(inputProblem)
  solver.solve()
  expect(solver.solved).toBe(true)

  const { traces, netLabelPlacements } =
    solver.netLabelToTraceSolver!.getOutput()
  const vccLabel = netLabelPlacements.find((label) => label.netId === "VCC")!
  expect(vccLabel).toBeDefined()
  expect(vccLabel.orientation).toBe("y+")

  const vccTraces = traces.filter(
    (trace) => trace.globalConnNetId === vccLabel.globalConnNetId,
  )
  const otherTraces = traces.filter(
    (trace) => trace.globalConnNetId !== vccLabel.globalConnNetId,
  )
  const crossings = vccTraces.flatMap((trace) =>
    otherTraces.flatMap((other) =>
      findPerpendicularPathCrossings(trace.tracePath, other.tracePath, {
        includeTerminalSegments: true,
      }),
    ),
  )
  expect(crossings).toHaveLength(0)
})
