import type { Point } from "@tscircuit/math-utils"

export const applyJogToTerminalSegment = ({
  pts,
  segmentIndex: si,
  offset,
  JOG_SIZE,
  EPS = 1e-6,
}: {
  pts: Point[]
  segmentIndex: number
  offset: number
  JOG_SIZE: number
  EPS?: number
}) => {
  if (si !== 0 && si !== pts.length - 2) return

  const start = pts[si]
  const end = pts[si + 1]
  if (!start || !end) return
  const isVertical = Math.abs(start.x - end.x) < EPS
  const isHorizontal = Math.abs(start.y - end.y) < EPS
  if (!isVertical && !isHorizontal) return

  const segLen = isVertical
    ? Math.abs(end.y - start.y)
    : Math.abs(end.x - start.x)
  if (segLen <= EPS) return

  const segDir = isVertical
    ? end.y > start.y
      ? 1
      : -1
    : end.x > start.x
      ? 1
      : -1

  if (pts.length === 2) {
    const jogDistance = segLen <= JOG_SIZE * 2 + EPS ? segLen / 3 : JOG_SIZE
    // The segment is both the first and last segment: both endpoints are
    // pins, so jog inward on both sides to keep the endpoints anchored
    if (isVertical) {
      const jogYNearStart = start.y + segDir * jogDistance
      const jogYNearEnd = end.y - segDir * jogDistance
      pts.splice(
        1,
        0,
        { x: start.x, y: jogYNearStart },
        { x: start.x + offset, y: jogYNearStart },
        { x: end.x + offset, y: jogYNearEnd },
        { x: end.x, y: jogYNearEnd },
      )
    } else {
      // Horizontal
      const jogXNearStart = start.x + segDir * jogDistance
      const jogXNearEnd = end.x - segDir * jogDistance
      pts.splice(
        1,
        0,
        { x: jogXNearStart, y: start.y },
        { x: jogXNearStart, y: start.y + offset },
        { x: jogXNearEnd, y: end.y + offset },
        { x: jogXNearEnd, y: end.y },
      )
    }
    return
  }

  const jogDistance = segLen <= JOG_SIZE + EPS ? segLen / 2 : JOG_SIZE

  if (si === 0) {
    if (isVertical) {
      const jogY = start.y + segDir * jogDistance
      pts.splice(
        1,
        1,
        { x: start.x, y: jogY },
        { x: start.x + offset, y: jogY },
        { x: end.x + offset, y: end.y },
      )
    } else {
      // Horizontal
      const jogX = start.x + segDir * jogDistance
      pts.splice(
        1,
        1,
        { x: jogX, y: start.y },
        { x: jogX, y: start.y + offset },
        { x: end.x, y: end.y + offset },
      )
    }
  } else {
    // si === pts.length - 2
    if (isVertical) {
      const jogY = end.y - segDir * jogDistance
      pts.splice(
        si,
        1,
        { x: start.x + offset, y: start.y },
        { x: end.x + offset, y: jogY },
        { x: end.x, y: jogY },
      )
    } else {
      // Horizontal
      const jogX = end.x - segDir * jogDistance
      pts.splice(
        si,
        1,
        { x: start.x, y: start.y + offset },
        { x: jogX, y: end.y + offset },
        { x: jogX, y: end.y },
      )
    }
  }
}
