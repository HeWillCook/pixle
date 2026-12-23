import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

export type PlayableMode = 'coop' | 'battle'

/**
 * Which game a room plays. The lobby and the create form pass it along with the navigation; a shared
 * link or a reload asks the server. Null while asking. Anything unknown opens the co-op page, which
 * already knows how to say a room does not exist.
 */
export function useRoomMode(joinCode: string): PlayableMode | null {
  const hint = (useLocation().state as { mode?: unknown } | null)?.mode
  const known = hint === 'coop' || hint === 'battle' ? hint : null
  const [asked, setAsked] = useState<{ code: string; mode: PlayableMode } | null>(null)

  useEffect(() => {
    if (known) return
    const abort = new AbortController()
    void (async () => {
      let mode: PlayableMode = 'coop'
      try {
        const response = await fetch(`/api/party/rooms/${encodeURIComponent(joinCode)}`, { signal: abort.signal })
        const payload = response.ok ? (await response.json()) as { mode?: unknown } : {}
        if (payload.mode === 'battle') mode = 'battle'
      } catch {
        // Offline: the co-op page reports the connection trouble itself.
      }
      if (!abort.signal.aborted) setAsked({ code: joinCode, mode })
    })()
    return () => abort.abort()
  }, [joinCode, known])

  return known ?? (asked?.code === joinCode ? asked.mode : null)
}
