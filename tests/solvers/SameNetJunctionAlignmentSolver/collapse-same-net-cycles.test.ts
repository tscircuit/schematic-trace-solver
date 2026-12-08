import { expect, test } from "bun:test"
import type { Point } from "@tscircuit/math-utils"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { collapseSameNetCycles } from "lib/solvers/SameNetJunctionAlignmentSolver/collapseSameNetCycles"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import {
  getVisibleTraceLength,
  getVisibleTraceSegmentCount,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import type { InputProblem, PinId } from "lib/types/InputProblem"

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

const createInteriorJunctionFixture = () => {
  const traces = [
    createTraceFixture({
      mspPairId: "detour-trace",
      pinIds: ["left-pin", "top-pin"],
      tracePath: [
        { x: -2, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 1 },
        { x: 1, y: 1 },
        { x: 1, y: 4 },
      ],
    }),
    createTraceFixture({
      mspPairId: "rail-trace",
      pinIds: ["right-pin", "bottom-pin"],
      tracePath: [
        { x: 3, y: 1.5 },
        { x: 3, y: 2 },
        { x: 0, y: 2 },
        { x: 0, y: 0 },
        { x: -1, y: 0 },
        { x: -1, y: -2 },
      ],
    }),
  ]
  const inputProblem: InputProblem = {
    chips: traces.map((trace) => ({
      chipId: trace.mspPairId,
      center: { x: 0, y: 0 },
      width: 1,
      height: 1,
      pins: trace.pins,
    })),
    directConnections: [],
    netConnections: [],
    availableNetLabelOrientations: {},
  }
  return {
    inputProblem,
    traces,
    netLabelPlacements: [] as NetLabelPlacement[],
  }
}

test("collapses an interior two-junction cycle between traces with no shared pin", () => {
  const fixture = createInteriorJunctionFixture()
  const original = structuredClone(fixture)
  const result = collapseSameNetCycles(fixture)

  expect(result.collapsedCycleCount).toBe(1)
  expect(result.traces[0]?.tracePath).toEqual([
    { x: -2, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 2 },
    { x: 1, y: 2 },
    { x: 1, y: 4 },
  ])
  expect(result.traces[1]).toEqual(fixture.traces[1])
  expect(getVisibleTraceLength(result.traces)).toBeLessThan(
    getVisibleTraceLength(fixture.traces),
  )
  expect(getVisibleTraceSegmentCount(result.traces)).toBeLessThan(
    getVisibleTraceSegmentCount(fixture.traces),
  )
  expect(fixture).toEqual(original)
  expect(
    collapseSameNetCycles({ ...fixture, traces: result.traces }).traces,
  ).toEqual(result.traces)
})

test.each(["reverse", "rotate", "swap-order"])(
  "supports %s paths for interior junction cycles without coordinate assumptions",
  (mode) => {
    const fixture = createInteriorJunctionFixture()
    if (mode === "reverse") {
      for (const trace of fixture.traces) trace.tracePath.reverse()
    } else if (mode === "rotate") {
      for (const trace of fixture.traces) {
        trace.tracePath = trace.tracePath.map(({ x, y }) => ({ x: -y, y: x }))
        trace.pins = [
          { ...trace.pins[0], x: -trace.pins[0].y, y: trace.pins[0].x },
          { ...trace.pins[1], x: -trace.pins[1].y, y: trace.pins[1].x },
        ]
      }
      for (const chip of fixture.inputProblem.chips) {
        chip.pins = chip.pins.map((pin) => ({ ...pin, x: -pin.y, y: pin.x }))
      }
    } else {
      fixture.traces.reverse()
    }

    const result = collapseSameNetCycles(fixture)
    expect(result.collapsedCycleCount).toBe(1)
    expect(getVisibleTraceLength(result.traces)).toBe(
      getVisibleTraceLength(fixture.traces) - 2,
    )
    const collapsedDetour = result.traces.find(
      (trace) => trace.mspPairId === "detour-trace",
    )!
    if (mode === "rotate") {
      expect(collapsedDetour.tracePath).toEqual([
        { x: -0, y: -2 },
        { x: -0, y: 0 },
        { x: -2, y: 0 },
        { x: -2, y: 1 },
        { x: -4, y: 1 },
      ])
    } else if (mode === "reverse") {
      expect(collapsedDetour.tracePath).toEqual([
        { x: 1, y: 4 },
        { x: 1, y: 2 },
        { x: 0, y: 2 },
        { x: 0, y: 0 },
        { x: -2, y: 0 },
      ])
    } else {
      expect(collapsedDetour.tracePath).toEqual([
        { x: -2, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 2 },
        { x: 1, y: 2 },
        { x: 1, y: 4 },
      ])
    }
  },
)

test("does not collapse an interior cycle across different nets", () => {
  const fixture = createInteriorJunctionFixture()
  fixture.traces[1]!.globalConnNetId = "other-net"
  const result = collapseSameNetCycles(fixture)

  expect(result.collapsedCycleCount).toBe(0)
  expect(result.traces).toEqual(fixture.traces)
})

test("retains an interior cycle edge that supports another branch, pin, or unassociated label", () => {
  const withBranch = createInteriorJunctionFixture()
  withBranch.traces.push(
    createTraceFixture({
      mspPairId: "branch-load",
      pinIds: ["junction", "load"],
      tracePath: [
        { x: 0.5, y: 1 },
        { x: 0.5, y: 0.4 },
      ],
    }),
  )
  const branchResult = collapseSameNetCycles(withBranch)
  expect(branchResult.traces[0]).toEqual(withBranch.traces[0])

  // When both sides of the loop carry attachments, neither side is redundant.
  withBranch.inputProblem.chips[1]!.pins.push({
    pinId: "rail-tap-pin",
    x: 0,
    y: 1.5,
  })
  expect(collapseSameNetCycles(withBranch).traces).toEqual(withBranch.traces)

  const withInteriorPinsOnBothSides = createInteriorJunctionFixture()
  withInteriorPinsOnBothSides.inputProblem.chips[0]!.pins.push({
    pinId: "detour-tap-pin",
    x: 0.5,
    y: 1,
  })
  withInteriorPinsOnBothSides.inputProblem.chips[1]!.pins.push({
    pinId: "rail-tap-pin",
    x: 0,
    y: 1.5,
  })
  expect(collapseSameNetCycles(withInteriorPinsOnBothSides).traces).toEqual(
    withInteriorPinsOnBothSides.traces,
  )

  const withAttachedLabel = createInteriorJunctionFixture()
  withAttachedLabel.netLabelPlacements.push({
    globalConnNetId: "same-net",
    dcConnNetId: "same-net",
    mspConnectionPairIds: ["detour-trace"],
    pinIds: [],
    orientation: "y-",
    anchorPoint: { x: 0.5, y: 1 },
    width: 0.4,
    height: 0.2,
    center: { x: 0.5, y: 0.8 },
  })
  const labelResult = collapseSameNetCycles(withAttachedLabel)
  expect(labelResult.collapsedCycleCount).toBe(1)
  expect(labelResult.netLabelPlacements[0]?.anchorPoint).toEqual({
    x: 0.5,
    y: 2,
  })

  const withBlockedDonorLabel = createInteriorJunctionFixture()
  withBlockedDonorLabel.netLabelPlacements.push({
    globalConnNetId: "foreign-net",
    dcConnNetId: "foreign-net",
    mspConnectionPairIds: ["foreign-pair"],
    pinIds: [],
    orientation: "y+",
    anchorPoint: { x: 0.5, y: 2 },
    width: 0.4,
    height: 0.2,
    center: { x: 0.5, y: 2 },
  })
  const blockedResult = collapseSameNetCycles(withBlockedDonorLabel)
  expect(blockedResult.traces[0]).toEqual(withBlockedDonorLabel.traces[0])
})
