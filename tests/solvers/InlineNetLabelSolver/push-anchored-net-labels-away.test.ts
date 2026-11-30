import { expect, test } from "bun:test"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import type { InputProblem } from "lib/types/InputProblem"
import { pushAnchoredNetLabelsAwayFromInlineLabels } from "lib/solvers/InlineNetLabelSolver/pushAnchoredNetLabelsAwayFromInlineLabels"
import type { InlineNetLabelPlacement } from "lib/solvers/InlineNetLabelSolver/InlineNetLabelSolver"

test("pushes a regular endpoint label and its wick past nearby inline text", () => {
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "U1",
        center: { x: 0, y: 0 },
        // The routing box includes component text, so the real pins can sit
        // inside it. A generated connector may legitimately cross that
        // expanded owner box on its way out from the pin.
        width: 2,
        height: 1,
        pins: [
          { pinId: "U1.1", x: -0.5, y: 0.2, _facingDirection: "x-" },
          { pinId: "U1.2", x: -0.5, y: 0, _facingDirection: "x-" },
        ],
      },
    ],
    directConnections: [],
    netConnections: [],
    availableNetLabelOrientations: {},
  }
  const netLabelPlacements: NetLabelPlacement[] = [
    {
      globalConnNetId: "regular-net",
      netId: "D_PLUS",
      mspConnectionPairIds: [],
      pinIds: ["U1.1"],
      orientation: "x-",
      anchorPoint: { x: -0.7, y: 0.2 },
      center: { x: -1.2, y: 0.2 },
      width: 1,
      height: 0.2,
    },
  ]
  const traces: SolvedTracePath[] = [
    {
      mspPairId: "available-net-orientation-0-D_PLUS",
      dcConnNetId: "regular-net",
      globalConnNetId: "regular-net",
      pins: [] as any,
      tracePath: [
        { x: -0.5, y: 0.2 },
        { x: -0.7, y: 0.2 },
      ],
      mspConnectionPairIds: [],
      pinIds: ["U1.1"],
    },
  ]
  const inlineNetLabelPlacements: InlineNetLabelPlacement[] = [
    {
      globalConnNetId: "inline-net",
      netId: "SWCLK",
      pinIds: ["U1.2"],
      stubTracePath: [
        { x: -0.5, y: 0 },
        { x: -1.7, y: 0 },
      ],
      axis: "x",
      anchorPoint: { x: -1.1, y: 0 },
      center: { x: -1.1, y: 0.11 },
      width: 1.2,
      height: 0.12,
      side: "y+",
    },
  ]

  const output = pushAnchoredNetLabelsAwayFromInlineLabels({
    inputProblem,
    traces,
    netLabelPlacements,
    inlineNetLabelPlacements,
    netLabelConnectorTraceIds: new Set(traces.map((trace) => trace.mspPairId)),
  })

  expect(output.movedLabelCount).toBe(1)
  expect(output.netLabelPlacements[0]!.anchorPoint.x).toBeCloseTo(-1.75)
  expect(output.netLabelPlacements[0]!.center.x).toBeCloseTo(-2.25)
  expect(output.traces[0]!.tracePath[0]).toEqual({ x: -0.5, y: 0.2 })
  expect(output.traces[0]!.tracePath[1]!.x).toBeCloseTo(-1.75)
  expect(output.traces[0]!.tracePath[1]!.y).toBeCloseTo(0.2)
})

test("leaves a label without a movable connector in place", () => {
  const label: NetLabelPlacement = {
    globalConnNetId: "regular-net",
    netId: "D_PLUS",
    mspConnectionPairIds: ["routed-pair"],
    pinIds: ["U1.1", "J1.1"],
    orientation: "x-",
    anchorPoint: { x: -0.7, y: 0.2 },
    center: { x: -1.2, y: 0.2 },
    width: 1,
    height: 0.2,
  }
  const inlineLabel: InlineNetLabelPlacement = {
    globalConnNetId: "inline-net",
    netId: "SWCLK",
    pinIds: ["U1.2"],
    axis: "x",
    anchorPoint: { x: -1.1, y: 0 },
    center: { x: -1.1, y: 0.11 },
    width: 1.2,
    height: 0.12,
    side: "y+",
  }

  const output = pushAnchoredNetLabelsAwayFromInlineLabels({
    inputProblem: {
      chips: [],
      directConnections: [],
      netConnections: [],
      availableNetLabelOrientations: {},
    },
    traces: [],
    netLabelPlacements: [label],
    inlineNetLabelPlacements: [inlineLabel],
  })

  expect(output.movedLabelCount).toBe(0)
  expect(output.netLabelPlacements[0]).toEqual(label)
})

test("leaves a label in place when its new connector would cross another net", () => {
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "U1",
        center: { x: 0, y: 0 },
        width: 2,
        height: 1,
        pins: [{ pinId: "U1.1", x: -0.5, y: 0.2, _facingDirection: "x-" }],
      },
    ],
    directConnections: [],
    netConnections: [],
    availableNetLabelOrientations: {},
  }
  const label: NetLabelPlacement = {
    globalConnNetId: "regular-net",
    netId: "D_PLUS",
    mspConnectionPairIds: [],
    pinIds: ["U1.1"],
    orientation: "x-",
    anchorPoint: { x: -0.5, y: 0.2 },
    center: { x: -0.6, y: 0.2 },
    width: 0.2,
    height: 0.2,
  }
  const crossingTrace: SolvedTracePath = {
    mspPairId: "crossing-trace",
    dcConnNetId: "crossing-net",
    globalConnNetId: "crossing-net",
    pins: [] as any,
    tracePath: [
      { x: -1.2, y: -0.2 },
      { x: -1.2, y: 0.4 },
    ],
    mspConnectionPairIds: ["crossing-trace"],
    pinIds: [],
  }
  const inlineLabel: InlineNetLabelPlacement = {
    globalConnNetId: "inline-net",
    netId: "SWCLK",
    pinIds: ["U1.2"],
    axis: "x",
    anchorPoint: { x: -1.1, y: 0 },
    center: { x: -1.1, y: 0.11 },
    width: 1.2,
    height: 0.12,
    side: "y+",
  }

  const output = pushAnchoredNetLabelsAwayFromInlineLabels({
    inputProblem,
    traces: [crossingTrace],
    netLabelPlacements: [label],
    inlineNetLabelPlacements: [inlineLabel],
  })

  expect(output.movedLabelCount).toBe(0)
  expect(output.netLabelPlacements[0]).toEqual(label)
  expect(output.traces).toEqual([crossingTrace])
})

test("moves a contiguous label row together and shoves an anchored obstacle", () => {
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "U1",
        center: { x: 0, y: 0.2 },
        width: 1.4,
        height: 1,
        pins: [
          { pinId: "U1.minus", x: -0.7, y: 0.4, _facingDirection: "x-" },
          { pinId: "U1.plus", x: -0.7, y: 0.2, _facingDirection: "x-" },
          { pinId: "U1.inline", x: -0.7, y: 0, _facingDirection: "x-" },
          { pinId: "U1.gnd1", x: -0.7, y: 0.5, _facingDirection: "x-" },
          { pinId: "U1.gnd2", x: -2.5, y: 0.5, _facingDirection: "x+" },
        ],
      },
    ],
    directConnections: [],
    netConnections: [],
    availableNetLabelOrientations: {},
  }
  const netLabelPlacements: NetLabelPlacement[] = [
    {
      globalConnNetId: "minus-net",
      netId: "D_MINUS",
      mspConnectionPairIds: [],
      pinIds: ["U1.minus"],
      orientation: "x-",
      anchorPoint: { x: -0.7, y: 0.4 },
      center: { x: -1.2, y: 0.4 },
      width: 1,
      height: 0.2,
    },
    {
      globalConnNetId: "plus-net",
      netId: "D_PLUS",
      mspConnectionPairIds: [],
      pinIds: ["U1.plus"],
      orientation: "x-",
      anchorPoint: { x: -0.7, y: 0.2 },
      center: { x: -1.2, y: 0.2 },
      width: 1,
      height: 0.2,
    },
    {
      globalConnNetId: "gnd-net",
      netId: "GND",
      mspConnectionPairIds: ["gnd-route"],
      pinIds: ["U1.gnd1", "U1.gnd2"],
      orientation: "y-",
      anchorPoint: { x: -2.5, y: 0.5 },
      center: { x: -2.5, y: 0.3 },
      width: 0.4,
      height: 0.4,
    },
  ]
  const traces: SolvedTracePath[] = [
    {
      mspPairId: "gnd-route",
      dcConnNetId: "gnd-net",
      globalConnNetId: "gnd-net",
      pins: [] as any,
      tracePath: [
        { x: -0.7, y: 0.5 },
        { x: -2.5, y: 0.5 },
      ],
      mspConnectionPairIds: ["gnd-route"],
      pinIds: ["U1.gnd1", "U1.gnd2"],
    },
  ]
  const inlineNetLabelPlacements: InlineNetLabelPlacement[] = [
    {
      globalConnNetId: "inline-net",
      netId: "SWCLK",
      pinIds: ["U1.inline"],
      stubTracePath: [
        { x: -0.7, y: 0 },
        { x: -1.9, y: 0 },
      ],
      axis: "x",
      anchorPoint: { x: -1.3, y: 0 },
      center: { x: -1.1, y: 0.11 },
      width: 1.2,
      height: 0.12,
      side: "y+",
    },
  ]

  const output = pushAnchoredNetLabelsAwayFromInlineLabels({
    inputProblem,
    traces,
    netLabelPlacements,
    inlineNetLabelPlacements,
  })

  expect(output.movedLabelCount).toBe(3)
  expect(output.netLabelPlacements[0]!.anchorPoint.x).toBeCloseTo(-1.75)
  expect(output.netLabelPlacements[1]!.anchorPoint.x).toBeCloseTo(-1.75)
  expect(output.netLabelPlacements[2]!.center.x).toBeLessThan(-2.5)
  expect(
    output.traces.filter((trace) =>
      output.netLabelConnectorTraceIds.has(trace.mspPairId),
    ),
  ).toHaveLength(3)
})

// A rail label points up from the rail corner, across the signal pin's row,
// and sits 0.02 short of its clearance from the inline text below it. Clearing
// it shoves the signal label up the component side, with a connector from its
// pin.
const createRailLabelPushFixture = ({
  hasPinAboveSignal,
}: {
  hasPinAboveSignal: boolean
}) => {
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "U1",
        center: { x: 0, y: 0 },
        width: 2,
        height: 2,
        pins: [
          ...(hasPinAboveSignal
            ? [
                {
                  pinId: "U1.above",
                  x: -1,
                  y: 0.2,
                  _facingDirection: "x-" as const,
                },
              ]
            : []),
          { pinId: "U1.signal", x: -1, y: 0, _facingDirection: "x-" },
          { pinId: "U1.vdd1", x: -1, y: -0.2, _facingDirection: "x-" },
          { pinId: "U1.inline", x: -1, y: -0.4, _facingDirection: "x-" },
          { pinId: "U1.vdd2", x: -1, y: -0.6, _facingDirection: "x-" },
        ],
      },
    ],
    directConnections: [],
    netConnections: [],
    availableNetLabelOrientations: {},
  }
  const netLabelPlacements: NetLabelPlacement[] = [
    {
      globalConnNetId: "vcc-net",
      netId: "VCC",
      mspConnectionPairIds: ["vcc-rail"],
      pinIds: ["U1.vdd2", "U1.vdd1"],
      orientation: "y+",
      anchorPoint: { x: -1.58, y: -0.2 },
      center: { x: -1.58, y: 0.01 },
      width: 0.48,
      height: 0.42,
    },
    {
      globalConnNetId: "signal-net",
      netId: "SIGNAL",
      mspConnectionPairIds: [],
      pinIds: ["U1.signal"],
      orientation: "x-",
      anchorPoint: { x: -1, y: 0 },
      center: { x: -1.72, y: 0 },
      width: 1.44,
      height: 0.2,
    },
  ]
  const traces: SolvedTracePath[] = [
    {
      mspPairId: "vcc-rail",
      dcConnNetId: "vcc-net",
      globalConnNetId: "vcc-net",
      pins: [] as any,
      tracePath: [
        { x: -1, y: -0.6 },
        { x: -1.58, y: -0.6 },
        { x: -1.58, y: -0.2 },
        { x: -1, y: -0.2 },
      ],
      mspConnectionPairIds: ["vcc-rail"],
      pinIds: ["U1.vdd2", "U1.vdd1"],
    },
  ]
  const inlineNetLabelPlacements: InlineNetLabelPlacement[] = [
    {
      globalConnNetId: "inline-net",
      netId: "XC2",
      pinIds: ["U1.inline"],
      stubTracePath: [
        { x: -1, y: -0.4 },
        { x: -1.5, y: -0.4 },
      ],
      axis: "x",
      anchorPoint: { x: -1.27, y: -0.4 },
      center: { x: -1.27, y: -0.29 },
      width: 0.32,
      height: 0.12,
      side: "y+",
    },
  ]
  return { inputProblem, netLabelPlacements, traces, inlineNetLabelPlacements }
}

test("shoves a pin label along the component side when no pin is in the way", () => {
  const fixture = createRailLabelPushFixture({ hasPinAboveSignal: false })
  const output = pushAnchoredNetLabelsAwayFromInlineLabels(fixture)
  const signalPin = fixture.inputProblem.chips[0]!.pins.find(
    (pin) => pin.pinId === "U1.signal",
  )!
  const signalLabel = output.netLabelPlacements[1]!
  const signalConnector = output.traces.find((trace) =>
    trace.pinIds.includes("U1.signal"),
  )!

  expect(output.movedLabelCount).toBe(2)
  expect(signalLabel.anchorPoint.x).toBe(signalPin.x)
  expect(signalLabel.anchorPoint.y).toBeGreaterThan(signalPin.y)
  expect(signalConnector.tracePath).toEqual([
    { x: signalPin.x, y: signalPin.y },
    signalLabel.anchorPoint,
  ])
})

test("leaves labels in place when a shoved label's connector would pass through another pin", () => {
  const fixture = createRailLabelPushFixture({ hasPinAboveSignal: true })
  const output = pushAnchoredNetLabelsAwayFromInlineLabels(fixture)

  expect(output.movedLabelCount).toBe(0)
  expect(output.netLabelPlacements).toEqual(fixture.netLabelPlacements)
  expect(output.traces).toEqual(fixture.traces)
})
