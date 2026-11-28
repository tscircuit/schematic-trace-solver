import { expect, test } from "bun:test"
import { getAnchoredNetLabelRenderedBounds } from "lib/solvers/InlineNetLabelSolver/getAnchoredNetLabelRenderedBounds"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { pathIntersectsRenderedLabel } from "lib/utils/pathIntersectsRenderedLabel"

test("pathIntersectsRenderedLabel matches rendered bounds for vertical and fallback horizontal NetLabelPlacements", () => {
  const verticalLabel: NetLabelPlacement = {
    globalConnNetId: "net_spi",
    netId: "SPI_MOSI",
    netLabelText: "SPI_MOSI",
    mspConnectionPairIds: [],
    pinIds: ["U1.1"],
    orientation: "y+",
    anchorPoint: { x: 0, y: 0 },
    width: 0.9,
    height: 0.2,
    center: { x: 0, y: 0.1 },
  }
  const renderedBounds = getAnchoredNetLabelRenderedBounds(verticalLabel)
  expect(renderedBounds.maxY).toBeCloseTo(0.9, 6)
  expect(
    pathIntersectsRenderedLabel(
      [
        { x: -1, y: 0.6 },
        { x: 1, y: 0.6 },
      ],
      verticalLabel,
    ),
  ).toBe(true)
  expect(
    pathIntersectsRenderedLabel(
      [
        { x: 0.35, y: -0.5 },
        { x: 0.35, y: 0.5 },
      ],
      verticalLabel,
    ),
  ).toBe(false)

  const fallbackHorizontalRail: NetLabelPlacement = {
    globalConnNetId: "net_vcc",
    netId: "VCC",
    mspConnectionPairIds: [],
    pinIds: ["U1.2"],
    orientation: "x+",
    anchorPoint: { x: 0, y: 0 },
    width: 0.2,
    height: 0.8,
    center: { x: 0.1, y: 0 },
  }
  expect(
    pathIntersectsRenderedLabel(
      [
        { x: 0.5, y: -1 },
        { x: 0.5, y: 1 },
      ],
      fallbackHorizontalRail,
    ),
  ).toBe(true)
})
