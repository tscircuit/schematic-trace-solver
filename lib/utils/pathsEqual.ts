import type { Point } from "@tscircuit/math-utils"

const EPS = 1e-6

/** Whether two paths visit the same points in the same order. */
export const pathsEqual = (first: Point[], second: Point[]) =>
  first.length === second.length &&
  first.every(
    (point, index) =>
      Math.abs(point.x - second[index]!.x) <= EPS &&
      Math.abs(point.y - second[index]!.y) <= EPS,
  )
