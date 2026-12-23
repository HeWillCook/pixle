/**
 * The socket behind a party room, whatever the mode: token, reconnect with backoff, and reading why
 * the door stayed shut. The hooks on top only turn messages into state.
 */
import { getAuthToken } from 'deepspace'
import type { ConnectError } from '../game/client-state'
import { pixelPreflight } from './pixelPreflight'

export interface RoomSocketOptions {
  joinCode: string
  isSignedIn: boolean
  spectator: boolean
  onOpen: () => void
  /** Return `ready` once the message is the room's full state, `closed` when the room is gone. */
  onMessage: (raw: string) => 'ready' | 'closed' | void
  /** The server shut the room while we were connected. */
  onClosedByHost: () => void
  onDisconnect: () => void
  onError: (error: ConnectError) => void
  onSessionExpired: () => void
}

export interface RoomSocket {
  /** False when nothing was sent. */
  send: (message: object) => boolean
  isOpen: () => boolean
  dispose: () => void
}

export function connectRoomSocket(options: RoomSocketOptions): RoomSocket {
  const { joinCode, isSignedIn, spectator } = options
  let ws: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let alive = true
  let backoffMs = 500
  let terminalError = false
  let spectateWithoutToken = spectator
  let triedAuthForPrivate = false
  const probeAbort = new AbortController()

  const scheduleReconnect = () => {
    if (!alive || terminalError) return
    const delay = backoffMs
    backoffMs = Math.min(backoffMs * 2, 8000)
    reconnectTimer = setTimeout(() => {
      void connect()
    }, delay)
  }

  const probeHttpError = async (pathUrl: string, hadToken: boolean): Promise<boolean> => {
    try {
      const { error: err, expired } = await pixelPreflight(pathUrl, hadToken, probeAbort.signal)
      if (expired && alive) {
        spectateWithoutToken = true
        options.onSessionExpired()
        return false
      }
      if (err === 'unauthorized' && spectator && isSignedIn && !triedAuthForPrivate && alive) {
        triedAuthForPrivate = true
        spectateWithoutToken = false
        return false
      }
      if (err && alive) {
        terminalError = true
        options.onError(err)
        return true
      }
    } catch {
      // Network error — allow normal exponential backoff reconnect
    }
    return false
  }

  const connect = async () => {
    if (!alive || terminalError) return
    let token: string | null = null
    if (isSignedIn && !spectateWithoutToken) {
      try {
        token = await getAuthToken()
      } catch {
        token = null
      }
    }
    if (!alive || terminalError) return

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const baseUrl = `${protocol}//${window.location.host}`
    const url = new URL(`/api/pixel/${encodeURIComponent(joinCode)}/ws`, baseUrl)
    if (spectator) {
      url.searchParams.set('spectate', '1')
    }
    if (token) {
      url.searchParams.set('token', token)
    }

    const httpProbeUrl = `${window.location.origin}/api/pixel/${encodeURIComponent(joinCode)}/ws${url.search}`

    let receivedSnapshot = false
    const socket = new WebSocket(url.toString())
    ws = socket

    socket.onopen = () => {
      if (ws !== socket || !alive) {
        socket.close()
        return
      }
      // M1: Do not reset backoffMs on open; reset only after a snapshot arrives
      options.onOpen()
    }

    socket.onmessage = (event) => {
      if (ws !== socket || !alive) return
      if (typeof event.data !== 'string') return
      const kind = options.onMessage(event.data)
      if (kind === 'closed') terminalError = true
      if (kind === 'ready') {
        receivedSnapshot = true
        backoffMs = 500
      }
    }

    socket.onclose = (event) => {
      if (ws !== socket || !alive) return
      if (event.code === 4001) {
        terminalError = true
        options.onClosedByHost()
      }
      ws = null
      options.onDisconnect()
      if (!alive || terminalError) return

      // I2: If the socket closed before receiving a snapshot, probe HTTP status for 401 / 404 / 410
      if (!receivedSnapshot) {
        void probeHttpError(httpProbeUrl, Boolean(token)).then((isTerminal) => {
          if (!isTerminal) {
            scheduleReconnect()
          }
        })
      } else {
        scheduleReconnect()
      }
    }

    socket.onerror = () => {
      socket.close()
    }
  }

  void connect()

  return {
    isOpen: () => ws?.readyState === WebSocket.OPEN,
    send: (message) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false
      try {
        ws.send(JSON.stringify(message))
        return true
      } catch {
        return false
      }
    },
    dispose: () => {
      alive = false
      probeAbort.abort()
      if (reconnectTimer) clearTimeout(reconnectTimer)
      if (ws) {
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
        ws.close()
      }
      ws = null
    },
  }
}
