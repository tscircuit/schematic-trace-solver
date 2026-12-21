import { expect, test } from "bun:test"
import {
  countPathIntersections,
  getPathLength,
} from "lib/solvers/Example28Solver/geometry"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import { rerouteGeneratedNetLabelConnectorCrossings } from "lib/solvers/TraceCleanupSolver/rerouteGeneratedNetLabelConnectorCrossings"
import { findPerpendicularPathCrossings } from "lib/solvers/TraceCleanupSolver/sub-solver/findIntersectionsWithObstacles"
import { doesPathOverlapTraceStrokes } from "lib/utils/doesPathCoincideWithTraces"

const makeTrace = ({
  mspPairId,
  globalConnNetId,
  tracePath,
  pinIds,
}: {
  mspPairId: string
  globalConnNetId: string
  tracePath: Array<{ x: number; y: number }>
  pinIds: string[]
}): SolvedTracePath => {
  const firstPoint = tracePath[0]!
  const lastPoint = tracePath.at(-1)!
  return {
    mspPairId,
    dcConnNetId: globalConnNetId,
    globalConnNetId,
    pins: [
      {
        pinId: pinIds[0]!,
        chipId: `${mspPairId}-start-chip`,
        ...firstPoint,
      },
      {
        pinId: pinIds[1] ?? pinIds[0]!,
        chipId: `${mspPairId}-end-chip`,
        ...lastPoint,
      },
    ],
    pinIds,
    mspConnectionPairIds: [mspPairId],
    tracePath,
  }
}

const signalTrace = makeTrace({
  mspPairId: "signal-trace",
  globalConnNetId: "signal-net",
  pinIds: ["signal-a", "signal-b"],
  tracePath: [
    { x: 1, y: 3 },
    { x: 2, y: 3 },
    { x: 2, y: 0 },
    { x: -6, y: 0 },
  ],
})

const connectorTrace = makeTrace({
  mspPairId: "vbat-label-connector",
  globalConnNetId: "vbat-net",
  pinIds: ["vbat"],
  tracePath: [
    { x: 3, y: 1 },
    { x: 1.5, y: 1 },
    { x: 1.5, y: 1.5 },
  ],
})

const vbatLabel = {
  globalConnNetId: "vbat-net",
  pinIds: ["vbat"],
  anchorPoint: { x: 1.5, y: 1.5 },
  center: { x: 1.5, y: 1.7 },
  width: 1,
  height: 0.4,
}

const inputProblem = { chips: [], textBoxes: [] } as any

test("reroutes a component trace through an equally short clean corridor", () => {
  const result = rerouteGeneratedNetLabelConnectorCrossings({
    inputProblem,
    traces: [signalTrace, connectorTrace],
    netLabelPlacements: [vbatLabel as any],
    mergedLabelNetIdMap: {},
    clearance: 0.1,
    eligibleTraceIds: new Set([signalTrace.mspPairId]),
    connectorTraceIds: new Set([connectorTrace.mspPairId]),
  })

  expect(result.reroutedTraceCount).toBe(1)
  expect(result.traces[1]!.tracePath).toEqual(connectorTrace.tracePath)
  expect(getPathLength(result.traces[0]!.tracePath)).toBeLessThanOrEqual(
    getPathLength(signalTrace.tracePath),
  )
  expect(
    findPerpendicularPathCrossings(
      result.traces[0]!.tracePath,
      result.traces[1]!.tracePath,
      { includeTerminalSegments: true },
    ),
  ).toEqual([])
})

test("preserves a crossing when avoiding it would lengthen the routed trace", () => {
  const straightSignal = makeTrace({
    mspPairId: "straight-signal",
    globalConnNetId: "signal-net",
    pinIds: ["signal-a", "signal-b"],
    tracePath: [
      { x: -2, y: 0 },
      { x: 2, y: 0 },
    ],
  })
  const verticalConnector = makeTrace({
    mspPairId: "vertical-label-connector",
    globalConnNetId: "label-net",
    pinIds: ["label-pin"],
    tracePath: [
      { x: 0, y: -1 },
      { x: 0, y: 1 },
    ],
  })

  const result = rerouteGeneratedNetLabelConnectorCrossings({
    inputProblem,
    traces: [straightSignal, verticalConnector],
    netLabelPlacements: [],
    mergedLabelNetIdMap: {},
    clearance: 0.1,
    eligibleTraceIds: new Set([straightSignal.mspPairId]),
    connectorTraceIds: new Set([verticalConnector.mspPairId]),
  })

  expect(result.reroutedTraceCount).toBe(0)
  expect(result.traces[0]!.tracePath).toEqual(straightSignal.tracePath)
})

test("allows crossings between generated label connectors", () => {
  const otherConnector = makeTrace({
    mspPairId: "other-label-connector",
    globalConnNetId: "other-label-net",
    pinIds: ["other-label-pin"],
    tracePath: [
      { x: 2, y: 0 },
      { x: 2, y: 2 },
    ],
  })

  const result = rerouteGeneratedNetLabelConnectorCrossings({
    inputProblem,
    traces: [connectorTrace, otherConnector],
    netLabelPlacements: [vbatLabel as any],
    mergedLabelNetIdMap: {},
    clearance: 0.1,
    connectorTraceIds: new Set([
      connectorTrace.mspPairId,
      otherConnector.mspPairId,
    ]),
  })

  expect(result.reroutedTraceCount).toBe(0)
  expect(result.traces).toEqual([connectorTrace, otherConnector])
})

// A ground connector leaves its pin level with the far pin of a trace that
// starts one row lower, so the trace cannot reach that pin without crossing it.
const groundConnector = makeTrace({
  mspPairId: "ground-label-connector",
  globalConnNetId: "ground-net",
  pinIds: ["ground"],
  tracePath: [
    { x: 0, y: 0 },
    { x: 0.9, y: 0 },
    { x: 0.9, y: -0.3 },
  ],
})

const groundLabel = {
  globalConnNetId: "ground-net",
  pinIds: ["ground"],
  anchorPoint: { x: 0.9, y: -0.3 },
  center: { x: 0.9, y: -0.51 },
  width: 0.48,
  height: 0.42,
}

const makeSwitchTrace = (upperRunY: number) =>
  makeTrace({
    mspPairId: "switch-trace",
    globalConnNetId: "switch-net",
    pinIds: ["switch-a", "switch-b"],
    tracePath: [
      { x: 0, y: -0.2 },
      { x: 0.6, y: -0.2 },
      { x: 0.6, y: upperRunY },
      { x: 1.3, y: upperRunY },
    ],
  })

test("moves a component trace off a connector it is drawn along", () => {
  // The upper run is 0.003 above the connector: not collinear, but the
  // rendered strokes overlap.
  const switchTrace = makeSwitchTrace(0.003)
  const result = rerouteGeneratedNetLabelConnectorCrossings({
    inputProblem,
    traces: [switchTrace, groundConnector],
    netLabelPlacements: [groundLabel as any],
    mergedLabelNetIdMap: {},
    clearance: 0.1,
    eligibleTraceIds: new Set([switchTrace.mspPairId]),
    connectorTraceIds: new Set([groundConnector.mspPairId]),
  })
  const path = result.traces[0]!.tracePath

  expect(result.reroutedTraceCount).toBe(1)
  expect(result.traces[1]!.tracePath).toEqual(groundConnector.tracePath)
  expect(path).toHaveLength(4)
  expect(path[0]).toEqual(switchTrace.tracePath[0]!)
  expect(path.at(-1)).toEqual(switchTrace.tracePath.at(-1)!)
  expect(getPathLength(path)).toBeCloseTo(getPathLength(switchTrace.tracePath))
  expect(doesPathOverlapTraceStrokes(path, [groundConnector])).toBe(false)
  expect(countPathIntersections(path, groundConnector.tracePath)).toBe(1)
})

test("keeps an unavoidable crossing that is clear of the connector's run", () => {
  const switchTrace = makeSwitchTrace(0.1)
  const result = rerouteGeneratedNetLabelConnectorCrossings({
    inputProblem,
    traces: [switchTrace, groundConnector],
    netLabelPlacements: [groundLabel as any],
    mergedLabelNetIdMap: {},
    clearance: 0.1,
    eligibleTraceIds: new Set([switchTrace.mspPairId]),
    connectorTraceIds: new Set([groundConnector.mspPairId]),
  })

  expect(result.reroutedTraceCount).toBe(0)
  expect(result.traces[0]!.tracePath).toEqual(switchTrace.tracePath)
})

test.each([false, true])(
  "removes the old loop when rerouting a connector crossing (reversed: %s)",
  (reversed) => {
    let tracePath = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 3 },
      { x: 4, y: 3 },
      { x: 4, y: -3 },
      { x: 0, y: -3 },
    ]
    if (reversed) tracePath = tracePath.toReversed()
    const trace = makeTrace({
      mspPairId: "loop",
      globalConnNetId: "signal",
      pinIds: ["a", "b"],
      tracePath,
    })
    const connector = makeTrace({
      mspPairId: "connector",
      globalConnNetId: "power",
      pinIds: ["c"],
      tracePath: [
        { x: 0, y: 1 },
        { x: 2, y: 1 },
      ],
    })
    const result = rerouteGeneratedNetLabelConnectorCrossings({
      inputProblem,
      traces: [trace, connector],
      netLabelPlacements: [],
      mergedLabelNetIdMap: {},
      clearance: 0.1,
      connectorTraceIds: new Set([connector.mspPairId]),
    })
    const path = result.traces[0]!.tracePath
    expect(result.reroutedTraceCount).toBe(1)
    expect(path).toHaveLength(4)
    expect(path[0]).toEqual(tracePath[0])
    expect(path.at(-1)).toEqual(tracePath.at(-1))
    expect(getPathLength(path)).toBeLessThan(getPathLength(tracePath))
    expect(
      findPerpendicularPathCrossings(path, connector.tracePath, {
        includeTerminalSegments: true,
      }),
    ).toEqual([])
  },
)
