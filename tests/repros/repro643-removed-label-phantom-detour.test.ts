import { expect, test } from "bun:test"
import { getOutputLabelCollisions } from "lib/solvers/InlineNetLabelSolver/getOutputLabelCollisions"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import inputProblem from "tests/bug-reports/bug-report-20260708T095725Z/bug-report-20260708T095725Z.json"

test("issue #643: removes phantom detour on U1.13-RFSET.1 after U1.12 port-only label is recovered as a trace", () => {
  const solver = new SchematicTracePipelineSolver(inputProblem as any)
  solver.solve()

  expect(solver.solved).toBe(true)

  const output = solver.netLabelToTraceSolver!.getOutput()
  const u13Trace = output.traces.find(
    (trace) =>
      trace.pinIds.includes("U1.13") && trace.pinIds.includes("RFSET.1"),
  )
  expect(u13Trace).toBeDefined()

  // U1.12's 1.96mm port-only label was recovered into a direct trace, so
  // U1.13-RFSET.1 must no longer keep its 2.06mm detour out to x = 3.11.
  const maxU13X = Math.max(...u13Trace!.tracePath.map((point) => point.x))
  expect(maxU13X).toBeLessThan(1.5)

  // U1.13's attached net label must remain anchored on U1.13-RFSET.1 with zero collisions.
  const u13Label = output.netLabelPlacements.find((label) =>
    label.mspConnectionPairIds.includes(u13Trace!.mspPairId),
  )
  expect(u13Label).toBeDefined()
  expect(
    tracePathContainsPoint(u13Trace!.tracePath, u13Label!.anchorPoint),
  ).toBe(true)
  expect(getOutputLabelCollisions(output)).toEqual([])
})
