import { expect, test } from "bun:test"
import { AvailableNetOrientationSolver } from "lib/solvers/AvailableNetOrientationSolver/AvailableNetOrientationSolver"
import { rectsOverlap } from "lib/solvers/AvailableNetOrientationSolver/geometry"
import { getRectBounds } from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/geometry"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import bugReport768 from "tests/bug-reports/bug-report-20260804T171919Z/bug-report-20260804T171919Z.json"

test("AvailableNetOrientationSolver breaks deadlock between coincident wrong-orientation queued labels (#768)", () => {
  const inputProblem = {
    chips: [
      {
        chipId: "C1",
        center: { x: 13.27, y: -18.56 },
        width: 1.08,
        height: 0.2,
        pins: [{ pinId: "P1", x: 12.73, y: -18.56 }],
      },
      {
        chipId: "C2",
        center: { x: 13.27, y: -18.56 },
        width: 1.08,
        height: 0.2,
        pins: [{ pinId: "P2", x: 12.73, y: -18.56 }],
      },
    ],
    directConnections: [],
    netConnections: [
      {
        netId: "V3V3",
        pinIds: ["P1"],
        netLabelWidth: 0.42,
        netLabelHeight: 0.6,
      },
      {
        netId: "GND",
        isGround: true,
        pinIds: ["P2"],
        netLabelWidth: 0.42,
        netLabelHeight: 0.48,
      },
    ],
    availableNetLabelOrientations: {
      V3V3: ["y+"],
      GND: ["y-"],
    },
  }

  const solver = new AvailableNetOrientationSolver({
    inputProblem: inputProblem as any,
    traces: [],
    netLabelPlacements: [
      {
        globalConnNetId: "net_v3v3",
        netId: "V3V3",
        mspConnectionPairIds: [],
        pinIds: ["P1"],
        orientation: "x-",
        anchorPoint: { x: 12.73, y: -18.56 },
        width: 0.42,
        height: 0.2,
        center: { x: 12.52, y: -18.56 },
      },
      {
        globalConnNetId: "net_gnd",
        netId: "GND",
        mspConnectionPairIds: [],
        pinIds: ["P2"],
        orientation: "x-",
        anchorPoint: { x: 12.73, y: -18.56 },
        width: 0.42,
        height: 0.2,
        center: { x: 12.52, y: -18.56 },
      },
    ],
  })

  solver.solve()
  const { netLabelPlacements } = solver.getOutput()
  const v3v3 = netLabelPlacements.find((l) => l.netId === "V3V3")!
  const gnd = netLabelPlacements.find((l) => l.netId === "GND")!

  expect(v3v3.orientation).toBe("y+")
  expect(gnd.orientation).toBe("y-")
  expect(
    rectsOverlap(
      getRectBounds(v3v3.center, v3v3.width, v3v3.height),
      getRectBounds(gnd.center, gnd.width, gnd.height),
    ),
  ).toBe(false)
})

test("bug-report-20260804T171919Z (#768) resolves coincident V3V3/GND overlap and trapped port 107 GND label", () => {
  const solver = new SchematicTracePipelineSolver(bugReport768 as any)
  solver.solve()

  const { netLabelPlacements } = solver.netLabelToTraceSolver!.getOutput()
  const port154 = netLabelPlacements.find((l) =>
    l.pinIds.includes("schematic_port_154"),
  )!
  const port152 = netLabelPlacements.find((l) =>
    l.pinIds.includes("schematic_port_152"),
  )!
  const port107 = netLabelPlacements.find((l) =>
    l.pinIds.includes("schematic_port_107"),
  )!

  expect(port154.orientation).toBe("y+")
  expect(port152.orientation).toBe("y-")
  expect(
    rectsOverlap(
      getRectBounds(port154.center, port154.width, port154.height),
      getRectBounds(port152.center, port152.width, port152.height),
    ),
  ).toBe(false)

  expect(port107.orientation).toBe("y-")
  const chip1 = (bugReport768 as any).chips.find(
    (c: any) => c.chipId === "schematic_component_1",
  )!
  const chip1Bounds = getRectBounds(chip1.center, chip1.width, chip1.height)
  const port107Bounds = getRectBounds(
    port107.center,
    port107.width,
    port107.height,
  )
  expect(rectsOverlap(port107Bounds, chip1Bounds)).toBe(false)
})
