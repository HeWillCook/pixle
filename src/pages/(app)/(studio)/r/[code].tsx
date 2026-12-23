import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import {
  useAuthProfileReady,
  usePresenceRoom,
  useQuery,
  useUserLookup,
} from 'deepspace'
import { AlertCircle, Clock, Eye, FastForward, LogIn, Trophy, Users, WifiOff } from 'lucide-react'
import { AskAiButton } from '../../../../components/game/AskAiButton'
import { CanvasThumb } from '../../../../components/game/CanvasThumb'
import { InvitePlank } from '../../../../components/game/InvitePlank'
import { PlayersPanel } from '../../../../components/game/PlayersPanel'
import { BattleRoom } from '../../../../components/battle/BattleRoom'
import { LobbyStools } from '../../../../components/rooms/LobbyStools'
import { RoomErrorFace } from '../../../../components/rooms/RoomErrorFace'
import { RoomHostMenu, RoomTopBar } from '../../../../components/rooms/RoomTopBar'
import { useRoomBoard } from '../../../../components/rooms/useRoomBoard'
import { useRoomExit } from '../../../../components/rooms/useRoomExit'
import { useRoomMode } from '../../../../components/rooms/useRoomMode'
import { Button } from '../../../../components/ui'
import { PainterTray } from '../../../../components/game/PainterTray'
import { Palette } from '../../../../components/game/Palette'
import { PixelCanvas } from '../../../../components/game/PixelCanvas'
import { PlayerCursors } from '../../../../components/game/PlayerCursors'
import { ToolBar } from '../../../../components/game/ToolBar'
import { useGameSounds } from '../../../../components/game/useGameSounds'
import { CriticBubble } from '../../../../components/play/CriticBubble'
import { HaikuStrip } from '../../../../components/play/HaikuStrip'
import { PlayLayout } from '../../../../components/play/PlayLayout'
import '../../../../components/play/room-play.css'
import { RoomSignInSlip } from '../../../../components/studio/RoomSignInSlip'
import { useStudioWorld } from '../../../../components/studio/StudioWorld'
import { roomAccessView, type RejectMsg } from '../../../../game/client-state'
import { MODES } from '../../../../game/config'
import { contributorLabel } from '../../../../game/contributor-label'
import { PARTY_TOOLS, pickAt, type Tool } from '../../../../game/tools'
import { usePixelRoom } from '../../../../hooks/usePixelRoom'
import { useToolShortcuts } from '../../../../hooks/useToolShortcuts'
import { Username } from '../../../../components/profile/Username'

interface RoomRecord {
  name: string
  mode: 'coop' | 'team'
  visibility: 'public' | 'private'
  joinCode: string
  hostId: string
  status: 'lobby' | 'playing' | 'intermission' | 'paused' | 'closed'
}

interface RoundRecord {
  roomId: string
  roundId: string
  word: string
  outcome: 'won' | 'timeout' | 'teamWin'
  pixelsUsed?: number
  durationMs?: number
  contributorIds?: string[]
  finalGuesses?: string[]
}

function formatTimer(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

function rejectMessage(reject: RejectMsg | null, now: number): string | null {
  if (!reject) return null
  switch (reject.reason) {
    case 'not_signed_in':
      return 'Sign in to place pixels or ask Haiku.'
    case 'rate_limited':
      return null
    case 'ask_too_soon': {
      const wait = reject.retryAt ? Math.max(1, Math.ceil((reject.retryAt - now) / 1000)) : 5
      return `Hold on! You can ask Haiku again in ${wait}s.`
    }
    case 'canvas_unchanged':
      return 'Draw something new first!'
    case 'canvas_blank':
      return 'Draw something first!'
    case 'round_inactive':
      return 'Round is not currently active.'
    case 'not_host':
      return 'The host starts the next round while connected.'
    case 'out_of_bounds':
      return 'That spot is outside the canvas.'
    case 'bad_color':
      return 'Pick a valid palette swatch first.'
    default:
      return null
  }
}

function CoopRoom({ joinCode }: { joinCode: string }) {

  const { isSignedIn, user } = useAuthProfileReady({ requireUser: false })
  const { getName } = useUserLookup()

  const { state, sessionExpired, place, ask, next } = usePixelRoom(joinCode)
  const { muted, toggleMute } = useGameSounds(state)
  const { peers, updateState: updatePresence } = usePresenceRoom(`pixel:${joinCode}`)

  const { records: roomRecords } = useQuery<RoomRecord>('rooms', {
    where: { joinCode },
    limit: 1,
  })
  const roomDoc = roomRecords[0]

  const { records: roundRecords } = useQuery<RoundRecord>('rounds', {
    where: { roundId: state.round?.id ?? '__none__' },
    limit: 1,
  })
  const currentRoundDoc = useMemo(
    () => (state.round?.id ? roundRecords.find((r) => r.data.roundId === state.round?.id) : undefined),
    [roundRecords, state.round?.id],
  )

  const [activeColor, setActiveColor] = useState<number>(4) // Default red
  const [tool, setTool] = useState<Tool>('paint')
  const [now, setNow] = useState<number>(() => Date.now())
  const world = useStudioWorld()
  // Signing in is a slip pinned to the room's ticket on the easel (the studio layout owns whether it is open).
  const { signInOpen: showAuthModal, setSignInOpen: setShowAuthModal } = world
  const [dismissedOverlayRoundId, setDismissedOverlayRoundId] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const askingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastGuessCountRef = useRef<number>(state.guessLog.length)
  const lastPresenceSentRef = useRef<number>(0)
  const trailingCursorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const overlayDialogRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const interval = setInterval(() => {
      setNow(Date.now())
    }, 100)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    return () => {
      if (trailingCursorTimerRef.current) {
        clearTimeout(trailingCursorTimerRef.current)
      }
      if (askingTimerRef.current) {
        clearTimeout(askingTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (state.guessLog.length !== lastGuessCountRef.current) {
      lastGuessCountRef.current = state.guessLog.length
      if (asking) {
        setAsking(false)
        if (askingTimerRef.current) {
          clearTimeout(askingTimerRef.current)
          askingTimerRef.current = null
        }
      }
    }
  }, [asking, state.guessLog.length])

  useEffect(() => {
    if (!asking) return
    if (state.aiResting || state.round?.state !== 'playing' || state.lastReject) {
      setAsking(false)
      if (askingTimerRef.current) {
        clearTimeout(askingTimerRef.current)
        askingTimerRef.current = null
      }
    }
  }, [asking, state.aiResting, state.lastReject, state.round?.state])

  const handleAsk = useCallback(() => {
    setAsking(true)
    if (askingTimerRef.current) clearTimeout(askingTimerRef.current)
    askingTimerRef.current = setTimeout(() => {
      setAsking(false)
      askingTimerRef.current = null
    }, 5000)
    ask()
  }, [ask])

  const isSpectator = state.snapshotLoaded ? !state.you.userId : !isSignedIn
  const roundPlaying = state.round?.state === 'playing'
  const canDraw = Boolean(state.you.userId) && Boolean(roundPlaying)
  const friendlyReject = rejectMessage(state.lastReject, now)

  const handleHoverCell = useCallback(
    (cell: { x: number; y: number } | null) => {
      if (trailingCursorTimerRef.current) {
        clearTimeout(trailingCursorTimerRef.current)
        trailingCursorTimerRef.current = null
      }
      if (!cell) {
        lastPresenceSentRef.current = Date.now()
        updatePresence({ cursor: null })
        return
      }
      const t = Date.now()
      const elapsed = t - lastPresenceSentRef.current
      if (elapsed >= 100) {
        lastPresenceSentRef.current = t
        updatePresence({ cursor: { x: cell.x, y: cell.y } })
      } else {
        trailingCursorTimerRef.current = setTimeout(() => {
          trailingCursorTimerRef.current = null
          lastPresenceSentRef.current = Date.now()
          updatePresence({ cursor: { x: cell.x, y: cell.y } })
        }, 100 - elapsed)
      }
    },
    [updatePresence],
  )

  const pixelsCount = useMemo(() => {
    let count = 0
    for (let i = 0; i < state.cells.length; i++) {
      if (state.cells[i] !== 0) count++
    }
    return count
  }, [state.cells])

  const confirmedPixelsCount = useMemo(() => {
    let count = 0
    for (let i = 0; i < state.cells.length; i++) {
      const value = state.pending.has(i) ? state.pending.get(i)! : state.cells[i]
      if (value !== 0) count++
    }
    return count
  }, [state.cells, state.pending])

  const isHost =
    Boolean(user?.id) &&
    Boolean(roomDoc?.data.hostId) &&
    roomDoc?.data.hostId === user?.id

  const hostConnected = state.roster.some((player) => player.userId === roomDoc?.data.hostId)
  // The host starts while connected; if the host is away, any connected painter can start the next game.
  const canStart =
    Boolean(state.connected && state.you.userId) &&
    (isHost || (Boolean(roomDoc?.data.hostId) && !hostConnected))

  const handlePlace = useCallback(
    (x: number, y: number, color: number) => {
      if (isSpectator) {
        setShowAuthModal(true)
        return
      }
      if (!canDraw) return
      place(x, y, color)
    },
    [isSpectator, canDraw, place],
  )

  const handlePick = useCallback(
    (x: number, y: number) => {
      if (!canDraw) return
      const picked = pickAt(state.cells, state.width, x, y)
      if (picked.tool === 'erase') {
        setTool('erase')
      } else {
        setActiveColor(picked.color)
        setTool('paint')
      }
    },
    [canDraw, state.cells, state.width],
  )

  const contributorInfo = useMemo(() => {
    const rawIds = currentRoundDoc?.data.contributorIds
    const ids = Array.isArray(rawIds) ? rawIds : []
    if (ids.length > 0) {
      return {
        names: ids.map(
          (id) => getName(id) || (id === user?.id ? user.name || 'You' : `Painter ${id.slice(0, 5)}`),
        ),
        ids: ids as string[],
        fallbackText: null as string | null,
      }
    }
    const usedPx = currentRoundDoc?.data.pixelsUsed ?? confirmedPixelsCount
    if (usedPx > 0) {
      const painterCount =
        state.round?.result?.contributorCount ?? currentRoundDoc?.data.contributorIds?.length
      return {
        names: [] as string[],
        ids: [] as string[],
        fallbackText: contributorLabel(painterCount, usedPx),
      }
    }
    return {
      names: [] as string[],
      ids: [] as string[],
      fallbackText: 'No pixels placed this round.',
    }
  }, [currentRoundDoc, getName, confirmedPixelsCount, state.round?.result?.contributorCount, user])

  const showOverlay =
    state.round?.state === 'intermission' &&
    state.round.result != null &&
    dismissedOverlayRoundId !== state.round.id
  const outcome = state.round?.result?.outcome
  const winningTeam = state.round?.result?.winningTeam
  const matchedGuess = (state.guessLog.find((entry) => entry.matched) ?? state.guessLog[0])?.guesses[0] ?? state.round?.word ?? ''

  const roundDurationMs = useMemo(() => {
    if (currentRoundDoc?.data.durationMs != null) return currentRoundDoc.data.durationMs
    const round = state.round
    if (!round) return MODES[state.mode].capMs
    if (round.endedAt != null) return Math.max(0, round.endedAt - round.startedAt)
    return MODES[state.mode].capMs
  }, [currentRoundDoc?.data.durationMs, state.mode, state.round])

  useToolShortcuts({
    tools: PARTY_TOOLS,
    onSelect: setTool,
    enabled: canDraw && !showOverlay && !showAuthModal,
  })

  useEffect(() => {
    if (showOverlay) {
      overlayDialogRef.current?.focus()
    }
  }, [showOverlay])

  const { onRoomExitClick } = useRoomExit()
  const { setSummary } = world
  const { pageRef, headerRef, centerColRef, canvasSlotRef, trayRef, registerRef, boardRef, availBox, boardPx, pageStyle } = useRoomBoard({
    layoutKey: `${state.snapshotLoaded}|${state.round?.state}|${isSpectator}|${sessionExpired}|${roomDoc?.data.name}`,
    cols: state.width || 32,
    rows: state.height || 32,
  })

  // The easel's HUD and word line show these (the board itself is this page's own canvas).
  useEffect(() => {
    setSummary({ players: state.players, roundState: state.round?.state, word: state.round?.word })
  }, [setSummary, state.players, state.round?.state, state.round?.word])
  useEffect(() => () => setSummary(null), [setSummary])

  const accessView = roomAccessView(state)
  const loading = accessView === 'loading'
  const customRoomName =
    roomDoc?.data.name &&
    roomDoc.data.name.trim() !== '' &&
    roomDoc.data.name.trim().toLowerCase() !== 'pixle'
      ? roomDoc.data.name
      : null

  const hostName = (roomDoc?.data.hostId && (roomDoc.data.hostId === user?.id ? 'You' : getName(roomDoc.data.hostId))) || 'The host'
  const effectiveCode = roomDoc?.data.joinCode ?? joinCode

  const showIntermissionNext = canStart && state.round?.state === 'intermission'
  const showPlayingSkip =
    canStart && (state.round?.state === 'playing' || state.round?.state === 'paused')

  const roomControls = (
    <>
      {showIntermissionNext && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          data-testid="host-next-button"
          onClick={next}
          className="pp-btn h-8 gap-1.5 px-3 text-base uppercase"
        >
          <FastForward className="h-3.5 w-3.5 text-[var(--sunset-1)]" aria-hidden />
          New game
        </Button>
      )}
      {isHost && <RoomHostMenu joinCode={joinCode} skip={showPlayingSkip ? { label: 'Skip round', onClick: next } : undefined} />}
    </>
  )

  // --- What is on the easel when it is not (yet) a live board: connecting, a closed door, the waiting room. ---
  const loadingFace = (
    <p data-testid="room-loading" role="status" className="room-board__loading">
      Setting up your easel…
    </p>
  )

  const errorFace = state.connectError ? (
    <RoomErrorFace
      error={state.connectError}
      joinCode={joinCode}
      closedByHost={Boolean(state.closedByHost)}
      hostName={hostName}
      onSignIn={() => setShowAuthModal(true)}
      onExit={onRoomExitClick}
    />
  ) : null

  const topBar = (
    <RoomTopBar barRef={headerRef} code={effectiveCode} name={customRoomName} onExit={onRoomExitClick} muted={muted} onToggleMute={toggleMute} controls={roomControls} />
  )

  const lobbyFace = (
    <div data-testid="room-lobby" className="room-lobby">
      <h1 className="room-lobby__title">{roomDoc?.data.name ?? 'Studio Waiting Area'}</h1>
      <InvitePlank code={effectiveCode} />
      <div className="room-lobby__status">
        <h2 data-testid="round-players" className="text-xl text-[var(--sunset-1)]">
          {state.players} {state.players === 1 ? 'painter' : 'painters'}
        </h2>
        <span data-testid="round-watching" className="text-base text-muted-foreground">
          {state.watching} watching
        </span>
      </div>

      {canStart ? (
        <Button
          data-testid="host-start-button"
          disabled={!state.connected}
          onClick={next}
          className="pp-btn room-lobby__start px-6 py-2 text-xl uppercase"
        >
          Start painting
        </Button>
      ) : (
        <p className="text-base text-muted-foreground">
          Waiting for the host to start.
        </p>
      )}

      <LobbyStools roster={state.roster} hostId={roomDoc?.data.hostId} youId={state.you.userId} />
    </div>
  )

  const remainingMs =
    state.round?.endsAt != null && state.round.state === 'playing'
      ? Math.max(0, state.round.endsAt - now)
      : 0

  const topSlot = (
    <>
      {topBar}

      {sessionExpired && (
        <div
          role="status"
          data-testid="session-expired"
          className="pp-panel px-3 py-1 text-base text-[var(--sunset-1)]"
        >
          Your session expired — sign in again
        </div>
      )}

      {isSpectator && (
        <div
          data-testid="spectator-banner"
          className="pp-panel flex flex-wrap items-center justify-between gap-2 px-3 py-1"
        >
          <div className="flex items-center gap-2 text-base">
            <LogIn className="h-4 w-4 shrink-0 text-[var(--sunset-1)]" aria-hidden />
            <span className="text-foreground">
              You are watching in <span className="text-[var(--sunset-1)]">Spectator Mode</span>. Sign in to place pixels and ask Haiku!
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            data-testid="spectator-sign-in-button"
            onClick={() => setShowAuthModal(true)}
            className="pp-btn h-7 px-3 text-base uppercase"
          >
            Sign in to play
          </Button>
        </div>
      )}
    </>
  )

  const promptSlot = (
    <div data-testid="round-bar" className="pp-panel play-prompt">
      <div className="flex w-full items-center justify-between gap-2">
        <span className="play-prompt__heading">Draw</span>
        {!state.connected && (
          <span
            data-testid="round-reconnecting"
            className="pp-chip inline-flex items-center gap-1 text-sm uppercase"
          >
            <WifiOff className="h-3.5 w-3.5 text-[var(--sunset-2)]" aria-hidden />
            Reconnecting…
          </span>
        )}
      </div>
      <span
        data-testid="round-word"
        className="pp-word text-[30px] uppercase leading-none"
      >
        {state.round ? state.round.word : 'LOADING…'}
      </span>
      {state.round?.state === 'paused' && (
        <p data-testid="paused-note" className="m-0 w-full text-base leading-tight text-[#614052]">
          Paused — waiting for a painter to come back
        </p>
      )}
      <div className="flex w-full items-center justify-between gap-2 border-t-2 border-[#d1b5a3] pt-1.5 text-lg leading-none text-[var(--soft-text)]">
        {state.round?.state === 'paused' ? (
          <span data-testid="round-timer" title="Paused — waiting for a painter to come back" className="uppercase text-[var(--sunset-1)]">
            PAUSED
          </span>
        ) : state.round?.state === 'intermission' ? (
          <span data-testid="round-timer" className="uppercase text-[var(--sunset-3)]">
            ROUND OVER
          </span>
        ) : (
          <span data-testid="round-timer" title="Time remaining in round">
            {state.round ? formatTimer(remainingMs) : '--:--'}
          </span>
        )}
        <span data-testid="round-pixels" className="uppercase">
          {pixelsCount} PX
        </span>
      </div>
    </div>
  )

  const timelineSlot = (
    <PlayersPanel
      players={state.players}
      roster={state.roster}
      watching={state.watching}
      hostId={roomDoc?.data.hostId}
      youId={state.you.userId}
    />
  )

  const canvasSlot = (
    <div ref={centerColRef} className="flex w-full min-w-0 justify-center">
      <div ref={canvasSlotRef} className="flex items-center justify-center">
        <div ref={boardRef} className="room-board" style={{ width: boardPx, height: boardPx }}>
          <PixelCanvas
            width={state.width}
            height={state.height}
            cells={state.cells}
            activeColor={activeColor}
            tool={tool}
            canDraw={canDraw}
            availWidth={availBox.width}
            availHeight={availBox.height}
            word={state.round?.word}
            onPlace={handlePlace}
            onPick={handlePick}
            onHoverCell={handleHoverCell}
          >
            <PlayerCursors peers={peers} width={state.width} height={state.height} />

            {friendlyReject && (
              <div
                data-testid="reject-notice"
                role="status"
                className="pp-panel room-reject-float flex items-center justify-between gap-2 px-3 py-1 text-base text-[var(--sunset-1)]"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-[var(--sunset-2)]" aria-hidden />
                  <span>{friendlyReject}</span>
                </div>
                {state.lastReject?.reason === 'not_signed_in' && isSpectator && (
                  <button
                    type="button"
                    onClick={() => setShowAuthModal(true)}
                    className="underline hover:text-foreground"
                  >
                    Sign in
                  </button>
                )}
              </div>
            )}

            {/* Win / Timeout Intermission Overlay */}
            {showOverlay && state.round && (
              <div
                ref={overlayDialogRef}
                data-testid="round-overlay"
                role="dialog"
                aria-modal="false"
                aria-labelledby="overlay-heading"
                tabIndex={-1}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && state.round?.id) {
                    e.stopPropagation()
                    setDismissedOverlayRoundId(state.round.id)
                  }
                }}
                className="pp-results absolute inset-0 z-20 flex flex-col items-center overflow-hidden bg-background/90 p-3 text-center focus:outline-none"
              >
                <div className="pp-panel room-results-frame my-auto flex max-h-full min-h-0 w-full max-w-sm flex-col overflow-hidden">
                  <div className="pp-results-body flex min-h-0 flex-col items-center gap-2 overflow-y-auto p-4">
                    {outcome === 'won' || outcome === 'teamWin' ? (
                      <>
                        <div className="pp-results-icon pp-chip flex h-10 w-10 shrink-0 items-center justify-center">
                          <Trophy className="h-5 w-5 text-[var(--sunset-1)]" aria-hidden />
                        </div>
                        <span
                          id="overlay-heading"
                          className="pp-chip px-2.5 py-0.5 text-sm uppercase tracking-widest"
                        >
                          {outcome === 'teamWin'
                            ? winningTeam === 'draw'
                              ? 'A Draw'
                              : `${winningTeam === 'blue' ? 'Blue' : 'Red'} Team Wins`
                            : 'Haiku Guessed It!'}
                        </span>
                      </>
                    ) : (
                      <>
                        <div className="pp-results-icon pp-chip flex h-10 w-10 shrink-0 items-center justify-center">
                          <Clock className="h-5 w-5 text-[var(--sunset-2)]" aria-hidden />
                        </div>
                        <span
                          id="overlay-heading"
                          className="pp-chip px-2.5 py-0.5 text-sm uppercase tracking-widest"
                        >
                          Time's Up!
                        </span>
                      </>
                    )}

                    <div>
                      <p className="room-results-label-word text-xs uppercase tracking-wider text-muted-foreground">
                        The word was
                      </p>
                      <h2
                        data-testid="overlay-word"
                        className="pp-results-word pp-word mt-0.5 text-2xl uppercase"
                      >
                        {state.round.word}
                      </h2>
                    </div>

                    <p data-testid="overlay-guess" className={`room-results-guess${outcome === 'won' ? ' room-results-guess--won' : ''}`}>
                      {outcome === 'won' ? (
                        <>Haiku guessed <strong>{matchedGuess}</strong></>
                      ) : state.guessLog[0] ? (
                        <>Haiku&apos;s closest guess: <strong>{state.guessLog[0].guesses.join(', ')}</strong></>
                      ) : (
                        <>Haiku never got a guess in.</>
                      )}
                    </p>

                    {/* A celebration, not a scoreboard: the word, Haiku's guess, how long it took, and who painted. */}
                    <div className="room-results-main">
                      <CanvasThumb width={state.width} height={state.height} cells={state.cells} className="room-results-thumb" />
                      <div className="room-results-stats text-sm">
                        <div className="room-results-stat">
                          <span className="text-muted-foreground">Time taken</span>
                          <span
                            data-testid="overlay-duration"
                            className="mt-0.5 flex items-center gap-1 text-lg text-foreground"
                          >
                            <Clock className="h-4 w-4" aria-hidden />
                            {formatTimer(roundDurationMs)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div
                      data-testid="overlay-contributors"
                      className="w-full shrink-0 border border-border bg-background/40 px-2.5 py-1.5 text-left"
                    >
                      <div className="mb-0.5 flex items-center gap-1.5 text-xs uppercase tracking-wider text-[var(--sunset-2)]">
                        <Users className="h-3.5 w-3.5" aria-hidden />
                        <span>Contributors</span>
                      </div>
                      {contributorInfo.names.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {contributorInfo.names.map((name, idx) => (
                            <span
                              key={`${name}-${idx}`}
                              className="pp-chip px-1.5 py-0.5 text-xs"
                            >
                              {contributorInfo.ids[idx] ? <Username userId={contributorInfo.ids[idx]} fallback={name} /> : name}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-foreground">
                          {contributorInfo.fallbackText}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="pp-results-footer flex w-full shrink-0 flex-col items-center gap-1.5 border-t border-border p-2.5 text-xs text-muted-foreground">
                    <span>
                      {canStart ? 'Ready when you are.' : 'Waiting for the host to start a new game.'}
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid="overlay-dismiss"
                        onClick={() =>
                          state.round?.id && setDismissedOverlayRoundId(state.round.id)
                        }
                        className="pp-chip h-8 gap-1 px-2.5 text-sm uppercase hover:bg-secondary"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden />
                        View Canvas
                      </Button>
                      {canStart && (
                        <Button
                          type="button"
                          size="sm"
                          data-testid="overlay-next"
                          onClick={next}
                          className="pp-btn h-8 px-3 text-sm uppercase"
                        >
                          New game
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </PixelCanvas>
        </div>
      </div>
    </div>
  )


  const scoreSlot = (
    <div className="flex min-w-0 flex-col">
      <CriticBubble
        guesses={state.guesses}
        guessLog={state.guessLog}
        aiResting={state.aiResting}
        roundId={state.round?.id}
        roundState={state.round?.state}
        outcome={outcome}
        asking={asking}
        hasPixels={pixelsCount > 0}
      />
    </div>
  )

  const haikuStrip = (
    <HaikuStrip
      guessLog={state.guessLog}
      aiResting={state.aiResting}
      asking={asking}
      hasPixels={pixelsCount > 0}
      roundState={state.round?.state}
      outcome={outcome}
    />
  )

  const actionsSlot = (
    <div className="room-bell-shelf">
      <div className="play-actions">
        <AskAiButton
          askAvailableAt={state.round?.askAvailableAt ?? 0}
          now={now}
          isSpectator={isSpectator}
          aiResting={state.aiResting}
          roundPlaying={Boolean(roundPlaying)}
          roundOver={state.round?.state === 'intermission'}
          onAsk={handleAsk}
        />
      </div>
    </div>
  )

  const bottomSlot = (
    <PainterTray
      trayRef={trayRef}
      activeColor={activeColor}
      tool={tool}
      tools={
        <ToolBar
          tools={PARTY_TOOLS}
          active={tool}
          onSelect={setTool}
          disabled={isSpectator}
          compactPick
        />
      }
      palette={
        <Palette
          activeColor={activeColor}
          onSelectColor={(color) => {
            setActiveColor(color)
            if (tool === 'erase' || tool === 'pick') setTool('paint')
          }}
          disabled={isSpectator}
        />
      }
    />
  )


  // Connecting is laid out as the playing room (panels and tray already in place, the board a face that says so), so the
  // layout does not change the moment the snapshot arrives: the same mount, then the board's face turns into the board.
  const playing = !state.connectError && state.round?.state !== 'lobby'
  const lobby = !loading && !state.connectError && state.round?.state === 'lobby'
  const faceContent = loading ? loadingFace : state.connectError ? errorFace : lobby ? lobbyFace : null
  const boardSlot = playing && !loading ? canvasSlot : (
    <div ref={centerColRef} className="flex w-full min-w-0 justify-center">
      <div ref={canvasSlotRef} className="flex items-center justify-center">
        <div ref={boardRef} className="room-board room-board--face" style={{ width: boardPx, height: boardPx }}>
          {faceContent}
        </div>
      </div>
    </div>
  )

  return (
    <div
      ref={pageRef}
      data-testid="room-page"
      data-play-phase={world.phase}
      style={pageStyle}
      className={`room-play${playing ? '' : ' room-play--face'} mx-auto flex w-full flex-col px-3 py-1 sm:px-5`}
    >
      <div className="play-controls">
        <div ref={registerRef} className="play-register" data-registered="">
          <PlayLayout
            top={playing ? topSlot : lobby ? topBar : null}
            prompt={playing ? promptSlot : null}
            // The roster is room data: it does not exist (not even as an empty list) until access is known.
            timeline={playing && !loading ? timelineSlot : null}
            exit={null}
            mobileHaiku={playing && !loading ? haikuStrip : null}
            canvas={boardSlot}
            // Haiku and the bell are room data too: they appear with the snapshot, not before it.
            score={playing && !loading ? scoreSlot : null}
            actions={playing && !loading ? actionsSlot : null}
            bottom={playing ? bottomSlot : null}
            rightSummary="Haiku &amp; painters"
          />
        </div>
      </div>

      <RoomSignInSlip open={showAuthModal} onClose={() => setShowAuthModal(false)} />
    </div>
  )
}

export default function RoomPage() {
  const { code = '' } = useParams<{ code: string }>()
  const joinCode = code.trim().toUpperCase()
  const mode = useRoomMode(joinCode)
  // A shared link does not say which kind of room it is; the two kinds speak different protocols.
  if (mode === null) return null
  return mode === 'battle' ? <BattleRoom key={joinCode} joinCode={joinCode} /> : <CoopRoom key={joinCode} joinCode={joinCode} />
}
