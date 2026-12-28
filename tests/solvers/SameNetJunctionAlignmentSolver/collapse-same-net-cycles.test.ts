import { expect, test } from "bun:test"
import type { Point } from "@tscircuit/math-utils"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { collapseSameNetCycles } from "lib/solvers/SameNetJunctionAlignmentSolver/collapseSameNetCycles"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import {
  getVisibleTraceLength,
  getVisibleTraceSegmentCount,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import type { PinId } from "lib/types/InputProblem"

interface TraceFixtureInput {
  mspPairId: string
  pinIds: [PinId, PinId]
  tracePath: Point[]
}

const createTraceFixture = ({
  mspPairId,
  pinIds,
  tracePath,
}: TraceFixtureInput): SolvedTracePath => ({
  mspPairId,
  dcConnNetId: "same-net",
  globalConnNetId: "same-net",
  pins: [
    {
      pinId: pinIds[0],
      chipId: `chip-${pinIds[0]}`,
      ...tracePath[0]!,
    },
    {
      pinId: pinIds[1],
      chipId: `chip-${pinIds[1]}`,
      ...tracePath.at(-1)!,
    },
  ],
  tracePath,
  mspConnectionPairIds: [mspPairId],
  pinIds,
})

test("collapses a same-net cycle between a shared pin and crossing", () => {
  const traces = [
    createTraceFixture({
      mspPairId: "upper-to-shared",
      pinIds: ["upper", "shared"],
      tracePath: [
        { x: 8, y: 2 },
        { x: 0, y: 2 },
        { x: 0, y: 0 },
      ],
    }),
    createTraceFixture({
      mspPairId: "shared-to-lower",
      pinIds: ["shared", "lower"],
      tracePath: [
        { x: 0, y: 0 },
        { x: 6, y: 0 },
        { x: 6, y: 4 },
        { x: 8, y: 4 },
      ],
    }),
  ]
  const netLabelPlacement: NetLabelPlacement = {
    globalConnNetId: "same-net",
    dcConnNetId: "same-net",
    mspConnectionPairIds: ["upper-to-shared"],
    pinIds: ["upper", "shared"],
    orientation: "x-",
    anchorPoint: { x: 0, y: 2 },
    width: 0.5,
    height: 0.2,
    center: { x: -0.25, y: 2 },
  }

  const result = collapseSameNetCycles({
    traces,
    netLabelPlacements: [netLabelPlacement],
  })

  expect(result.collapsedCycleCount).toBe(1)
  expect(getVisibleTraceLength(traces)).toBe(22)
  expect(getVisibleTraceLength(result.traces)).toBe(14)
  expect(getVisibleTraceSegmentCount(result.traces)).toBe(4)
  expect(result.traces[0]?.tracePath.at(-1)).toEqual({ x: 0, y: 0 })
  expect(result.netLabelPlacements[0]?.anchorPoint).toEqual({ x: 0, y: 0 })
})

test("collapses a cycle within one same-net trace", () => {
  const traces = [
    createTraceFixture({
      mspPairId: "self-crossing-trace",
      pinIds: ["start", "end"],
      tracePath: [
        { x: 0, y: 4 },
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 2 },
        { x: 1, y: 2 },
        { x: 1, y: -1 },
      ],
    }),
  ]

  const result = collapseSameNetCycles({
    traces,
    netLabelPlacements: [],
  })

  expect(result.collapsedCycleCount).toBe(1)
  expect(result.traces[0]?.tracePath).toEqual([
    { x: 0, y: 4 },
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: -1 },
  ])
})

test("keeps a valid shared same-net branch", () => {
  const traces = [
    createTraceFixture({
      mspPairId: "shared-to-branch",
      pinIds: ["shared", "branch"],
      tracePath: [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 2 },
      ],
    }),
    createTraceFixture({
      mspPairId: "shared-to-trunk",
      pinIds: ["shared", "trunk"],
      tracePath: [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 8, y: 0 },
      ],
    }),
  ]

  const result = collapseSameNetCycles({
    traces,
    netLabelPlacements: [],
  })

  expect(result.collapsedCycleCount).toBe(0)
  expect(result.traces).toEqual(traces)
})

test("does not lengthen a trace to reuse shared donor geometry", () => {
  const traces = [
    createTraceFixture({
      mspPairId: "short-trace",
      pinIds: ["short-end", "shared"],
      tracePath: [
        { x: 0, y: 0 },
        { x: 0, y: -1 },
        { x: 2, y: -1 },
        { x: 2, y: 0 },
      ],
    }),
    createTraceFixture({
      mspPairId: "long-donor",
      pinIds: ["shared", "donor-end"],
      tracePath: [
        { x: 2, y: 0 },
        { x: 2, y: -1 },
        { x: 4, y: -1 },
        { x: 4, y: -2 },
        { x: 1, y: -2 },
        { x: 1, y: 1 },
        { x: 5, y: 1 },
      ],
    }),
  ]

  const result = collapseSameNetCycles({
    traces,
    netLabelPlacements: [],
  })

  expect(result.traces[0]).toEqual(traces[0])
})

// The incoming wire already continues a straight rail. Both sides of
// the small loop are legal paths from the shared pin to the crossing.
const sharedRail = () => [
  createTraceFixture({
    mspPairId: "trunk",
    pinIds: ["shared", "load"],
    tracePath: [
      { x: 1, y: 2 },
      { x: 0.6, y: 2 },
      { x: 0.6, y: 0 },
      { x: 1, y: 0 },
    ],
  }),
  createTraceFixture({
    mspPairId: "supply",
    pinIds: ["source", "shared"],
    tracePath: [
      { x: 0.6, y: 3 },
      { x: 0.6, y: 2 },
      { x: 1, y: 2 },
    ],
  }),
  createTraceFixture({
    mspPairId: "return",
    pinIds: ["return", "shared"],
    tracePath: [
      { x: -1, y: 1.6 },
      { x: 0.8, y: 1.6 },
      { x: 0.8, y: 2 },
      { x: 1, y: 2 },
    ],
  }),
]

for (const reverse of [false, true]) {
  test(`compares both sides of a shared pin loop (reversed: ${reverse})`, () => {
    const traces = sharedRail()
    if (reverse) {
      traces.reverse()
      for (const t of traces) {
        t.tracePath.reverse()
        t.pins.reverse()
        t.pinIds.reverse()
      }
    }
    const before = structuredClone(traces)
    const result = collapseSameNetCycles({
      traces,
      netLabelPlacements: [],
      multiPinNetPinIds: new Set(["shared"]),
    })
    expect(result.collapsedCycleCount).toBe(1)
    expect(getVisibleTraceLength(result.traces)).toBeCloseTo(5.4, 6)
    expect(getVisibleTraceSegmentCount(result.traces)).toBe(4)
    expect(result.traces.find((t) => t.mspPairId === "trunk")).toEqual(
      before.find((t) => t.mspPairId === "trunk"),
    )
    expect(traces).toEqual(before)
  })
}

for (const reverse of [false, true]) {
  test(`retains a tapped leg of the loop (reversed: ${reverse})`, () => {
    const traces = sharedRail()
    const tap = { x: 0.8, y: 1.8 }
    const original = structuredClone(traces[2])
    traces.push(
      createTraceFixture({
        mspPairId: "tap",
        pinIds: ["tap", "outside"],
        tracePath: [tap, { x: 1.2, y: 1.8 }],
      }),
    )
    if (reverse) traces.reverse()
    const result = collapseSameNetCycles({
      traces,
      netLabelPlacements: [],
      multiPinNetPinIds: new Set(["shared"]),
    })
    expect(result.collapsedCycleCount).toBe(1)
    expect(result.traces.find((t) => t.mspPairId === "return")).toEqual(
      original,
    )
  })
}
