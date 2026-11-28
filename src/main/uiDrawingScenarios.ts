import { setTimeout as sleep } from 'node:timers/promises'
import { TICKS_PER_SECOND } from '../shared/time.js'
import { PageError, selector } from './page.js'
import { P95, POLL_INTERVAL_MS, STEP_TIMEOUT_MS, fullQualityFrame, numbersIn, percentile, type Driver, type Point, type Scenario, type UiTestReport } from './uiDriver.js'

const WAVE_STEPS = 48
const LOOP_STEPS = 64
// The loop stops short of where it started by this share of a turn, within the snap range at full size.
const LOOP_GAP = 0.02

export async function untilEdited(driver: Driver, isEdited: boolean): Promise<void> {
  const deadline = Date.now() + STEP_TIMEOUT_MS
  while (driver.window.isDocumentEdited() !== isEdited) {
    if (Date.now() > deadline) throw new PageError(`Timed out waiting for the window to ${isEdited ? 'show' : 'lose'} its unsaved-changes mark`)
    await sleep(POLL_INTERVAL_MS)
  }
}

// The episode has a ground track under one animation clip, whose file holds one card on one track.
export async function openCardAnimation(driver: Driver): Promise<void> {
  await fullQualityFrame(driver, 0)
  await driver.doubleClickAt(await driver.timelinePoint(TICKS_PER_SECOND / 2, 1, 2))
  await driver.until(`${selector('group-path')} !== null`, 'the animation to open')
}

export function isPressed(testId: string): string {
  return `${selector(testId)}?.getAttribute('aria-pressed') === 'true'`
}

// The card's 320x180 artboard sits in the middle of the 640x360 episode at full size.
export async function artboardPointer(driver: Driver): Promise<(x: number, y: number) => Point> {
  const preview = await driver.rect('preview')
  return (x, y) => ({ x: preview.x + (preview.width * (x + 160)) / 640, y: preview.y + (preview.height * (y + 90)) / 360 })
}

// From when a pointer move happened, not when the page got it, to the display frame after the overlay's line takes it in.
async function watchFreehandDelays(driver: Driver): Promise<{ read(): Promise<number[]> }> {
  await driver.page.evaluate(`(() => {
    window.freehandDelays = []
    let startedAt
    addEventListener('pointermove', (event) => { startedAt ??= event.timeStamp }, true)
    new MutationObserver(() => {
      if (startedAt === undefined) return
      const from = startedAt
      startedAt = undefined
      requestAnimationFrame(() => window.freehandDelays.push(performance.now() - from))
    }).observe(${selector('freehand-preview')}, { attributes: true, attributeFilter: ['d'] })
  })()`)
  return { read: async () => numbersIn(await driver.page.evaluate('window.freehandDelays')) }
}

function wave(pointAt: (x: number, y: number) => Point): Point[] {
  const points: Point[] = []
  for (let step = 0; step <= WAVE_STEPS; step++) {
    const progress = step / WAVE_STEPS
    points.push(pointAt(40 + 240 * progress, 90 + 40 * Math.sin(progress * 2 * Math.PI)))
  }
  return points
}

function loop(pointAt: (x: number, y: number) => Point): Point[] {
  const points: Point[] = []
  for (let step = 0; step <= LOOP_STEPS; step++) {
    const angle = (step / LOOP_STEPS) * (1 - LOOP_GAP) * 2 * Math.PI
    points.push(pointAt(160 + 50 * Math.cos(angle), 90 + 50 * Math.sin(angle)))
  }
  return points
}

// A wavy pencil line across the card's artboard, undone and redone, then a loop drawn without smoothing that closes on its start.
async function testPencilTool(driver: Driver): Promise<UiTestReport> {
  await openCardAnimation(driver)
  const pointAt = await artboardPointer(driver)
  await driver.press('N')
  await driver.until(isPressed('tool-pencil'), 'the pencil to be chosen')
  await driver.until(`${selector('freehand-preview')} !== null`, 'the pencil line to be ready')
  const delays = await watchFreehandDelays(driver)
  await driver.stroke(wave(pointAt))
  await driver.untilUndoLabel('Undo Add Pencil Line')
  const selectedShapes = await driver.page.evaluate(`${selector('canvas-overlay')}.dataset.selectedShapes`)
  await driver.until(`${selector('freehand-preview')}.getAttribute('d') === ''`, 'the engine to draw the line')
  const previewDelays = await delays.read()
  driver.menu('undo')
  await driver.untilUndoLabel('Undo')
  driver.menu('redo')
  await driver.untilUndoLabel('Undo Add Pencil Line')

  await driver.typeInto('smoothing', '0')
  await driver.until(`${selector('smoothing')}.value === '0'`, 'no smoothing')
  await driver.stroke(loop(pointAt))
  await driver.until(`${selector('freehand-preview')}.getAttribute('d') === ''`, 'the engine to draw the loop')
  driver.menu('save')
  await untilEdited(driver, false)
  return { selectedShapes, previewSamples: previewDelays.length, previewToFrameP95: percentile(previewDelays, P95) }
}

export const DRAWING_SCENARIOS: Readonly<Record<string, Scenario>> = {
  'pencil-tool': testPencilTool,
}
