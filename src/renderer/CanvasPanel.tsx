import { useEffect, useRef, useState, type ReactElement } from 'react'
import { projectDuration } from '../shared/project.js'
import { frameDuration, frameNumber, timecode } from '../shared/time.js'
import { CameraTool } from './CameraTool.js'
import { CanvasOverlay } from './CanvasOverlay.js'
import { useWellColors } from './ColorFields.js'
import { useEditorState, usePosition, useSession, useShortcutHint } from './context.js'
import type { EditorState } from './store.js'
import { IconButton } from './icons.js'
import { Picker } from './Picker.js'
import { keepPreviewSized, type PreviewZoom } from './previewLayout.js'
import { LIBRARY_DROP_EVENT, isLibraryDrag } from './timelineController.js'

const PERCENT = 100
const MIN_ZOOM_PERCENT = 10
const MAX_ZOOM_PERCENT = 400
const PINCH_ZOOM_RATE = 0.01
const ZOOM_CHOICES = [
  { value: 'fit', label: 'Fit' },
  { value: '50', label: '50%' },
  { value: '100', label: '100%' },
  { value: '200', label: '200%' },
]

type PinchAnchor = {
  clientX: number
  clientY: number
  shareX: number
  shareY: number
}

function zoomKey(zoom: PreviewZoom): string {
  return zoom === 'fit' ? 'fit' : String(Math.round(zoom))
}

function zoomChoices(zoom: PreviewZoom): { value: string; label: string }[] {
  const key = zoomKey(zoom)
  if (ZOOM_CHOICES.some((choice) => choice.value === key)) return ZOOM_CHOICES
  return [...ZOOM_CHOICES, { value: key, label: `${key}%` }]
}

const OPENING_HINT_DELAY_MS = 200

function canvasHintOf(state: EditorState): string | undefined {
  if (state.openingName !== undefined) return `Opening "${state.openingName}"…`
  if (projectDuration(state.wholeProject) > 0) return undefined
  if (state.wholeProject.media.length === 0) return 'Drop files here'
  return undefined
}

function ToolStrip(): ReactElement {
  const { store } = useSession()
  const tool = useEditorState((state) => state.tool)
  const moveKeys = useShortcutHint('tool-move')
  const nodeKeys = useShortcutHint('tool-node')
  const penKeys = useShortcutHint('tool-pen')
  const pencilKeys = useShortcutHint('tool-pencil')
  const brushKeys = useShortcutHint('tool-brush')
  const fillKeys = useShortcutHint('tool-fill')
  const shapeKeys = useShortcutHint('tool-shape')
  const pickerKeys = useShortcutHint('tool-picker')
  const colorPart = useEditorState((state) => state.colorPart)
  const wells = useWellColors()
  return (
    <div className="tool-strip" role="toolbar" aria-label="Drawing tools" aria-orientation="vertical" data-testid="tool-strip">
      <IconButton icon="pointer" label="Move" testId="tool-move" shortcut={moveKeys} isPressed={tool === 'move'} onClick={() => store.setTool('move')} />
      <IconButton icon="node" label="Node" testId="tool-node" shortcut={nodeKeys} isPressed={tool === 'node'} onClick={() => store.setTool('node')} />
      <hr />
      <IconButton icon="pen" label="Pen" testId="tool-pen" shortcut={penKeys} isPressed={tool === 'pen'} onClick={() => store.setTool('pen')} />
      <IconButton icon="pencil" label="Pencil" testId="tool-pencil" shortcut={pencilKeys} isPressed={tool === 'pencil'} onClick={() => store.setTool('pencil')} />
      <IconButton icon="brush" label="Brush" testId="tool-brush" shortcut={brushKeys} isPressed={tool === 'brush'} onClick={() => store.setTool('brush')} />
      <IconButton icon="bucket" label="Fill" testId="tool-fill" shortcut={fillKeys} isPressed={tool === 'fill'} onClick={() => store.setTool('fill')} />
      <hr />
      <IconButton icon="rectangle" label="Rectangle" testId="tool-rectangle" shortcut={shapeKeys} isPressed={tool === 'rectangle'} onClick={() => store.setTool('rectangle')} />
      <IconButton icon="ellipse" label="Ellipse" testId="tool-ellipse" shortcut={shapeKeys} isPressed={tool === 'ellipse'} onClick={() => store.setTool('ellipse')} />
      <hr />
      <IconButton icon="pipette" label="Colour picker" testId="tool-picker" shortcut={pickerKeys} isPressed={tool === 'picker'} onClick={() => store.setTool('picker')} />
      <div className="tool-wells" role="group" aria-label="Colour of" data-testid="tool-wells">
        <button
          type="button"
          className="fill"
          aria-label={`Fill ${wells.fill ?? 'none'}`}
          aria-pressed={colorPart === 'fill'}
          data-testid="tool-well-fill"
          style={{ background: wells.fill ?? 'transparent' }}
          onClick={() => store.setColorPart('fill')}
        />
        <button
          type="button"
          className="stroke"
          aria-label={`Stroke ${wells.stroke ?? 'none'}`}
          aria-pressed={colorPart === 'stroke'}
          data-testid="tool-well-stroke"
          style={{ boxShadow: `inset 0 0 0 4px ${wells.stroke ?? 'transparent'}, 0 0 0 1px var(--divider)` }}
          onClick={() => store.setColorPart('stroke')}
        />
      </div>
    </div>
  )
}

type CanvasPanelProps = {
  // Created outside React: its surface is transferred to the engine worker, which can happen only once.
  preview: HTMLCanvasElement
}

export function CanvasPanel({ preview }: CanvasPanelProps): ReactElement {
  const { engine, transport, store, actions } = useSession()
  const canvas = useEditorState((state) => state.wholeProject.canvas)
  const duration = useEditorState((state) => projectDuration(state.project))
  const frameRate = useEditorState((state) => state.project.canvas.frameRate)
  const isInAnimation = useEditorState((state) => state.openChain.length > 0)
  const label = isInAnimation ? frameNumber : timecode
  const shuttleRate = usePosition((position) => position.shuttleRate)
  const isPlaying = usePosition((position) => position.isPlaying)
  const time = usePosition((position) => position.time)
  const frameCount = usePosition((position) => position.sequence)
  const fullQualityMs = usePosition((position) => position.fullQualityMs)
  const isPreviewing = useEditorState((state) => state.isPreviewing)
  const hint = useEditorState(canvasHintOf)
  const isOpening = useEditorState((state) => state.openingName !== undefined)
  const [isOpeningSlowly, setIsOpeningSlowly] = useState(false)
  const stepBackKeys = useShortcutHint('step-back')
  const playKeys = useShortcutHint('play-pause')
  const stepForwardKeys = useShortcutHint('step-forward')
  const previewKeys = useShortcutHint('preview-mode')
  const areaRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const pinchRef = useRef<PinchAnchor | undefined>(undefined)
  const [zoom, setZoom] = useState<PreviewZoom>('fit')
  const [isCropping, setIsCropping] = useState(false)
  const [isZoomToolOn, setIsZoomToolOn] = useState(false)
  const [isOnionSkinOn, setIsOnionSkinOn] = useState(false)
  const isGroupOpen = useEditorState((state) => state.openGroups.length > 0)
  const isZooming = isZoomToolOn && !isGroupOpen
  const isDrawing = isInAnimation && !isPreviewing && !isZooming
  const isBusy = isPlaying || shuttleRate !== 0

  useEffect(() => {
    setIsOpeningSlowly(false)
    if (!isOpening) return
    const timer = window.setTimeout(() => setIsOpeningSlowly(true), OPENING_HINT_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [isOpening])

  useEffect(() => engine.send({ type: 'whole-canvas', isShown: isZooming }), [engine, isZooming])

  useEffect(() => {
    frameRef.current?.prepend(preview)
  }, [preview])

  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return
    return keepPreviewSized(preview, stage, canvas, zoom, engine)
  }, [preview, canvas, zoom, engine])

  useEffect(() => {
    const area = areaRef.current
    if (area === null) return

    function onWheel(event: WheelEvent): void {
      if (!event.ctrlKey) return
      event.preventDefault()
      const shown = preview.getBoundingClientRect()
      if (shown.width === 0 || shown.height === 0) return
      const percent = (shown.width * devicePixelRatio * PERCENT) / canvas.width
      const next = Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, percent * Math.exp(-event.deltaY * PINCH_ZOOM_RATE)))
      pinchRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
        shareX: (event.clientX - shown.left) / shown.width,
        shareY: (event.clientY - shown.top) / shown.height,
      }
      setZoom(next)
    }

    area.addEventListener('wheel', onWheel, { passive: false })
    return () => area.removeEventListener('wheel', onWheel)
  }, [preview, canvas.width])

  useEffect(() => {
    const anchor = pinchRef.current
    const area = areaRef.current
    pinchRef.current = undefined
    if (anchor === undefined || area === null) return
    const shown = preview.getBoundingClientRect()
    area.scrollLeft += shown.left + anchor.shareX * shown.width - anchor.clientX
    area.scrollTop += shown.top + anchor.shareY * shown.height - anchor.clientY
  }, [preview, zoom])

  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return

    function onMediaDrop(event: Event): void {
      if (isLibraryDrag(event) && event.detail.item.kind === 'media') actions.addMedia(event.detail.item.mediaIds)
    }

    stage.addEventListener(LIBRARY_DROP_EVENT, onMediaDrop)
    return () => stage.removeEventListener(LIBRARY_DROP_EVENT, onMediaDrop)
  }, [actions])

  return (
    <main className="canvas-panel" aria-label="Canvas">
      {isDrawing && <ToolStrip />}
      <div className={zoom === 'fit' ? 'canvas-area' : 'canvas-area scrollable'} ref={areaRef}>
        <div className="preview-fit" ref={stageRef}>
          <div className="preview-frame" ref={frameRef}>
            {!isPreviewing && (isZooming ? <CameraTool /> : <CanvasOverlay isCropping={isCropping} isOnionSkinOn={isOnionSkinOn} areaRef={areaRef} />)}
          </div>
        </div>
        {hint !== undefined && !isPreviewing && (!isOpening || isOpeningSlowly) && (
          <p className="canvas-hint" data-testid="canvas-hint">
            {hint}
          </p>
        )}
      </div>
      <footer className="canvas-footer">
        <IconButton icon="stepBack" label="Previous frame" testId="step-back" shortcut={stepBackKeys} onClick={() => actions.stepFrames(-1)} />
        <IconButton icon={isBusy ? 'pause' : 'play'} label={isBusy ? 'Pause' : 'Play'} testId="play" shortcut={playKeys} onClick={() => void transport.toggle()} />
        <IconButton icon="stepForward" label="Next frame" testId="step-forward" shortcut={stepForwardKeys} onClick={() => actions.stepFrames(1)} />
        <span className="timecodes">
          <output className="timecode" data-testid="timecode" aria-label="Timecode" data-frames={frameCount} data-full-quality={fullQualityMs !== undefined}>
            {label(time, frameRate)}
          </output>{' '}
          <span className="timecode total" data-testid="duration" aria-label="Project length">
            / {label(duration, frameRate)}
          </span>
        </span>
        {shuttleRate !== 0 && (
          <span className="badge" data-testid="shuttle-rate">
            {shuttleRate < 0 ? `−${-shuttleRate}×` : `${shuttleRate}×`}
          </span>
        )}
        {isPreviewing ? (
          <input
            type="range"
            className="seek-bar"
            aria-label="Playhead"
            data-testid="seek-bar"
            min={0}
            max={duration}
            step={frameDuration(canvas.frameRate)}
            value={time}
            onPointerDown={() => transport.pause()}
            onChange={(event) => transport.seek(Number(event.target.value))}
          />
        ) : (
          <>
            <span className="spacer" />
            {isInAnimation ? (
              <IconButton icon="onion" label="Onion skin" testId="onion-skin-button" isPressed={isOnionSkinOn} onClick={() => setIsOnionSkinOn(!isOnionSkinOn)} />
            ) : (
              <IconButton icon="zoom" label="Zoom and pan" testId="zoom-tool" isPressed={isZooming} isDisabled={isGroupOpen} onClick={() => setIsZoomToolOn(!isZooming)} />
            )}
            <IconButton icon="fit" label="Zoom to full" testId="zoom-to-full" isDisabled={isGroupOpen} onClick={actions.zoomToFull} />
            <IconButton icon="crop" label="Crop" testId="crop-mode" isPressed={isCropping} onClick={() => setIsCropping(!isCropping)} />
            <div className="canvas-zoom">
              <Picker label="Canvas zoom" testId="canvas-zoom" choices={zoomChoices(zoom)} value={zoomKey(zoom)} onChoose={(key) => setZoom(key === 'fit' ? 'fit' : Number(key))} />
            </div>
          </>
        )}
        <IconButton icon="preview" label={isPreviewing ? 'Leave preview mode' : 'Preview mode'} testId="preview-mode" shortcut={previewKeys} isPressed={isPreviewing} onClick={() => store.setPreviewing(!isPreviewing)} />
      </footer>
    </main>
  )
}
