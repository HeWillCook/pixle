import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { boardCellSize } from '../../game/board-size'
import { untransformedRect, useSceneRegistration } from '../../scene/registration'
import { useStudioWorld } from '../studio/StudioWorld'

// The panels around the board that slide out from behind it as the camera lands (and back in as it leaves).
const PANEL_SELECTOR = '.play-layout__top > *, .play-layout__left > *, .play-layout__haiku > *, .play-layout__right > *, .play-layout__bottom > *'

// Vertical chrome around the board (excluding PixelCanvas's own 20px inset), as a gap under the tray: the tray tucks under the easel foot, so the free height is the window minus the room's top,
// the tray's true height, less 13px. Calibrated so the settled boards keep the sizes they have always had (448 at 1280x720, 480 at 1366x768,
// 576 at 1440x900), now that the tray height is measured truthfully while the camera moves.
const EASEL_AND_TRAY_GAP_PX = -13
const EASEL_HORIZONTAL_CHROME_PX = 40

/**
 * Sizes a room's board and registers it with the studio camera, which lands on it. `layoutKey` changes
 * whenever something above or below the board may have changed height.
 */
export function useRoomBoard({ layoutKey, cols, rows }: { layoutKey: string; cols: number; rows: number }) {
  const world = useStudioWorld()
  const minBoardRef = useRef(0)
  minBoardRef.current = world.minBoardPx ?? 0
  // The room's own slide (see `roomShift`) is not part of the space above the board.
  const shiftXRef = useRef(0)
  const shiftYRef = useRef(0)
  shiftXRef.current = world.roomShift.x
  shiftYRef.current = world.roomShift.y
  const pageRef = useRef<HTMLDivElement | null>(null)
  const headerRef = useRef<HTMLDivElement | null>(null)
  const centerColRef = useRef<HTMLDivElement | null>(null)
  const canvasSlotRef = useRef<HTMLDivElement | null>(null)
  const trayRef = useRef<HTMLDivElement | null>(null)
  const [availBox, setAvailBox] = useState<{ width: number; height: number }>({
    width: 600,
    height: 600,
  })

  useLayoutEffect(() => {
    const measure = () => {
      const col = centerColRef.current
      if (!col) return
      const colWidth = col.clientWidth || Math.max(280, window.innerWidth - 32)
      const availWidth = Math.max(200, colWidth - EASEL_HORIZONTAL_CHROME_PX)
      const slot = canvasSlotRef.current
      // The app shell locks document scrolling; main is the sole scroll container.
      // Measured with the registration's transform lifted: mid-move the room is scaled onto the easel, and a
      // scaled rect would shrink the board (and re-scale the whole assembly) in the middle of the camera move.
      const topOffset = slot
        ? untransformedRect(slot).y + (slot.closest('main')?.scrollTop ?? 0) - shiftYRef.current
        : 120
      // The tray is a panel with a transform of its own while the camera moves, which lifting the root's does not undo: its layout
      // height (`offsetHeight`) ignores every transform.
      const paletteH = trayRef.current?.offsetHeight ?? 104
      const wide = window.innerWidth >= 768
      // The board is normally capped at 596px; a big screen asks for more (see `minBoardPx`) so the scene behind the room
      // reaches every edge, as far as the space around the board allows.
      const wanted = Math.max(596, Math.ceil(minBoardRef.current / 32) * 32 + 20)
      const availHeight = wide
        ? Math.min(wanted, Math.max(200, window.innerHeight - topOffset - paletteH - EASEL_AND_TRAY_GAP_PX))
        : Math.max(288, availWidth)
      setAvailBox((prev) =>
        prev.width === availWidth && prev.height === availHeight
          ? prev
          : { width: availWidth, height: availHeight },
      )
    }

    measure()
    const ro = new ResizeObserver(measure)
    if (pageRef.current) ro.observe(pageRef.current)
    if (centerColRef.current) ro.observe(centerColRef.current)
    if (headerRef.current) ro.observe(headerRef.current)
    if (trayRef.current) ro.observe(trayRef.current)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [layoutKey, world.minBoardPx])

  // The room's board is the object the studio camera lands on. Report where it settles (layout rect, transforms
  // ignored) and keep it current as the layout changes.
  const { setBoardRect } = world
  const registerRef = useRef<HTMLDivElement>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  useSceneRegistration({ host: world.hostRef, root: registerRef, anchor: boardRef, focus: world.focus, active: world.phase !== 'active', panelSelector: PANEL_SELECTOR })
  const reportBoard = useCallback(() => {
    const board = boardRef.current
    if (!board) return
    // Reported without the room's own slide: the studio decides the slide from this rect.
    const rect = untransformedRect(board)
    setBoardRect({ ...rect, x: rect.x - shiftXRef.current, y: rect.y - shiftYRef.current })
  }, [setBoardRect])
  // Every commit, not only on resizes: the connecting layout turning into the lobby face moves the board without
  // resizing it, and a stale rect leaves the studio camera (and the exit that starts from it) a few pixels off.
  useLayoutEffect(() => { reportBoard() })
  useLayoutEffect(() => {
    const board = boardRef.current
    const layout = registerRef.current
    if (!board) return
    const observer = new ResizeObserver(reportBoard)
    observer.observe(board)
    if (layout) observer.observe(layout)
    window.addEventListener('resize', reportBoard)
    return () => { observer.disconnect(); window.removeEventListener('resize', reportBoard) }
  }, [reportBoard])
  useEffect(() => () => setBoardRect(null), [setBoardRect])

  const boardPx = boardCellSize({
    availWidth: Math.max(0, availBox.width - 20),
    availHeight: Math.max(0, availBox.height - 20),
    cols,
    rows,
  }) * cols

  const pageStyle: CSSProperties = {
    // Wider than the usual 1400px when a big screen needs a bigger board (`minBoardPx`); the side panels stay beside it.
    maxWidth: 1400 + Math.max(0, (world.minBoardPx ?? 0) - 600),
    ...(world.roomShift.x || world.roomShift.y ? { translate: `${world.roomShift.x}px ${world.roomShift.y}px` } : {}),
  }

  return { pageRef, headerRef, centerColRef, canvasSlotRef, trayRef, registerRef, boardRef, availBox, boardPx, pageStyle }
}
