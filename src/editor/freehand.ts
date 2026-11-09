import type { Point } from './annotations.js'

// Points closer than the spacing to the last kept one add nothing a viewer could see; the end point always stays.
export function thinnedPoints(points: readonly Point[], spacing: number): Point[] {
  const kept: Point[] = []
  for (const point of points) {
    const last = kept.at(-1)
    if (last !== undefined && Math.hypot(point.x - last.x, point.y - last.y) < spacing) continue
    kept.push(point)
  }
  const end = points.at(-1)
  if (end === undefined || kept.at(-1) === end) return kept
  if (kept.length > 1) kept.pop()
  kept.push(end)
  return kept
}
