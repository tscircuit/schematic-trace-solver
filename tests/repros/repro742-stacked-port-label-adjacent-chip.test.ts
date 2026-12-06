import { expect, test } from "bun:test"
import { pathIntersectsAnyNetLabel } from "lib/solvers/SameNetJunctionAlignmentSolver/pathIntersectsAnyNetLabel"
import { isPathCollidingWithObstacles } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceSingleLineSolver2/collisions"
import { getObstacleRects } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceSingleLineSolver2/rect"
import { SchematicTracePipelineSolver } from "lib/solvers/SchematicTracePipelineSolver/SchematicTracePipelineSolver"
import inputProblem from "tests/bug-reports/bug-report-20260730T061837Z/bug-report-20260730T061837Z.json"

test("issue #742: traces detour around stacked port-only net labels overlapping an adjacent chip", () => {
  const solver = new SchematicTracePipelineSolver(inputProblem as any)
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)

  const output = solver.sameNetJunctionAlignmentSolver!.getOutput()
  const obstacles = getObstacleRects(inputProblem as any)

  const collidingTraceIds: string[] = []
  for (const trace of output.traces) {
    const otherNetLabels = output.netLabelPlacements.filter(
      (label) => label.globalConnNetId !== trace.globalConnNetId,
    )
    if (
      pathIntersectsAnyNetLabel({
        path: trace.tracePath,
        netLabelPlacements: otherNetLabels,
      })
    ) {
      collidingTraceIds.push(trace.mspPairId)
    }
    expect(isPathCollidingWithObstacles(trace.tracePath, obstacles)).toBe(false)
  }

  expect(collidingTraceIds).toEqual([])
})
