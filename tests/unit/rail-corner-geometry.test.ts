import { expect, test } from "bun:test"
import {
  getTraceCorners,
  tracePathContainsPoint,
} from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"

test("getTraceCorners ignores duplicate vertices on straight vertical traces", () => {
  expect(
    getTraceCorners([
      { x: 2, y: 0 },
      { x: 2, y: 3 },
      { x: 2, y: 3 },
      { x: 2, y: 6 },
    ]),
  ).toEqual([])
  expect(
    getTraceCorners([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 4 },
    ]),
  ).toEqual([{ x: 2, y: 0 }])
})

test("tracePathContainsPoint handles diagonal and degenerate segments accurately", () => {
  const diagonalPath = [
    { x: 0, y: 0 },
    { x: 4, y: 4 },
  ]
  expect(tracePathContainsPoint(diagonalPath, { x: 2, y: 2 })).toBe(true)
  expect(tracePathContainsPoint(diagonalPath, { x: 0, y: 3 })).toBe(false)
})
