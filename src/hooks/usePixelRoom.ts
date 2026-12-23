import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuthStatus } from 'deepspace'
import {
  applyConnectError,
  applyOptimisticPlace,
  applyServerMsg,
  clearLastReject,
  initialClientState,
  type ClientState,
} from '../game/client-state'
import { MAX_COLOR } from '../game/config'
import { MAX_PLACE_BATCH, parseServerMsg, type Placement, type ClientMsg } from '../game/protocol'
import { consumePaintToken, paintRate, type TokenBucket } from '../game/rules'
import { connectRoomSocket, type RoomSocket } from './roomSocket'

export interface UsePixelRoomResult {
  state: ClientState
  sessionExpired: boolean
  place: (x: number, y: number, c: number) => void
  ask: () => void
  next: () => void
  chooseTeam: (t: 'red' | 'blue') => void
}

export interface UsePixelRoomOptions {
  spectator?: boolean
}

const REJECT_DISPLAY_MS = 4000

export function usePixelRoom(joinCode: string, options?: UsePixelRoomOptions): UsePixelRoomResult {
  const spectator = Boolean(options?.spectator)
  const { isSignedIn, userId, sessionId } = useAuthStatus()
  const connectionKey = JSON.stringify([joinCode, isSignedIn, userId, sessionId, spectator])
  const [stateKey, setStateKey] = useState(connectionKey)
  const [state, setState] = useState<ClientState>(() => initialClientState())
  const [sessionExpired, setSessionExpired] = useState(false)
  const socketRef = useRef<RoomSocket | null>(null)
  const stateRef = useRef<ClientState>(state)
  const queuedRef = useRef<Placement[]>([])
  const frameRef = useRef<number | null>(null)
  const seqRef = useRef<number>(0)
  /** Mirror of this painter's server-side token bucket, so a drag never draws cells the server will drop. */
  const paintBucketRef = useRef<TokenBucket | undefined>(undefined)

  useEffect(() => {
    stateRef.current = state
  }, [state])

  // M6: Auto-clear reject banner after ~4s or once retryAt passes
  useEffect(() => {
    const reject = state.lastReject
    if (!reject) return
    const now = Date.now()
    const delay =
      reject.retryAt !== undefined && reject.retryAt > now
        ? Math.min(REJECT_DISPLAY_MS, Math.max(250, reject.retryAt - now + 100))
        : REJECT_DISPLAY_MS
    const timer = setTimeout(() => {
      setState((prev) =>
        prev.lastReject === reject ? clearLastReject(prev) : prev,
      )
    }, delay)
    return () => clearTimeout(timer)
  }, [state.lastReject])

  useEffect(() => {
    setStateKey(connectionKey)
    stateRef.current = initialClientState()
    setState(stateRef.current)
    queuedRef.current = []
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    frameRef.current = null
    setSessionExpired(false)
    paintBucketRef.current = undefined
    if (!joinCode || typeof window === 'undefined') return

    const socket = connectRoomSocket({
      joinCode,
      isSignedIn,
      spectator,
      onOpen: () => setState((prev) => ({ ...prev, connected: true, connectError: null })),
      onMessage: (raw) => {
        const msg = parseServerMsg(raw)
        if (!msg) return
        if (msg.t === 'closed' || msg.t === 'snapshot' || (msg.t === 'round' && msg.round.id !== stateRef.current.round?.id)) {
          queuedRef.current = []
          if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
          frameRef.current = null
        }
        if (msg.t === 'reject' && msg.reason === 'rate_limited' && msg.retryAt !== undefined) {
          // The server's bucket is the authority: re-sync our mirror from its next-token time.
          paintBucketRef.current = { tokens: 0, updatedAt: msg.retryAt }
        }
        setState((prev) => {
          const updated = applyServerMsg(prev, msg)
          stateRef.current = updated
          return updated
        })
        return msg.t === 'closed' ? 'closed' : msg.t === 'snapshot' ? 'ready' : undefined
      },
      onClosedByHost: () => setState(prev => applyServerMsg(prev, { t: 'closed' })),
      onDisconnect: () => setState((prev) => ({ ...prev, connected: false })),
      onError: (error) => setState((prev) => applyConnectError(prev, error)),
      onSessionExpired: () => setSessionExpired(true),
    })
    socketRef.current = socket

    return () => {
      socket.dispose()
      socketRef.current = null
      queuedRef.current = []
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
  }, [joinCode, isSignedIn, userId, sessionId, connectionKey])

  const sendMsg = useCallback((msg: ClientMsg): boolean => {
    if (spectator) return false
    return socketRef.current?.send(msg) ?? false
  }, [spectator])

  const place = useCallback(
    (x: number, y: number, c: number) => {
      if (spectator) return
      const current = stateRef.current
      if (!Number.isInteger(x) || !Number.isInteger(y)) return
      if (x < 0 || x >= current.width || y < 0 || y >= current.height) return
      if (!Number.isInteger(c) || c < 0 || c > MAX_COLOR) return

      // M3: Gate placement on active playing state and signed-in snapshot identity
      if (!current.connected || !current.you.userId || current.round?.state !== 'playing') return

      const idx = y * current.width + x
      if (current.cells[idx] === c || current.pending.has(idx)) return
      if (!socketRef.current?.isOpen()) return

      const now = Date.now()
      const token = consumePaintToken(paintBucketRef.current, now, paintRate(Math.max(1, current.players)))
      // Over the pace: drop the cell silently. The stroke continues on the next frame; no error banner mid-drag.
      if (!token.ok) return
      paintBucketRef.current = token.bucket

      const id = ++seqRef.current
      const updated = applyOptimisticPlace(current, x, y, c, { id })
      stateRef.current = updated
      setState(updated)
      queuedRef.current.push({ x, y, c, id })
      if (frameRef.current === null) {
        frameRef.current = requestAnimationFrame(() => {
          frameRef.current = null
          const queued = queuedRef.current
          queuedRef.current = []
          for (let i = 0; i < queued.length; i += MAX_PLACE_BATCH) {
            const cells = queued.slice(i, i + MAX_PLACE_BATCH)
            if (!sendMsg({ t: 'place', cells })) {
              setState(prev => {
                let updated = prev
                for (const cell of cells) {
                  updated = applyServerMsg(updated, {
                    t: 'reject',
                    reason: 'round_inactive',
                    x: cell.x,
                    y: cell.y,
                    ...(cell.id === undefined ? {} : { id: cell.id }),
                  })
                }
                stateRef.current = updated
                return updated
              })
            }
          }
        })
      }
    },
    [sendMsg],
  )

  const ask = useCallback(() => {
    sendMsg({ t: 'ask' })
  }, [sendMsg])

  const next = useCallback(() => {
    sendMsg({ t: 'next' })
  }, [sendMsg])

  const chooseTeam = useCallback(
    (team: 'red' | 'blue') => {
      sendMsg({ t: 'team', team })
    },
    [sendMsg],
  )

  return { state: stateKey === connectionKey ? state : initialClientState(), sessionExpired, place, ask, next, chooseTeam }
}
