import type { ShapeNode } from '../shared/project.js'
import type { Point } from './annotations.js'

// A fit this many tolerances away is worth sliding its samples along the curve before splitting it.
const REFIT_REACH = 4
const MAX_REFITS = 8
// A line turning further than this across the corner reach keeps a corner instead of a curve.
const CORNER_COSINE = Math.cos((60 * Math.PI) / 180)
const FLAT = 1e-9

type Cubic = {
  start: Point
  startControl: Point
  endControl: Point
  end: Point
}

export type FitLimits = {
  tolerance: number
  cornerReach: number
}

type FitError = {
  distance: number
  index: number
}

function plus(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y }
}

function minus(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y }
}

function times(a: Point, factor: number): Point {
  return { x: a.x * factor, y: a.y * factor }
}

function dot(a: Point, b: Point): number {
  return a.x * b.x + a.y * b.y
}

function distanceBetween(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function unit(a: Point): Point {
  const length = Math.hypot(a.x, a.y)
  return length < FLAT ? { x: 0, y: 0 } : times(a, 1 / length)
}

function at(points: readonly Point[], index: number): Point {
  const point = points[index]
  if (point === undefined) throw new RangeError(`There is no point ${index} of ${points.length}`)
  return point
}

function pointOn(cubic: Cubic, progress: number): Point {
  const rest = 1 - progress
  const start = rest * rest * rest
  const startControl = 3 * rest * rest * progress
  const endControl = 3 * rest * progress * progress
  const end = progress * progress * progress
  return {
    x: start * cubic.start.x + startControl * cubic.startControl.x + endControl * cubic.endControl.x + end * cubic.end.x,
    y: start * cubic.start.y + startControl * cubic.startControl.y + endControl * cubic.endControl.y + end * cubic.end.y,
  }
}

function slopeOn(cubic: Cubic, progress: number): Point {
  const rest = 1 - progress
  const first = times(minus(cubic.startControl, cubic.start), 3 * rest * rest)
  const second = times(minus(cubic.endControl, cubic.startControl), 6 * rest * progress)
  const third = times(minus(cubic.end, cubic.endControl), 3 * progress * progress)
  return plus(plus(first, second), third)
}

function bendOn(cubic: Cubic, progress: number): Point {
  const first = minus(plus(cubic.endControl, cubic.start), times(cubic.startControl, 2))
  const second = minus(plus(cubic.end, cubic.startControl), times(cubic.endControl, 2))
  return plus(times(first, 6 * (1 - progress)), times(second, 6 * progress))
}

// Each point's share of the way along the line.
function chordProgress(points: readonly Point[]): number[] {
  const distances = [0]
  let total = 0
  for (let index = 1; index < points.length; index++) {
    total += distanceBetween(at(points, index), at(points, index - 1))
    distances.push(total)
  }
  if (total < FLAT) return distances
  return distances.map((distance) => distance / total)
}

// The handle lengths along the fixed end directions that fit the points best, by least squares (Schneider, Graphics Gems, 1990).
function fittedCubic(points: readonly Point[], progress: readonly number[], startDirection: Point, endDirection: Point): Cubic {
  const start = at(points, 0)
  const end = at(points, points.length - 1)
  let startSquared = 0
  let across = 0
  let endSquared = 0
  let startPull = 0
  let endPull = 0
  for (const [index, point] of points.entries()) {
    const share = progress[index] ?? 0
    const rest = 1 - share
    const startWeight = 3 * rest * rest * share
    const endWeight = 3 * rest * share * share
    const startPart = times(startDirection, startWeight)
    const endPart = times(endDirection, endWeight)
    startSquared += dot(startPart, startPart)
    across += dot(startPart, endPart)
    endSquared += dot(endPart, endPart)
    const onChord = plus(times(start, rest * rest * rest + startWeight), times(end, endWeight + share * share * share))
    const missing = minus(point, onChord)
    startPull += dot(startPart, missing)
    endPull += dot(endPart, missing)
  }
  const determinant = startSquared * endSquared - across * across
  const chord = distanceBetween(start, end)
  let startLength = chord / 3
  let endLength = chord / 3
  if (Math.abs(determinant) > FLAT) {
    const solvedStart = (startPull * endSquared - endPull * across) / determinant
    const solvedEnd = (startSquared * endPull - across * startPull) / determinant
    // A handle pointing backwards or vanishing means the fit failed; even thirds are safe.
    if (solvedStart > chord * FLAT && solvedEnd > chord * FLAT) {
      startLength = solvedStart
      endLength = solvedEnd
    }
  }
  return { start, startControl: plus(start, times(startDirection, startLength)), endControl: plus(end, times(endDirection, endLength)), end }
}

function worstPoint(points: readonly Point[], progress: readonly number[], cubic: Cubic): FitError {
  let worst: FitError = { distance: 0, index: Math.floor(points.length / 2) }
  for (let index = 1; index < points.length - 1; index++) {
    const distance = distanceBetween(pointOn(cubic, progress[index] ?? 0), at(points, index))
    if (distance > worst.distance) worst = { distance, index }
  }
  return worst
}

// One Newton step per point towards where the curve passes closest to it.
function slidProgress(points: readonly Point[], progress: readonly number[], cubic: Cubic): number[] {
  return progress.map((share, index) => {
    const offset = minus(pointOn(cubic, share), at(points, index))
    const slope = slopeOn(cubic, share)
    const change = dot(slope, slope) + dot(offset, bendOn(cubic, share))
    if (Math.abs(change) < FLAT) return share
    return Math.min(1, Math.max(0, share - dot(offset, slope) / change))
  })
}

function fitRun(points: readonly Point[], startDirection: Point, endDirection: Point, tolerance: number): Cubic[] {
  if (points.length <= 2) {
    const start = at(points, 0)
    const end = at(points, points.length - 1)
    const third = distanceBetween(start, end) / 3
    return [{ start, startControl: plus(start, times(startDirection, third)), endControl: plus(end, times(endDirection, third)), end }]
  }
  let progress = chordProgress(points)
  let cubic = fittedCubic(points, progress, startDirection, endDirection)
  let worst = worstPoint(points, progress, cubic)
  if (worst.distance <= tolerance) return [cubic]
  for (let round = 0; round < MAX_REFITS && worst.distance <= tolerance * REFIT_REACH; round++) {
    progress = slidProgress(points, progress, cubic)
    cubic = fittedCubic(points, progress, startDirection, endDirection)
    worst = worstPoint(points, progress, cubic)
    if (worst.distance <= tolerance) return [cubic]
  }
  const split = worst.index
  let through = unit(minus(at(points, split - 1), at(points, split + 1)))
  if (through.x === 0 && through.y === 0) through = unit(minus(at(points, split - 1), at(points, split)))
  const before = fitRun(points.slice(0, split + 1), startDirection, through, tolerance)
  const after = fitRun(points.slice(split), times(through, -1), endDirection, tolerance)
  return [...before, ...after]
}

function pointBack(points: readonly Point[], index: number, reach: number): Point | undefined {
  const from = at(points, index)
  for (let back = index - 1; back >= 0; back--) {
    const point = at(points, back)
    if (distanceBetween(point, from) >= reach) return point
  }
  return undefined
}

function pointAhead(points: readonly Point[], index: number, reach: number): Point | undefined {
  const from = at(points, index)
  for (let ahead = index + 1; ahead < points.length; ahead++) {
    const point = at(points, ahead)
    if (distanceBetween(point, from) >= reach) return point
  }
  return undefined
}

function turnAt(point: Point, back: Point | undefined, ahead: Point | undefined): number {
  if (back === undefined || ahead === undefined) return 1
  return dot(unit(minus(point, back)), unit(minus(ahead, point)))
}

// The sharpest point of each stretch that turns past the corner limit.
function cornersOf(points: readonly Point[], reach: number): number[] {
  const turns = points.map((point, index) => turnAt(point, pointBack(points, index, reach), pointAhead(points, index, reach)))
  const corners: number[] = []
  let sharpest: number | undefined
  for (const [index, turn] of turns.entries()) {
    if (turn >= CORNER_COSINE) {
      if (sharpest !== undefined) corners.push(sharpest)
      sharpest = undefined
      continue
    }
    if (sharpest === undefined || turn < (turns[sharpest] ?? 1)) sharpest = index
  }
  if (sharpest !== undefined) corners.push(sharpest)
  return corners.filter((index) => index > 0 && index < points.length - 1)
}

function startDirectionOf(points: readonly Point[], reach: number): Point {
  const start = at(points, 0)
  return unit(minus(pointAhead(points, 0, reach) ?? at(points, points.length - 1), start))
}

function endDirectionOf(points: readonly Point[], reach: number): Point {
  const last = points.length - 1
  const end = at(points, last)
  return unit(minus(pointBack(points, last, reach) ?? at(points, 0), end))
}

// The direction through the join of a closed line, or none where the line has a corner there.
function joinDirection(points: readonly Point[], reach: number): Point | undefined {
  const start = at(points, 0)
  const back = pointBack(points, points.length - 1, reach)
  const ahead = pointAhead(points, 0, reach)
  if (back === undefined || ahead === undefined || turnAt(start, back, ahead) < CORNER_COSINE) return undefined
  return unit(minus(ahead, back))
}

function nodesOf(cubics: readonly Cubic[]): ShapeNode[] {
  const nodes: ShapeNode[] = []
  for (const cubic of cubics) {
    const previous = nodes.pop()
    const start: ShapeNode = previous ?? { x: cubic.start.x, y: cubic.start.y }
    nodes.push({ ...start, out: minus(cubic.startControl, cubic.start) })
    nodes.push({ x: cubic.end.x, y: cubic.end.y, in: minus(cubic.endControl, cubic.end) })
  }
  return nodes
}

// A closed line ends on its first node, whose incoming handle comes from the last curve.
function closedNodes(nodes: readonly ShapeNode[]): ShapeNode[] {
  const last = nodes.at(-1)
  const [first, ...middle] = nodes.slice(0, -1)
  if (first === undefined || last === undefined) return [...nodes]
  const joined: ShapeNode = { ...first }
  if (last.in !== undefined) joined.in = last.in
  return [joined, ...middle]
}

// Cubic curves within the tolerance of the drawn points, split where the line turns sharply within the corner reach; a closed line joins its end to its start.
export function fittedNodes(points: readonly Point[], limits: FitLimits, isClosed: boolean): ShapeNode[] {
  const first = points[0]
  if (first === undefined || points.length < 2) return points.map((point) => ({ x: point.x, y: point.y }))
  const line = isClosed ? [...points, first] : points
  const { tolerance, cornerReach: reach } = limits
  const ends = [0, ...cornersOf(line, reach), line.length - 1]
  const join = isClosed ? joinDirection(line, reach) : undefined
  const cubics: Cubic[] = []
  for (let run = 0; run < ends.length - 1; run++) {
    const from = ends[run] ?? 0
    const to = ends[run + 1] ?? line.length - 1
    const stretch = line.slice(from, to + 1)
    let startDirection = startDirectionOf(stretch, reach)
    let endDirection = endDirectionOf(stretch, reach)
    if (join !== undefined && from === 0) startDirection = join
    if (join !== undefined && to === line.length - 1) endDirection = times(join, -1)
    cubics.push(...fitRun(stretch, startDirection, endDirection, tolerance))
  }
  const nodes = nodesOf(cubics)
  return isClosed ? closedNodes(nodes) : nodes
}

// Points closer than the spacing to the last kept one add nothing a viewer could see; the end point always stays.
function keptIndexes(points: readonly Point[], spacing: number): number[] {
  const kept: number[] = []
  for (const [index, point] of points.entries()) {
    const last = kept.at(-1)
    if (last !== undefined && distanceBetween(point, at(points, last)) < spacing) continue
    kept.push(index)
  }
  const end = points.length - 1
  if (end < 0 || kept.at(-1) === end) return kept
  if (kept.length > 1) kept.pop()
  kept.push(end)
  return kept
}

export function thinnedPoints(points: readonly Point[], spacing: number): Point[] {
  return keptIndexes(points, spacing).map((index) => at(points, index))
}

// Each value moves to the middle of its neighbours within the radius; the ends stay where they are.
function averagedValues(values: readonly number[], radius: number): number[] {
  if (radius <= 0) return [...values]
  return values.map((_value, index) => {
    const reach = Math.min(radius, index, values.length - 1 - index)
    let sum = 0
    for (let offset = -reach; offset <= reach; offset++) sum += values[index + offset] ?? 0
    return sum / (2 * reach + 1)
  })
}

export function averagedPoints(points: readonly Point[], radius: number): Point[] {
  const xs = averagedValues(points.map((point) => point.x), radius)
  const ys = averagedValues(points.map((point) => point.y), radius)
  return xs.map((x, index) => ({ x, y: ys[index] ?? 0 }))
}

const SMOOTHING_MAX = 100
// At no smoothing the curves stay this many screen pixels from the drawn line, and at full smoothing that plus the range.
const LEAST_TOLERANCE_PIXELS = 0.5
const TOLERANCE_RANGE_PIXELS = 12
// Each this much smoothing evens out one more neighbouring sample on either side.
const SMOOTHING_PER_NEIGHBOUR = 25
const CORNER_REACH_PIXELS = 8

export const DEFAULT_SMOOTHING = 50

function lengthOf(points: readonly Point[]): number {
  let length = 0
  for (let index = 1; index < points.length; index++) length += distanceBetween(at(points, index), at(points, index - 1))
  return length
}

// A line whose end comes back within the reach of its start closes there, without the stretch that overlaps the start.
export function closedLine(points: readonly Point[], reach: number): { points: Point[]; isClosed: boolean } {
  const first = points[0]
  const last = points.at(-1)
  const isLongEnough = lengthOf(points) > 2 * reach
  if (first === undefined || last === undefined || !isLongEnough || distanceBetween(first, last) > reach) return { points: [...points], isClosed: false }
  let end = points.length - 1
  while (end > 1 && distanceBetween(at(points, end), first) <= reach) end--
  return { points: points.slice(0, end + 1), isClosed: true }
}

function smoothingShare(smoothing: number): number {
  return Math.min(SMOOTHING_MAX, Math.max(0, smoothing)) / SMOOTHING_MAX
}

function neighboursFor(smoothing: number): number {
  return Math.round((smoothingShare(smoothing) * SMOOTHING_MAX) / SMOOTHING_PER_NEIGHBOUR)
}

function fitLimitsFor(smoothing: number, unitsPerPixel: number): FitLimits {
  const share = smoothingShare(smoothing)
  const tolerance = (LEAST_TOLERANCE_PIXELS + TOLERANCE_RANGE_PIXELS * share * share) * unitsPerPixel
  return { tolerance, cornerReach: CORNER_REACH_PIXELS * unitsPerPixel }
}

// Smoothing from 0 to 100 widens how far the curves may stray and how many samples are evened out; the units are the drawing's per screen pixel.
export function smoothedLine(points: readonly Point[], smoothing: number, unitsPerPixel: number, isClosed: boolean): ShapeNode[] {
  const evened = averagedPoints(thinnedPoints(points, unitsPerPixel), neighboursFor(smoothing))
  return fittedNodes(evened, fitLimitsFor(smoothing, unitsPerPixel), isClosed)
}

// The thinnest a brush gets, as a share of its width, so a light touch still leaves a line.
const MIN_BRUSH_SHARE = 0.1
// A mouse moving this many screen pixels per millisecond or faster draws the thinnest line.
const FASTEST_PIXELS_PER_MS = 3
// Each speed reading moves the stand-in pressure only this share of the way, so a jerk doesn't pinch the line.
const SPEED_EASING = 0.3
// The ends narrow to a point over this many widths, but over at most the share of the line's length.
const TAPER_WIDTHS = 2
const MAX_TAPER_SHARE = 0.15

export const DEFAULT_BRUSH_WIDTH = 8
export const DEFAULT_BRUSH_PRESSURE = 100

export type BrushSample = {
  point: Point
  pressure: number
  time: number
}

export type BrushSettings = {
  width: number
  pressurePercent: number
  smoothing: number
}

// With a mouse the speed stands in for pressure: the faster, the lighter.
function pressuresFromSpeed(samples: readonly BrushSample[], unitsPerPixel: number): number[] {
  const pressures: number[] = []
  let eased = 1
  for (const [index, sample] of samples.entries()) {
    const previous = samples[index - 1]
    if (previous !== undefined && sample.time > previous.time) {
      const pixels = distanceBetween(sample.point, previous.point) / unitsPerPixel
      const speedShare = Math.min(1, pixels / (sample.time - previous.time) / FASTEST_PIXELS_PER_MS)
      eased += (1 - speedShare - eased) * SPEED_EASING
    }
    pressures.push(eased)
  }
  return pressures
}

function widthAt(pressure: number, settings: BrushSettings): number {
  const amount = settings.pressurePercent / SMOOTHING_MAX
  const share = 1 - amount * (1 - Math.min(1, Math.max(0, pressure)))
  return settings.width * Math.max(MIN_BRUSH_SHARE, share)
}

function distancesAlong(points: readonly Point[]): number[] {
  const distances = [0]
  for (let index = 1; index < points.length; index++) distances.push((distances.at(-1) ?? 0) + distanceBetween(at(points, index), at(points, index - 1)))
  return distances
}

function taperedWidths(points: readonly Point[], widths: readonly number[], width: number): number[] {
  const distances = distancesAlong(points)
  const length = distances.at(-1) ?? 0
  const taper = Math.min(TAPER_WIDTHS * width, MAX_TAPER_SHARE * length)
  if (taper <= 0) return [...widths]
  return widths.map((each, index) => {
    const along = distances[index] ?? 0
    return each * Math.min(1, along / taper, (length - along) / taper)
  })
}

function sideways(points: readonly Point[], index: number): Point {
  const before = points[index - 1] ?? at(points, index)
  const after = points[index + 1] ?? at(points, index)
  const along = unit(minus(after, before))
  return { x: -along.y, y: along.x }
}

// Both edges of the line, out along one side and back along the other; the tapered ends meet in single points.
function outlineOf(points: readonly Point[], widths: readonly number[], width: number): Point[] {
  const tapered = taperedWidths(points, widths, width)
  const left: Point[] = []
  const right: Point[] = []
  for (const [index, point] of points.entries()) {
    const across = times(sideways(points, index), (tapered[index] ?? 0) / 2)
    left.push(plus(point, across))
    if (index > 0 && index < points.length - 1) right.push(minus(point, across))
  }
  return [...left, ...right.reverse()]
}

// A pen's own pressure, or the speed of anything else, sets each sample's width; the evened samples then give the outline.
export function brushOutline(samples: readonly BrushSample[], settings: BrushSettings, unitsPerPixel: number, isPen: boolean): Point[] {
  const allPoints = samples.map((sample) => sample.point)
  const kept = keptIndexes(allPoints, unitsPerPixel)
  const allPressures = isPen ? samples.map((sample) => sample.pressure) : pressuresFromSpeed(samples, unitsPerPixel)
  const radius = neighboursFor(settings.smoothing)
  const points = averagedPoints(kept.map((index) => at(allPoints, index)), radius)
  const pressures = averagedValues(kept.map((index) => allPressures[index] ?? 1), radius)
  return outlineOf(points, pressures.map((pressure) => widthAt(pressure, settings)), settings.width)
}

export function brushNodes(samples: readonly BrushSample[], settings: BrushSettings, unitsPerPixel: number, isPen: boolean): ShapeNode[] {
  const outline = brushOutline(samples, settings, unitsPerPixel, isPen)
  if (outline.length < 3) return []
  return fittedNodes(outline, fitLimitsFor(settings.smoothing, unitsPerPixel), true)
}
