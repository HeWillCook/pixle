import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuthStatus } from 'deepspace'
import { parseBattleServerMsg, type BattleServerMsg, type BattleView } from '../game/battle/protocol'
import { BATTLE } from '../game/battle/logic'
import type { ConnectError } from '../game/client-state'
import { decodeCells, encodeCells } from '../game/grid'
import { connectRoomSocket, type RoomSocket } from './roomSocket'

/** At most one canvas message per window while dragging; the last state always goes out. */
const SEND_EVERY_MS = 150
const REJECT_DISPLAY_MS = 4000
const blank = (): Uint8Array => new Uint8Array(BATTLE.width * BATTLE.height)

type Reject = Extract<BattleServerMsg, { t: 'reject' }>['reason']

interface State {
  view: BattleView | null
  cells: Uint8Array
  connected: boolean
  connectError: ConnectError | null
  closedByHost: boolean
  /** The room's clock minus this browser's. */
  clockOffset: number
  reject: Reject | null
}

const initial = (): State => ({ view: null, cells: blank(), connected: false, connectError: null, closedByHost: false, clockOffset: 0, reject: null })

export function useBattleRoom(joinCode: string) {
  const { isSignedIn, userId, sessionId } = useAuthStatus()
  const [state, setState] = useState<State>(initial)
  const [sessionExpired, setSessionExpired] = useState(false)
  const socketRef = useRef<RoomSocket | null>(null)
  // The canvas this tab is painting. `dirty` means the server has not been sent the latest strokes.
  const canvasRef = useRef({ round: -1, cells: blank(), dirty: false, sentAt: 0 })
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flush = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = null
    const canvas = canvasRef.current
    if (!canvas.dirty) return
    if (socketRef.current?.send({ t: 'canvas', round: canvas.round, cells: encodeCells(canvas.cells) })) {
      canvas.dirty = false
      canvas.sentAt = Date.now()
    }
  }, [])

  useEffect(() => {
    setState(initial())
    setSessionExpired(false)
    canvasRef.current = { round: -1, cells: blank(), dirty: false, sentAt: 0 }
    const socket = connectRoomSocket({
      joinCode,
      isSignedIn,
      spectator: false,
      onOpen: () => setState(prev => ({ ...prev, connected: true, connectError: null })),
      onMessage: (raw) => {
        const message = parseBattleServerMsg(raw)
        if (!message) return
        if (message.t === 'closed') {
          setState(prev => ({ ...prev, connectError: 'closed', closedByHost: true }))
          return 'closed'
        }
        if (message.t === 'reject') {
          setState(prev => ({ ...prev, reject: message.reason }))
          return
        }
        if (message.t === 'canvas') {
          const canvas = canvasRef.current
          // Strokes painted while the line was down are newer than the server's copy: keep and resend them.
          if (canvas.dirty && canvas.round === message.round) {
            flush()
            return
          }
          const cells = decodeCells(message.cells, BATTLE.width * BATTLE.height)
          canvasRef.current = { round: message.round, cells, dirty: false, sentAt: 0 }
          setState(prev => ({ ...prev, cells }))
          return
        }
        const { view } = message
        setState(prev => ({ ...prev, view, clockOffset: view.now - Date.now() }))
        return 'ready'
      },
      onClosedByHost: () => setState(prev => ({ ...prev, connectError: 'closed', closedByHost: true })),
      onDisconnect: () => setState(prev => ({ ...prev, connected: false })),
      onError: (error) => setState(prev => ({ ...prev, connectError: error })),
      onSessionExpired: () => setSessionExpired(true),
    })
    socketRef.current = socket
    return () => {
      flush()
      socket.dispose()
      socketRef.current = null
    }
  }, [joinCode, isSignedIn, userId, sessionId, flush])

  useEffect(() => {
    if (!state.reject) return
    const timer = setTimeout(() => setState(prev => ({ ...prev, reject: null })), REJECT_DISPLAY_MS)
    return () => clearTimeout(timer)
  }, [state.reject])

  const paint = useCallback((cells: Uint8Array) => {
    const canvas = canvasRef.current
    canvas.cells = cells
    canvas.dirty = true
    setState(prev => ({ ...prev, cells }))
    if (timerRef.current) return
    const wait = canvas.sentAt + SEND_EVERY_MS - Date.now()
    if (wait <= 0) flush()
    else timerRef.current = setTimeout(flush, wait)
  }, [flush])

  const send = useCallback((message: object) => { socketRef.current?.send(message) }, [])
  const view = state.view
  const round = view?.round ?? 0

  return {
    ...state,
    sessionExpired,
    /** Strokes since the last commit are read from here, not from a render. */
    readCells: useCallback(() => canvasRef.current.cells, []),
    paint,
    start: useCallback((buildSec: number) => send({ t: 'start', buildSec }), [send]),
    setDone: useCallback((done: boolean) => {
      flush()
      send({ t: 'done', round, done })
    }, [flush, send, round]),
    vote: useCallback((index: number, rating: number) => send({ t: 'vote', round, index, rating }), [send, round]),
    skip: useCallback(() => {
      if (view?.phase === 'building' || view?.phase === 'voting') send({ t: 'skip', round, phase: view.phase, index: view.ballot?.index ?? 0 })
    }, [send, round, view]),
  }
}
