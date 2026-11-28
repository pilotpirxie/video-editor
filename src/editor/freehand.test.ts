import { describe, expect, it } from 'vitest'
import type { ShapeNode } from '../shared/project.js'
import type { Point } from './annotations.js'
import { averagedPoints, closedLine, fittedNodes, smoothedLine, thinnedPoints } from './freehand.js'

const SAMPLES_PER_CURVE = 200

function curvePoints(nodes: readonly ShapeNode[], isClosed: boolean): Point[] {
  const sampled: Point[] = []
  const count = isClosed ? nodes.length : nodes.length - 1
  for (let index = 0; index < count; index++) {
    const from = nodes[index]
    const to = nodes[(index + 1) % nodes.length]
    if (from === undefined || to === undefined) continue
    const startControl = { x: from.x + (from.out?.x ?? 0), y: from.y + (from.out?.y ?? 0) }
    const endControl = { x: to.x + (to.in?.x ?? 0), y: to.y + (to.in?.y ?? 0) }
    for (let step = 0; step <= SAMPLES_PER_CURVE; step++) {
      const share = step / SAMPLES_PER_CURVE
      const rest = 1 - share
      const weights = [rest * rest * rest, 3 * rest * rest * share, 3 * rest * share * share, share * share * share]
      const controls = [from, startControl, endControl, to]
      let x = 0
      let y = 0
      for (const [weightIndex, weight] of weights.entries()) {
        x += weight * (controls[weightIndex]?.x ?? 0)
        y += weight * (controls[weightIndex]?.y ?? 0)
      }
      sampled.push({ x, y })
    }
  }
  return sampled
}

function farthestMiss(points: readonly Point[], nodes: readonly ShapeNode[], isClosed: boolean): number {
  const curve = curvePoints(nodes, isClosed)
  let farthest = 0
  for (const point of points) {
    let nearest = Infinity
    for (const sample of curve) nearest = Math.min(nearest, Math.hypot(sample.x - point.x, sample.y - point.y))
    farthest = Math.max(farthest, nearest)
  }
  return farthest
}

function wave(count: number): Point[] {
  const points: Point[] = []
  for (let index = 0; index <= count; index++) {
    const share = index / count
    points.push({ x: 300 * share, y: 60 * Math.sin(share * 3 * Math.PI) })
  }
  return points
}

function circle(count: number, radius: number): Point[] {
  const points: Point[] = []
  for (let index = 0; index < count; index++) {
    const angle = (index / count) * 2 * Math.PI
    points.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) })
  }
  return points
}

function isStraightThrough(node: ShapeNode | undefined): boolean {
  if (node?.in === undefined || node.out === undefined) return false
  const cross = node.in.x * node.out.y - node.in.y * node.out.x
  const along = node.in.x * node.out.x + node.in.y * node.out.y
  return Math.abs(cross) < 1e-6 * Math.hypot(node.in.x, node.in.y) * Math.hypot(node.out.x, node.out.y) && along < 0
}

describe('fittedNodes', () => {
  it('fits a straight line with one curve', () => {
    const line = Array.from({ length: 50 }, (_, index) => ({ x: index * 2, y: index }))
    const nodes = fittedNodes(line, { tolerance: 0.5, cornerReach: 4 }, false)
    expect(nodes).toHaveLength(2)
    expect(nodes[0]).toMatchObject({ x: 0, y: 0 })
    expect(nodes[1]).toMatchObject({ x: 98, y: 49 })
  })

  it('stays within the tolerance of every point with few nodes', () => {
    const points = wave(300)
    for (const tolerance of [0.5, 2, 8]) {
      const nodes = fittedNodes(points, { tolerance, cornerReach: 4 }, false)
      expect(farthestMiss(points, nodes, false)).toBeLessThanOrEqual(tolerance * 1.01)
      expect(nodes.length).toBeLessThanOrEqual(16)
    }
    expect(fittedNodes(points, { tolerance: 8, cornerReach: 4 }, false).length).toBeLessThan(fittedNodes(points, { tolerance: 0.5, cornerReach: 4 }, false).length)
  })

  it('keeps a corner where the line turns back', () => {
    const down = Array.from({ length: 40 }, (_, index) => ({ x: index, y: index }))
    const up = Array.from({ length: 40 }, (_, index) => ({ x: 40 + index, y: 39 - index }))
    const nodes = fittedNodes([...down, ...up], { tolerance: 1, cornerReach: 4 }, false)
    const corner = nodes.find((node) => node.x === 39 && node.y === 39)
    expect(corner).toBeDefined()
    expect(isStraightThrough(corner)).toBe(false)
  })

  it('closes a loop with a smooth join and no doubled node', () => {
    const points = circle(120, 50)
    const nodes = fittedNodes(points, { tolerance: 0.5, cornerReach: 4 }, true)
    expect(nodes[0]).toMatchObject({ x: 50, y: 0 })
    expect(nodes.at(-1)?.x === 50 && nodes.at(-1)?.y === 0).toBe(false)
    expect(isStraightThrough(nodes[0])).toBe(true)
    expect(farthestMiss(points, nodes, true)).toBeLessThanOrEqual(0.51)
  })
})

describe('averagedPoints', () => {
  it('evens out a zigzag and keeps the ends', () => {
    const zigzag = Array.from({ length: 21 }, (_, index) => ({ x: index, y: index % 2 === 0 ? 0 : 2 }))
    const averaged = averagedPoints(zigzag, 2)
    expect(averaged[0]).toEqual({ x: 0, y: 0 })
    expect(averaged.at(-1)).toEqual({ x: 20, y: 0 })
    for (const point of averaged.slice(2, -2)) expect(Math.abs(point.y - 1)).toBeLessThan(0.5)
    expect(averagedPoints(zigzag, 0)).toEqual(zigzag)
  })
})

describe('thinnedPoints', () => {
  it('drops points closer than the spacing and keeps the end', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 0.4, y: 0 },
      { x: 1, y: 0 },
      { x: 1.2, y: 0 },
      { x: 2.5, y: 0 },
      { x: 2.7, y: 0 },
    ]
    expect(thinnedPoints(points, 1)).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2.7, y: 0 },
    ])
  })

  it('keeps a lone point and two points closer than the spacing', () => {
    expect(thinnedPoints([{ x: 3, y: 4 }], 1)).toEqual([{ x: 3, y: 4 }])
    expect(thinnedPoints([{ x: 0, y: 0 }, { x: 0.5, y: 0 }], 1)).toEqual([{ x: 0, y: 0 }, { x: 0.5, y: 0 }])
  })
})

describe('closedLine', () => {
  const loop = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 20 },
    { x: 0, y: 20 },
    { x: 1, y: 3 },
    { x: 0, y: 1 },
  ]

  it('closes a line that comes back to its start and drops the overlap', () => {
    expect(closedLine(loop, 4)).toEqual({ points: loop.slice(0, 4), isClosed: true })
  })

  it('leaves a line open when its end stays away or it is too short', () => {
    expect(closedLine(loop.slice(0, 4), 4).isClosed).toBe(false)
    expect(closedLine([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 0, y: 1 }], 4).isClosed).toBe(false)
  })
})

describe('smoothedLine', () => {
  it('gives fewer nodes with more smoothing and keeps the ends', () => {
    const points = wave(600)
    const exact = smoothedLine(points, 0, 0.5, false)
    const smooth = smoothedLine(points, 100, 0.5, false)
    expect(smooth.length).toBeLessThan(exact.length)
    expect(smooth[0]).toMatchObject({ x: 0, y: 0 })
    expect(smooth.at(-1)?.x).toBeCloseTo(300, 6)
  })
})
