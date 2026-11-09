import { describe, expect, it } from 'vitest'
import { thinnedPoints } from './freehand.js'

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
