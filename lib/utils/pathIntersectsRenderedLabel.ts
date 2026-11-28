import {
  doesSegmentIntersectRect,
  getBoundFromCenteredRect,
  type Point,
} from "@tscircuit/math-utils"
import { getAnchoredNetLabelRenderedBounds } from "lib/solvers/InlineNetLabelSolver/getAnchoredNetLabelRenderedBounds"
import type { InlineNetLabelPlacement } from "lib/solvers/InlineNetLabelSolver/InlineNetLabelSolver"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { getCenterFromAnchor } from "lib/solvers/NetLabelPlacementSolver/SingleNetLabelPlacementSolver/geometry"

/** Returns whether a path crosses the rendered text bounds of a net label. */
export const pathIntersectsRenderedLabel = (
  path: Point[],
  label: NetLabelPlacement | InlineNetLabelPlacement,
) => {
  let bounds =
    "axis" in label
      ? getBoundFromCenteredRect({
          center: label.center,
          width: label.axis === "y" ? label.height : label.width,
          height: label.axis === "y" ? label.width : label.height,
        })
      : getAnchoredNetLabelRenderedBounds(label)
  if (!("axis" in label)) {
    const anchoredCenter = getCenterFromAnchor(
      label.anchorPoint,
      label.orientation,
      label.width,
      label.height,
    )
    const offsetX = label.center.x - anchoredCenter.x
    const offsetY = label.center.y - anchoredCenter.y
    bounds = {
      minX: bounds.minX + offsetX,
      maxX: bounds.maxX + offsetX,
      minY: bounds.minY + offsetY,
      maxY: bounds.maxY + offsetY,
    }
  }
  for (let pathIndex = 0; pathIndex < path.length - 1; pathIndex++) {
    const startPoint = path[pathIndex]
    const endPoint = path[pathIndex + 1]
    if (
      startPoint &&
      endPoint &&
      doesSegmentIntersectRect(startPoint, endPoint, bounds)
    ) {
      return true
    }
  }
  return false
}
