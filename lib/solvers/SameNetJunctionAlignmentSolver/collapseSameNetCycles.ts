import type { Point } from "@tscircuit/math-utils"
import { getSegmentIntersection } from "@tscircuit/math-utils/line-intersections"
import { moveAttachedLabelsToReroutedTrace } from "lib/solvers/Example28Solver/labelMovement"
import type { NetLabelPlacement } from "lib/solvers/NetLabelPlacementSolver/NetLabelPlacementSolver"
import { tracePathContainsPoint } from "lib/solvers/RailNetLabelCornerPlacementSolver/geometry"
import type { SolvedTracePath } from "lib/solvers/SchematicTraceLinesSolver/SchematicTraceLinesSolver"
import {
  getRailOrientation,
  getVisibleTraceLength,
  getVisibleTraceSegmentCount,
  pointsEqual,
} from "lib/solvers/TraceCleanupSolver/sameNetRailAlignment/geometry"
import { simplifyPath } from "lib/solvers/TraceCleanupSolver/simplifyPath"
import { findPerpendicularPathCrossings } from "lib/solvers/TraceCleanupSolver/sub-solver/findIntersectionsWithObstacles"
import type { InputProblem } from "lib/types/InputProblem"
import { getSharedPin } from "./getSharedPin"
import {
  pathEntersAnyNetLabel,
  pathIntersectsAnyNetLabel,
} from "./pathIntersectsAnyNetLabel"

interface CollapseSameNetCyclesInput {
  inputProblem?: InputProblem
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
}

interface PathCrossing {
  intersectionPoint: Point
  targetSegmentIndex: number
  donorSegmentIndex: number
}

interface PathPosition {
  point: Point
  segmentIndex: number
  distanceAlongPath: number
}

interface SharedPathContact {
  point: Point
  targetPosition: PathPosition
  donorPosition: PathPosition
}

interface CycleCollapseCandidate {
  traceIndex: number
  tracePath: Point[]
  netLabelPlacements: NetLabelPlacement[]
  netVisibleLength: number
  netVisibleSegmentCount: number
}

const TRACE_LENGTH_EPSILON = 1e-6

const getOrthogonalSegmentIntersection = (
  firstStart: Point,
  firstEnd: Point,
  secondStart: Point,
  secondEnd: Point,
): Point | null => {
  const firstOrientation = getRailOrientation(firstStart, firstEnd)
  const secondOrientation = getRailOrientation(secondStart, secondEnd)
  if (
    !firstOrientation ||
    !secondOrientation ||
    firstOrientation === secondOrientation
  ) {
    return null
  }
  if (!getSegmentIntersection(firstStart, firstEnd, secondStart, secondEnd)) {
    return null
  }
  return firstOrientation === "vertical"
    ? { x: firstStart.x, y: secondStart.y }
    : { x: secondStart.x, y: firstStart.y }
}

const getTracePathStartingAtPin = (
  trace: SolvedTracePath,
  pin: Point,
): Point[] | null => {
  const pathStart = trace.tracePath[0]
  const pathEnd = trace.tracePath.at(-1)
  if (!pathStart || !pathEnd) return null
  if (pointsEqual(pathStart, pin)) return trace.tracePath
  if (pointsEqual(pathEnd, pin)) return [...trace.tracePath].reverse()
  return null
}

const getPerpendicularPathCrossings = (
  targetPath: Point[],
  donorPath: Point[],
): PathCrossing[] => {
  const crossings: PathCrossing[] = []
  const sharedEndpoint = targetPath[0]!

  for (
    let targetSegmentIndex = 0;
    targetSegmentIndex < targetPath.length - 1;
    targetSegmentIndex++
  ) {
    const targetStart = targetPath[targetSegmentIndex]!
    const targetEnd = targetPath[targetSegmentIndex + 1]!
    const targetOrientation = getRailOrientation(targetStart, targetEnd)
    if (!targetOrientation) continue

    for (
      let donorSegmentIndex = 0;
      donorSegmentIndex < donorPath.length - 1;
      donorSegmentIndex++
    ) {
      const donorStart = donorPath[donorSegmentIndex]!
      const donorEnd = donorPath[donorSegmentIndex + 1]!
      const intersectionPoint = getOrthogonalSegmentIntersection(
        targetStart,
        targetEnd,
        donorStart,
        donorEnd,
      )
      if (
        !intersectionPoint ||
        pointsEqual(intersectionPoint, sharedEndpoint)
      ) {
        continue
      }

      crossings.push({
        intersectionPoint,
        targetSegmentIndex,
        donorSegmentIndex,
      })
    }
  }

  return crossings
}

const getManhattanDistance = (first: Point, second: Point) =>
  Math.abs(second.x - first.x) + Math.abs(second.y - first.y)

const getCumulativeDistances = (path: Point[]): number[] => {
  const distances = [0]
  for (let index = 0; index < path.length - 1; index++) {
    distances.push(
      distances[index]! + getManhattanDistance(path[index]!, path[index + 1]!),
    )
  }
  return distances
}

const getPathArcLength = (path: Point[]) => getCumulativeDistances(path).at(-1)!

const createPathPosition = (
  path: Point[],
  cumulativeDistances: number[],
  segmentIndex: number,
  point: Point,
): PathPosition => ({
  point,
  segmentIndex,
  distanceAlongPath:
    cumulativeDistances[segmentIndex]! +
    getManhattanDistance(path[segmentIndex]!, point),
})

const slicePathForward = (
  path: Point[],
  startPosition: PathPosition,
  endPosition: PathPosition,
): Point[] => [
  startPosition.point,
  ...path.slice(startPosition.segmentIndex + 1, endPosition.segmentIndex + 1),
  endPosition.point,
]

const slicePathBetween = (
  path: Point[],
  startPosition: PathPosition,
  endPosition: PathPosition,
): Point[] => {
  if (startPosition.distanceAlongPath <= endPosition.distanceAlongPath) {
    return slicePathForward(path, startPosition, endPosition)
  }
  return slicePathForward(path, endPosition, startPosition).reverse()
}

const getSharedPathContacts = (
  targetPath: Point[],
  donorPath: Point[],
): SharedPathContact[] => {
  if (targetPath.length < 2 || donorPath.length < 2) return []

  const targetDistances = getCumulativeDistances(targetPath)
  const donorDistances = getCumulativeDistances(donorPath)
  const contacts: SharedPathContact[] = []

  const addContact = (
    point: Point,
    targetSegmentIndex: number,
    donorSegmentIndex: number,
  ) => {
    const targetPosition = createPathPosition(
      targetPath,
      targetDistances,
      targetSegmentIndex,
      point,
    )
    const donorPosition = createPathPosition(
      donorPath,
      donorDistances,
      donorSegmentIndex,
      point,
    )
    const isDuplicate = contacts.some(
      (existing) =>
        Math.abs(
          existing.targetPosition.distanceAlongPath -
            targetPosition.distanceAlongPath,
        ) <= TRACE_LENGTH_EPSILON &&
        Math.abs(
          existing.donorPosition.distanceAlongPath -
            donorPosition.distanceAlongPath,
        ) <= TRACE_LENGTH_EPSILON,
    )
    if (!isDuplicate) {
      contacts.push({ point, targetPosition, donorPosition })
    }
  }

  for (
    let targetSegmentIndex = 0;
    targetSegmentIndex < targetPath.length - 1;
    targetSegmentIndex++
  ) {
    const targetStart = targetPath[targetSegmentIndex]!
    const targetEnd = targetPath[targetSegmentIndex + 1]!
    const targetOrientation = getRailOrientation(targetStart, targetEnd)
    if (!targetOrientation) continue

    for (
      let donorSegmentIndex = 0;
      donorSegmentIndex < donorPath.length - 1;
      donorSegmentIndex++
    ) {
      const donorStart = donorPath[donorSegmentIndex]!
      const donorEnd = donorPath[donorSegmentIndex + 1]!
      const donorOrientation = getRailOrientation(donorStart, donorEnd)
      if (!donorOrientation) continue

      if (donorOrientation !== targetOrientation) {
        const intersectionPoint = getOrthogonalSegmentIntersection(
          targetStart,
          targetEnd,
          donorStart,
          donorEnd,
        )
        if (intersectionPoint) {
          addContact(intersectionPoint, targetSegmentIndex, donorSegmentIndex)
        }
        continue
      }

      for (const targetEndpoint of [targetStart, targetEnd]) {
        if (tracePathContainsPoint([donorStart, donorEnd], targetEndpoint)) {
          addContact(targetEndpoint, targetSegmentIndex, donorSegmentIndex)
        }
      }
      for (const donorEndpoint of [donorStart, donorEnd]) {
        if (tracePathContainsPoint([targetStart, targetEnd], donorEndpoint)) {
          addContact(donorEndpoint, targetSegmentIndex, donorSegmentIndex)
        }
      }
    }
  }

  return contacts.sort(
    (first, second) =>
      first.targetPosition.distanceAlongPath -
      second.targetPosition.distanceAlongPath,
  )
}

const buildCollapsedSelfCyclePath = (
  path: Point[],
  firstSegmentIndex: number,
  secondSegmentIndex: number,
) => {
  const intersectionPoint = getOrthogonalSegmentIntersection(
    path[firstSegmentIndex]!,
    path[firstSegmentIndex + 1]!,
    path[secondSegmentIndex]!,
    path[secondSegmentIndex + 1]!,
  )
  if (!intersectionPoint) return path
  return simplifyPath([
    ...path.slice(0, firstSegmentIndex + 1),
    intersectionPoint,
    ...path.slice(secondSegmentIndex + 1),
  ])
}

const buildCollapsedSharedPinCyclePath = ({
  targetTrace,
  targetPath,
  donorPath,
  crossing,
}: {
  targetTrace: SolvedTracePath
  targetPath: Point[]
  donorPath: Point[]
  crossing: PathCrossing
}) => {
  const pathFromSharedPin = simplifyPath([
    ...donorPath.slice(0, crossing.donorSegmentIndex + 1),
    crossing.intersectionPoint,
    ...targetPath.slice(crossing.targetSegmentIndex + 1),
  ])
  if (pointsEqual(targetTrace.tracePath[0]!, targetPath[0]!)) {
    return pathFromSharedPin
  }
  return pathFromSharedPin.reverse()
}

const buildCollapsedBridgeCyclePath = ({
  targetPath,
  donorPath,
  firstContact,
  secondContact,
}: {
  targetPath: Point[]
  donorPath: Point[]
  firstContact: SharedPathContact
  secondContact: SharedPathContact
}) =>
  simplifyPath([
    ...targetPath.slice(0, firstContact.targetPosition.segmentIndex + 1),
    ...slicePathBetween(
      donorPath,
      firstContact.donorPosition,
      secondContact.donorPosition,
    ),
    ...targetPath.slice(secondContact.targetPosition.segmentIndex + 1),
  ])

const pathsTouch = (first: Point[], second: Point[]) =>
  first.some((point) => tracePathContainsPoint(second, point)) ||
  second.some((point) => tracePathContainsPoint(first, point)) ||
  first
    .slice(1)
    .some((end, index) =>
      second
        .slice(1)
        .some((otherEnd, otherIndex) =>
          getOrthogonalSegmentIntersection(
            first[index]!,
            end,
            second[otherIndex]!,
            otherEnd,
          ),
        ),
    )

const getConnectedTraceComponentCount = (traces: SolvedTracePath[]) => {
  const visited = new Set<number>()
  let componentCount = 0

  for (let startIndex = 0; startIndex < traces.length; startIndex++) {
    if (visited.has(startIndex)) continue
    componentCount++
    const queue = [startIndex]
    visited.add(startIndex)
    while (queue.length > 0) {
      const currentIndex = queue.shift()!
      const currentPath = traces[currentIndex]!.tracePath
      for (let otherIndex = 0; otherIndex < traces.length; otherIndex++) {
        if (visited.has(otherIndex)) continue
        if (pathsTouch(currentPath, traces[otherIndex]!.tracePath)) {
          visited.add(otherIndex)
          queue.push(otherIndex)
        }
      }
    }
  }

  return componentCount
}

const preservesSameNetAttachments = ({
  targetTrace,
  sameNetTraces,
  candidateNetTraces,
  netPins,
  baselineComponentCount,
}: {
  targetTrace: SolvedTracePath
  sameNetTraces: SolvedTracePath[]
  candidateNetTraces: SolvedTracePath[]
  netPins: Point[]
  baselineComponentCount: number
}) => {
  for (const pin of netPins) {
    if (!tracePathContainsPoint(targetTrace.tracePath, pin)) continue
    if (
      !candidateNetTraces.some((trace) =>
        tracePathContainsPoint(trace.tracePath, pin),
      )
    ) {
      return false
    }
  }

  for (const otherTrace of sameNetTraces) {
    if (otherTrace.mspPairId === targetTrace.mspPairId) continue
    const endpoints = [otherTrace.tracePath[0], otherTrace.tracePath.at(-1)]
    for (const endpoint of endpoints) {
      if (!endpoint) continue
      if (!tracePathContainsPoint(targetTrace.tracePath, endpoint)) continue
      const stillSupported = candidateNetTraces.some(
        (candidateTrace) =>
          candidateTrace.mspPairId !== otherTrace.mspPairId &&
          tracePathContainsPoint(candidateTrace.tracePath, endpoint),
      )
      if (!stillSupported) return false
    }
  }

  return (
    getConnectedTraceComponentCount(candidateNetTraces) <=
    baselineComponentCount
  )
}

const getNetLabelPlacementsForCycleCollapse = ({
  targetTrace,
  tracePath,
  candidateNetTraces,
  netLabelPlacements,
}: {
  targetTrace: SolvedTracePath
  tracePath: Point[]
  candidateNetTraces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
}): NetLabelPlacement[] | null => {
  const candidateNetLabelPlacements = moveAttachedLabelsToReroutedTrace({
    trace: targetTrace,
    originalTracePath: targetTrace.tracePath,
    reroutedTracePath: tracePath,
    netLabelPlacements,
  })

  for (
    let labelIndex = 0;
    labelIndex < netLabelPlacements.length;
    labelIndex++
  ) {
    const label = netLabelPlacements[labelIndex]!
    if (label.globalConnNetId !== targetTrace.globalConnNetId) continue
    if (!tracePathContainsPoint(targetTrace.tracePath, label.anchorPoint)) {
      continue
    }
    const candidateLabel = candidateNetLabelPlacements[labelIndex]!
    const labelAssociatedWithTarget = label.mspConnectionPairIds.includes(
      targetTrace.mspPairId,
    )
    if (
      labelAssociatedWithTarget &&
      !tracePathContainsPoint(tracePath, candidateLabel.anchorPoint)
    ) {
      return null
    }
    if (
      !labelAssociatedWithTarget &&
      !candidateNetTraces.some((trace) =>
        tracePathContainsPoint(trace.tracePath, candidateLabel.anchorPoint),
      )
    ) {
      return null
    }
  }

  const otherNetLabelPlacements = candidateNetLabelPlacements.filter(
    (label) => label.globalConnNetId !== targetTrace.globalConnNetId,
  )
  if (
    pathIntersectsAnyNetLabel({
      path: tracePath,
      netLabelPlacements: otherNetLabelPlacements,
    })
  ) {
    return null
  }

  const sameNetLabelPlacements = candidateNetLabelPlacements.filter(
    (label) => label.globalConnNetId === targetTrace.globalConnNetId,
  )
  if (
    pathEntersAnyNetLabel({
      path: tracePath,
      netLabelPlacements: sameNetLabelPlacements,
    })
  ) {
    return null
  }
  return candidateNetLabelPlacements
}

const candidateIsBetter = (
  candidate: CycleCollapseCandidate,
  bestCandidate: CycleCollapseCandidate | null,
) => {
  if (!bestCandidate) return true
  const visibleLengthDelta =
    candidate.netVisibleLength - bestCandidate.netVisibleLength
  if (Math.abs(visibleLengthDelta) > TRACE_LENGTH_EPSILON) {
    return visibleLengthDelta < 0
  }
  return candidate.netVisibleSegmentCount < bestCandidate.netVisibleSegmentCount
}

const isSimpleOrthogonalTracePath = (
  tracePath: Point[],
  visibleLength: number,
) => {
  if (tracePath.length < 2) return false
  if (getPathArcLength(tracePath) > visibleLength + TRACE_LENGTH_EPSILON) {
    return false
  }
  return (
    findPerpendicularPathCrossings(tracePath, tracePath, {
      includeTerminalSegments: true,
    }).length === 0
  )
}

const getBestCycleCollapseCandidateForTrace = ({
  traceIndex,
  targetTrace,
  traces,
  netLabelPlacements,
  allPins,
  mode,
}: {
  traceIndex: number
  targetTrace: SolvedTracePath
  traces: SolvedTracePath[]
  netLabelPlacements: NetLabelPlacement[]
  allPins: Point[]
  mode: "endpoint" | "bridge"
}): CycleCollapseCandidate | null => {
  const sameNetTraces = traces.filter(
    (trace) => trace.globalConnNetId === targetTrace.globalConnNetId,
  )
  const netPins = [...allPins, ...sameNetTraces.flatMap((trace) => trace.pins)]
  const baselineComponentCount = getConnectedTraceComponentCount(sameNetTraces)
  const baselineNetVisibleLength = getVisibleTraceLength(sameNetTraces)
  const baselineTargetVisibleLength = getVisibleTraceLength([targetTrace])
  let bestCandidate: CycleCollapseCandidate | null = null

  const considerTracePath = (
    tracePath: Point[],
    checkSimplicityAndAttachments: boolean,
  ) => {
    const candidateTrace = { ...targetTrace, tracePath }
    const candidateTargetVisibleLength = getVisibleTraceLength([candidateTrace])
    if (
      candidateTargetVisibleLength >
      baselineTargetVisibleLength + TRACE_LENGTH_EPSILON
    ) {
      return
    }
    if (
      checkSimplicityAndAttachments &&
      !isSimpleOrthogonalTracePath(tracePath, candidateTargetVisibleLength)
    ) {
      return
    }

    const candidateNetTraces = sameNetTraces.map((trace) => {
      if (trace.mspPairId === targetTrace.mspPairId) return candidateTrace
      return trace
    })
    if (
      checkSimplicityAndAttachments &&
      !preservesSameNetAttachments({
        targetTrace,
        sameNetTraces,
        candidateNetTraces,
        netPins,
        baselineComponentCount,
      })
    ) {
      return
    }

    const candidateNetLabelPlacements = getNetLabelPlacementsForCycleCollapse({
      targetTrace,
      tracePath,
      candidateNetTraces,
      netLabelPlacements,
    })
    if (!candidateNetLabelPlacements) return

    const netVisibleLength = getVisibleTraceLength(candidateNetTraces)
    if (netVisibleLength >= baselineNetVisibleLength - TRACE_LENGTH_EPSILON) {
      return
    }
    const candidate: CycleCollapseCandidate = {
      traceIndex,
      tracePath,
      netLabelPlacements: candidateNetLabelPlacements,
      netVisibleLength,
      netVisibleSegmentCount: getVisibleTraceSegmentCount(candidateNetTraces),
    }
    if (candidateIsBetter(candidate, bestCandidate)) {
      bestCandidate = candidate
    }
  }

  if (mode === "endpoint") {
    // Comparing a path with itself reports each crossing in both directions.
    const selfCrossings = findPerpendicularPathCrossings(
      targetTrace.tracePath,
      targetTrace.tracePath,
      { includeTerminalSegments: true },
    ).filter(
      ({ pathSegmentIndex, otherPathSegmentIndex }) =>
        pathSegmentIndex < otherPathSegmentIndex,
    )
    for (const crossing of selfCrossings) {
      considerTracePath(
        buildCollapsedSelfCyclePath(
          targetTrace.tracePath,
          crossing.pathSegmentIndex,
          crossing.otherPathSegmentIndex,
        ),
        false,
      )
    }

    for (const donorTrace of sameNetTraces) {
      if (donorTrace.mspPairId === targetTrace.mspPairId) continue
      const sharedPin = getSharedPin({
        donorTrace,
        branchTrace: targetTrace,
      })
      if (!sharedPin) continue
      const targetPath = getTracePathStartingAtPin(targetTrace, sharedPin)
      const donorPath = getTracePathStartingAtPin(donorTrace, sharedPin)
      if (!targetPath || !donorPath) continue

      const crossings = getPerpendicularPathCrossings(targetPath, donorPath)
      for (const crossing of crossings) {
        considerTracePath(
          buildCollapsedSharedPinCyclePath({
            targetTrace,
            targetPath,
            donorPath,
            crossing,
          }),
          false,
        )
      }
    }

    return bestCandidate
  }

  for (const donorTrace of sameNetTraces) {
    if (donorTrace.mspPairId === targetTrace.mspPairId) continue
    const contacts = getSharedPathContacts(
      targetTrace.tracePath,
      donorTrace.tracePath,
    )
    if (contacts.length < 2) continue

    for (let firstIndex = 0; firstIndex < contacts.length; firstIndex++) {
      const firstContact = contacts[firstIndex]!
      for (
        let secondIndex = firstIndex + 1;
        secondIndex < contacts.length;
        secondIndex++
      ) {
        const secondContact = contacts[secondIndex]!
        if (
          pointsEqual(firstContact.point, secondContact.point) ||
          Math.abs(
            secondContact.targetPosition.distanceAlongPath -
              firstContact.targetPosition.distanceAlongPath,
          ) <= TRACE_LENGTH_EPSILON ||
          Math.abs(
            secondContact.donorPosition.distanceAlongPath -
              firstContact.donorPosition.distanceAlongPath,
          ) <= TRACE_LENGTH_EPSILON
        ) {
          continue
        }
        considerTracePath(
          buildCollapsedBridgeCyclePath({
            targetPath: targetTrace.tracePath,
            donorPath: donorTrace.tracePath,
            firstContact,
            secondContact,
          }),
          true,
        )
      }
    }
  }

  return bestCandidate
}

export const collapseSameNetCycles = ({
  inputProblem,
  traces,
  netLabelPlacements,
}: CollapseSameNetCyclesInput) => {
  const outputTraces = [...traces]
  let outputNetLabelPlacements = [...netLabelPlacements]
  const allPins = inputProblem
    ? inputProblem.chips.flatMap((chip) => chip.pins)
    : []
  let collapsedCycleCount = 0
  let traceIndex = 0

  while (traceIndex < outputTraces.length) {
    const targetTrace = outputTraces[traceIndex]!
    const candidate = getBestCycleCollapseCandidateForTrace({
      traceIndex,
      targetTrace,
      traces: outputTraces,
      netLabelPlacements: outputNetLabelPlacements,
      allPins,
      mode: "endpoint",
    })
    if (!candidate) {
      traceIndex++
      continue
    }

    outputTraces[traceIndex] = {
      ...targetTrace,
      tracePath: candidate.tracePath,
    }
    outputNetLabelPlacements = candidate.netLabelPlacements
    collapsedCycleCount++
    traceIndex = 0
  }

  while (true) {
    let bestCollapse: CycleCollapseCandidate | null = null
    for (
      let candidateTraceIndex = 0;
      candidateTraceIndex < outputTraces.length;
      candidateTraceIndex++
    ) {
      const candidate = getBestCycleCollapseCandidateForTrace({
        traceIndex: candidateTraceIndex,
        targetTrace: outputTraces[candidateTraceIndex]!,
        traces: outputTraces,
        netLabelPlacements: outputNetLabelPlacements,
        allPins,
        mode: "bridge",
      })
      if (candidate && candidateIsBetter(candidate, bestCollapse)) {
        bestCollapse = candidate
      }
    }
    if (!bestCollapse) break

    const targetTrace = outputTraces[bestCollapse.traceIndex]!
    outputTraces[bestCollapse.traceIndex] = {
      ...targetTrace,
      tracePath: bestCollapse.tracePath,
    }
    outputNetLabelPlacements = bestCollapse.netLabelPlacements
    collapsedCycleCount++
  }

  return {
    traces: outputTraces,
    netLabelPlacements: outputNetLabelPlacements,
    collapsedCycleCount,
  }
}
