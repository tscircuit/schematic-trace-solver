import { expect, test } from "bun:test"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import type { InputProblem } from "lib/types/InputProblem"

test("places a net label on a sandwiched multi-island power rail instead of dropping it", () => {
  // Chip with three interleaved vertical rails on the left side:
  //   LDOA1V8 (outer), V3V3 (sandwiched in middle), V0V9 (inner), plus a
  //   separate V3V3 pin further up so V3V3 has two disconnected islands.
  const inputProblem: InputProblem = {
    chips: [
      {
        chipId: "U1",
        center: { x: 0, y: 0 },
        width: 3.8,
        height: 12,
        pins: [
          { pinId: "p_v3v3_top", x: -1.9, y: 4.0, _facingDirection: "x-" },
          { pinId: "p_ldo_1", x: -1.9, y: 0.5, _facingDirection: "x-" },
          { pinId: "p_v0v9_1", x: -1.9, y: 0.0, _facingDirection: "x-" },
          { pinId: "p_ldo_2", x: -1.9, y: -0.5, _facingDirection: "x-" },
          { pinId: "p_v3v3_1", x: -1.9, y: -1.0, _facingDirection: "x-" },
          { pinId: "p_v3v3_2", x: -1.9, y: -1.5, _facingDirection: "x-" },
          { pinId: "p_v0v9_2", x: -1.9, y: -2.0, _facingDirection: "x-" },
          { pinId: "p_v3v3_3", x: -1.9, y: -2.5, _facingDirection: "x-" },
          { pinId: "p_ldo_3", x: -1.9, y: -3.5, _facingDirection: "x-" },
        ],
      },
    ],
    directConnections: [],
    netConnections: [
      {
        netId: "LDOA1V8",
        pinIds: ["p_ldo_1", "p_ldo_2", "p_ldo_3"],
        netLabelWidth: 0.96,
      },
      {
        netId: "V3V3",
        pinIds: ["p_v3v3_top", "p_v3v3_1", "p_v3v3_2", "p_v3v3_3"],
        netLabelWidth: 0.6,
      },
      {
        netId: "V0V9",
        pinIds: ["p_v0v9_1", "p_v0v9_2"],
        netLabelWidth: 0.6,
      },
    ],
    availableNetLabelOrientations: {
      LDOA1V8: ["y+"],
      V3V3: ["y+"],
      V0V9: ["y+"],
    },
    maxMspPairDistance: 4.5,
  }

  const solver = new SchematicTracePipelineSolver(inputProblem)
  solver.solve()

  const { netLabelPlacements } = solver.netLabelToTraceSolver!.getOutput()
  const v3v3Labels = netLabelPlacements.filter((l) => l.netId === "V3V3")

  // Both the upper standalone V3V3 pin and the lower 3-pin sandwiched V3V3
  // trace island must receive a V3V3 net label so they stay electrically joined.
  expect(v3v3Labels.length).toBe(2)
  const lowerIslandLabel = v3v3Labels.find((l) =>
    l.pinIds.some(
      (p) => p === "p_v3v3_1" || p === "p_v3v3_2" || p === "p_v3v3_3",
    ),
  )
  expect(lowerIslandLabel).toBeDefined()
  expect(lowerIslandLabel!.orientation).toBe("y+")
})
