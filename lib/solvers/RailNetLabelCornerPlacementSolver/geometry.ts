import type { Point } from "@tscircuit/math-utils"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import type { Bounds } from "./types"

export const EPS = 1e-6

export const isTraceLine = (trace: SolvedTracePath) =>
  getUniquePinCount(trace.pinIds) >= 2

export const rectsOverlap = (a: Bounds, b: Bounds) =>
  Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > EPS &&
  Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > EPS

export const getTraceCorners = (path: Point[]) => {
  const corners: Point[] = []
  const distinctPoints: Point[] = []
  for (const point of path) {
    const previous = distinctPoints[distinctPoints.length - 1]
    if (
      previous &&
      Math.abs(point.x - previous.x) <= EPS &&
      Math.abs(point.y - previous.y) <= EPS
    ) {
      continue
    }
    distinctPoints.push(point)
  }
  for (let i = 1; i < distinctPoints.length - 1; i++) {
    const previousPoint = distinctPoints[i - 1]
    const cornerPoint = distinctPoints[i]
    const nextPoint = distinctPoints[i + 1]
    if (
      previousPoint &&
      cornerPoint &&
      nextPoint &&
      isTraceCorner(previousPoint, cornerPoint, nextPoint)
    ) {
      corners.push(cornerPoint)
    }
  }
  return corners
}

export const tracePathContainsPoint = (path: Point[], point: Point) => {
  for (let i = 0; i < path.length - 1; i++) {
    if (isPointOnSegment(point, path[i]!, path[i + 1]!)) return true
  }
  return false
}

export const getDistance = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y)

const getUniquePinCount = (pinIds: string[]) => new Set(pinIds).size

const isTraceCorner = (a: Point, b: Point, c: Point) =>
  getSegmentOrientation(a, b) !== getSegmentOrientation(b, c)

const isPointOnSegment = (point: Point, start: Point, end: Point) => {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) {
    return Math.hypot(point.x - start.x, point.y - start.y) <= EPS
  }
  const projection = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared,
    ),
  )
  return (
    Math.hypot(
      point.x - (start.x + projection * dx),
      point.y - (start.y + projection * dy),
    ) <= EPS
  )
}

const getSegmentOrientation = (a: Point, b: Point) =>
  Math.abs(a.y - b.y) <= EPS ? "horizontal" : "vertical"
