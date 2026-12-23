import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuthProfileReady, useQuery, useUserLookup } from 'deepspace'
import { FastForward, LogIn, WifiOff } from 'lucide-react'
import { BATTLE, RATINGS } from '../../game/battle/logic'
import type { BattleView } from '../../game/battle/protocol'
import { decodeCells } from '../../game/grid'
import { emptyHistory, record, redo, undo, type History } from '../../game/history'
import { DAILY_TOOLS, floodFill, pickAt, type Tool } from '../../game/tools'
import { useBattleRoom } from '../../hooks/useBattleRoom'
import { useToolShortcuts } from '../../hooks/useToolShortcuts'
import { CanvasThumb } from '../game/CanvasThumb'
import { InvitePlank } from '../game/InvitePlank'
import { PainterTray } from '../game/PainterTray'
import { Palette } from '../game/Palette'
import { PixelCanvas } from '../game/PixelCanvas'
import { PlayersPanel } from '../game/PlayersPanel'
import { ToolBar } from '../game/ToolBar'
import { useSfx } from '../game/useGameSounds'
import { PlayLayout } from '../play/PlayLayout'
import '../play/room-play.css'
import { LobbyStools } from '../rooms/LobbyStools'
import { RoomErrorFace } from '../rooms/RoomErrorFace'
import { RoomHostMenu, RoomTopBar } from '../rooms/RoomTopBar'
import { useRoomBoard } from '../rooms/useRoomBoard'
import { useRoomExit } from '../rooms/useRoomExit'
import { RoomSignInSlip } from '../studio/RoomSignInSlip'
import { useStudioWorld } from '../studio/StudioWorld'
import { Button } from '../ui'
import './battle.css'

const WIDTH = BATTLE.width
const HEIGHT = BATTLE.height

const REJECTS: Record<string, string> = {
  need_players: 'A battle needs at least two painters. Send a friend the code.',
  not_host: 'The host runs the battle while connected.',
  not_now: 'A battle is already under way.',
  not_signed_in: 'Sign in to play.',
}

function formatTimer(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, '0')}`
}

const stars = (average: number | null) => (average === null ? 'No votes' : `★ ${average.toFixed(1)}`)

function Thumb({ cells, className }: { cells: string; className: string }) {
  const pixels = useMemo(() => decodeCells(cells, WIDTH * HEIGHT), [cells])
  return <CanvasThumb width={WIDTH} height={HEIGHT} cells={pixels} className={className} />
}

/** The podium: whoever is picked in the list is shown large, the winner first. */
function Results({ results, youId }: { results: NonNullable<BattleView['results']>; youId: string | null }) {
  const [picked, setPicked] = useState<string | null>(null)
  const shown = results.find(row => row.userId === picked) ?? results[0]
  if (!shown) {
    return (
      <div data-testid="battle-results" className="battle-results battle-results--empty">
        <h2 className="battle-results__title">Nobody painted anything</h2>
        <p>Blank canvases are not put up for voting.</p>
      </div>
    )
  }
  return (
    <div data-testid="battle-results" className="battle-results">
      <div className="battle-results__hero">
        <Thumb cells={shown.cells} className="battle-results__big" />
        <h2 className="battle-results__title" data-testid="battle-winner">
          {shown.place === 1 ? '🏆 ' : `#${shown.place} `}{shown.name}
        </h2>
        <p>{stars(shown.average)} · {shown.votes} {shown.votes === 1 ? 'vote' : 'votes'}</p>
      </div>
      <ol className="battle-results__list">
        {results.map(row => (
          <li key={row.userId}>
            <button type="button" data-testid="battle-result-row" aria-pressed={row.userId === shown.userId} onClick={() => setPicked(row.userId)} className="battle-results__row">
              <span className="battle-results__place">{row.place}</span>
              <Thumb cells={row.cells} className="battle-results__small" />
              <span className="battle-results__name">{row.name}{row.userId === youId ? ' (you)' : ''}</span>
              <span className="battle-results__score">{stars(row.average)}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}

export function BattleRoom({ joinCode }: { joinCode: string }) {
  const { isSignedIn, user } = useAuthProfileReady({ requireUser: false })
  const { getName } = useUserLookup()
  const room = useBattleRoom(joinCode)
  const { view, cells, connected, connectError, sessionExpired, paint, readCells } = room
  const { playSound, muted, toggleMute } = useSfx()
  const { records } = useQuery<{ name: string; hostId: string; joinCode: string }>('rooms', { where: { joinCode }, limit: 1 })
  const roomDoc = records[0]
  const world = useStudioWorld()
  const { signInOpen, setSignInOpen, setSummary } = world

  const [activeColor, setActiveColor] = useState(4)
  const [tool, setTool] = useState<Tool>('paint')
  const [buildSec, setBuildSec] = useState<number>(BATTLE.defaultBuildSec)
  const [history, setHistory] = useState<History>(emptyHistory)
  const strokeStartRef = useRef<Uint8Array | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(interval)
  }, [])

  const phase = view?.phase
  const round = view?.round
  const youId = view?.you.userId ?? null
  const ballot = view?.ballot ?? null
  const spectator = view ? !view.you.userId : !isSignedIn
  const remaining = view?.endsAt == null ? 0 : Math.max(0, view.endsAt - (now + room.clockOffset))
  const canDraw = connected && phase === 'building' && Boolean(view?.you.painting) && remaining > 0

  useEffect(() => {
    setHistory(emptyHistory())
    strokeStartRef.current = null
  }, [round])

  const hostId = roomDoc?.data.hostId
  const isHost = Boolean(user?.id) && hostId === user?.id
  const roster = view?.roster ?? []
  const hostConnected = roster.some(player => player.userId === hostId)
  const canStart = Boolean(connected && youId) && (isHost || (Boolean(hostId) && !hostConnected))
  const hostName = (hostId && (hostId === user?.id ? 'You' : getName(hostId))) || 'The host'
  const roomName = roomDoc?.data.name?.trim() || null
  const code = roomDoc?.data.joinCode ?? joinCode

  const { onRoomExitClick } = useRoomExit()
  const { pageRef, headerRef, centerColRef, canvasSlotRef, trayRef, registerRef, boardRef, availBox, boardPx, pageStyle } = useRoomBoard({
    layoutKey: `${phase}|${spectator}|${sessionExpired}|${roomName}`,
    cols: WIDTH,
    rows: HEIGHT,
  })

  // The studio easel's HUD speaks in co-op's round states.
  useEffect(() => {
    const roundState = phase === 'building' || phase === 'voting' ? 'playing' : phase === 'results' ? 'intermission' : phase
    setSummary({ players: roster.length, roundState, word: undefined, mode: 'battle' })
  }, [setSummary, roster.length, phase])
  useEffect(() => () => setSummary(null), [setSummary])

  const secondsLeft = Math.ceil(remaining / 1000)
  useEffect(() => {
    if (phase === 'building' && secondsLeft > 0 && secondsLeft <= 5) playSound('tick')
  }, [phase, secondsLeft, playSound])
  useEffect(() => {
    if (phase === 'voting') playSound('guess')
  }, [phase, ballot?.index, playSound])
  useEffect(() => {
    if (phase === 'results') playSound('win')
  }, [phase, playSound])

  // Painting. History is kept here because the canvas has a single painter.
  const commit = useCallback((before: Uint8Array, after: Uint8Array) => {
    if (before === after) return
    setHistory(previous => record(previous, before))
  }, [])
  const handlePlace = useCallback((x: number, y: number, color: number) => {
    if (spectator) {
      setSignInOpen(true)
      return
    }
    const current = readCells()
    const index = y * WIDTH + x
    if (!canDraw || current[index] === color) return
    const next = current.slice()
    next[index] = color
    paint(next)
  }, [spectator, setSignInOpen, readCells, canDraw, paint])
  const handleFill = useCallback((x: number, y: number) => {
    if (!canDraw) return
    const before = readCells()
    const next = floodFill(before, WIDTH, HEIGHT, x, y, activeColor)
    if (next === before) return
    commit(before, next)
    paint(next)
  }, [canDraw, readCells, activeColor, commit, paint])
  const handleStrokeStart = useCallback(() => { strokeStartRef.current = readCells() }, [readCells])
  const handleStrokeEnd = useCallback(() => {
    if (strokeStartRef.current) commit(strokeStartRef.current, readCells())
    strokeStartRef.current = null
  }, [commit, readCells])
  const handlePick = useCallback((x: number, y: number) => {
    if (!canDraw) return
    const picked = pickAt(readCells(), WIDTH, x, y)
    if (picked.tool === 'erase') setTool('erase')
    else {
      setActiveColor(picked.color)
      setTool('paint')
    }
  }, [canDraw, readCells])
  const stepHistory = useCallback((step: typeof undo) => {
    if (!canDraw) return
    const result = step(history, readCells())
    if (!result) return
    setHistory(result.history)
    paint(result.cells)
  }, [canDraw, history, readCells, paint])
  const handleUndo = useCallback(() => stepHistory(undo), [stepHistory])
  const handleRedo = useCallback(() => stepHistory(redo), [stepHistory])
  useToolShortcuts({ tools: DAILY_TOOLS, onSelect: setTool, onUndo: handleUndo, onRedo: handleRedo, enabled: canDraw && !signInOpen })

  // Rating: the buttons, or the number keys.
  const canVote = connected && phase === 'voting' && Boolean(youId) && ballot !== null && !ballot.yours
  const ballotIndex = ballot?.index ?? 0
  const castVote = room.vote
  useEffect(() => {
    if (!canVote || signInOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const rating = Number(event.key)
      if (Number.isInteger(rating) && rating >= 1 && rating <= RATINGS.length) castVote(ballotIndex, rating)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canVote, signInOpen, castVote, ballotIndex])

  const skip = phase === 'building'
    ? { label: 'Call time', onClick: room.skip }
    : phase === 'voting' ? { label: 'Next drawing', onClick: room.skip } : undefined

  const topBar = (
    <RoomTopBar barRef={headerRef} code={code} name={roomName} onExit={onRoomExitClick} muted={muted} onToggleMute={toggleMute}
      controls={isHost ? <RoomHostMenu joinCode={joinCode} skip={skip} /> : null} />
  )

  const startControls = (
    <>
      <div className="battle-times" role="group" aria-label="Painting time">
        {BATTLE.buildOptionsSec.map(seconds => (
          <button key={seconds} type="button" data-testid={`battle-time-${seconds}`} aria-pressed={buildSec === seconds} onClick={() => setBuildSec(seconds)} className="battle-times__option">
            {formatTimer(seconds * 1000)}
          </button>
        ))}
      </div>
      <Button data-testid="host-start-button" disabled={!connected || roster.length < BATTLE.minPainters} onClick={() => room.start(buildSec)} className="pp-btn room-lobby__start px-6 py-2 text-xl uppercase">
        Start battle
      </Button>
    </>
  )

  const lobbyFace = (
    <div data-testid="room-lobby" className="room-lobby">
      <h1 className="room-lobby__title">{roomName ?? 'Build battle'}</h1>
      <p className="battle-rules">One theme, a canvas each, then rate each other.</p>
      <InvitePlank code={code} />
      <div className="room-lobby__status">
        <h2 data-testid="round-players" className="text-xl text-[var(--sunset-1)]">
          {roster.length} {roster.length === 1 ? 'painter' : 'painters'}
        </h2>
      </div>
      {canStart ? (
        <>
          {startControls}
          {roster.length < BATTLE.minPainters && <p data-testid="battle-need-players" className="text-base text-muted-foreground">Waiting for a second painter.</p>}
        </>
      ) : spectator ? (
        <Button data-testid="spectator-sign-in-button" onClick={() => setSignInOpen(true)} className="pp-btn px-5 text-lg uppercase">
          <LogIn className="mr-2 h-4 w-4" aria-hidden />
          Sign in to play
        </Button>
      ) : (
        <p className="text-base text-muted-foreground">Waiting for the host to start.</p>
      )}
      <LobbyStools roster={roster} hostId={hostId} youId={youId} />
    </div>
  )

  const face = connectError ? (
    <RoomErrorFace error={connectError} joinCode={joinCode} closedByHost={room.closedByHost} hostName={hostName} onSignIn={() => setSignInOpen(true)} onExit={onRoomExitClick} />
  ) : !view ? (
    <p data-testid="room-loading" role="status" className="room-board__loading">Setting up your easel…</p>
  ) : phase === 'lobby' ? lobbyFace
    : phase === 'results' && view.results ? <Results results={view.results} youId={youId} />
      : phase === 'voting' && ballot ? (
        <div data-testid="battle-ballot" className="battle-ballot">
          <Thumb cells={ballot.cells} className="battle-ballot__drawing" />
          {ballot.yours && <p data-testid="battle-yours" className="battle-ballot__yours pp-chip">This one is yours</p>}
        </div>
      ) : phase === 'building' && !view.you.painting ? (
        <div className="room-lobby">
          <h1 className="room-lobby__title">Painting in progress</h1>
          <p>Canvases are private until the voting starts.</p>
          {spectator && <Button onClick={() => setSignInOpen(true)} className="pp-btn px-5 text-lg uppercase">Sign in to play</Button>}
        </div>
      ) : null

  // The connecting, waiting and error faces fill the board alone; a battle under way has panels around it.
  const playing = !connectError && phase !== undefined && phase !== 'lobby'

  const boardSlot = (
    <div ref={centerColRef} className="flex w-full min-w-0 justify-center">
      <div ref={canvasSlotRef} className="flex items-center justify-center">
        <div ref={boardRef} className={`room-board${face ? ' room-board--face' : ''}`} style={{ width: boardPx, height: boardPx }}>
          {face ?? (
            <PixelCanvas
              width={WIDTH}
              height={HEIGHT}
              cells={cells}
              activeColor={activeColor}
              tool={tool}
              canDraw={canDraw}
              label={`Your ${WIDTH}×${HEIGHT} canvas, theme: ${view?.theme ?? 'loading'}`}
              availWidth={availBox.width}
              availHeight={availBox.height}
              onPlace={handlePlace}
              onFill={handleFill}
              onPick={handlePick}
              onStrokeStart={handleStrokeStart}
              onStrokeEnd={handleStrokeEnd}
            />
          )}
        </div>
      </div>
    </div>
  )

  const notice = room.reject ? REJECTS[room.reject] : null
  const doneCount = roster.filter(player => player.done).length

  const promptSlot = view && (
    <div data-testid="round-bar" className="pp-panel play-prompt">
      <div className="flex w-full items-center justify-between gap-2">
        <span className="play-prompt__heading">{phase === 'building' ? 'Draw' : phase === 'voting' ? 'Rate' : 'Results'}</span>
        {!connected && (
          <span data-testid="round-reconnecting" className="pp-chip inline-flex items-center gap-1 text-sm uppercase">
            <WifiOff className="h-3.5 w-3.5 text-[var(--sunset-2)]" aria-hidden />
            Reconnecting…
          </span>
        )}
      </div>
      <span data-testid="round-word" className="pp-word text-[30px] uppercase leading-none">{view.theme}</span>
      <div className="flex w-full items-center justify-between gap-2 border-t-2 border-[#d1b5a3] pt-1.5 text-lg leading-none text-[var(--soft-text)]">
        <span data-testid="round-timer">{phase === 'results' ? 'BATTLE OVER' : formatTimer(remaining)}</span>
        <span data-testid="battle-progress" className="uppercase">
          {phase === 'building' ? `${doneCount}/${roster.length} done` : ballot ? `${ballot.index + 1} of ${ballot.total}` : ''}
        </span>
      </div>
    </div>
  )

  const statusSlot = (
    <div className="pp-panel battle-note" data-testid="battle-note" role="status">
      {notice ?? (phase === 'building'
        ? 'Your canvas is private. Nobody sees it until the voting.'
        : phase === 'voting' && ballot
          ? `${ballot.voted} of ${ballot.voters} voted. Drawings are unsigned until the end.`
          : 'Pick a row to see that drawing up close.')}
    </div>
  )

  const actionsSlot = phase === 'building' && view?.you.painting ? (
    <div className="play-actions">
      <Button type="button" data-testid="battle-done" aria-pressed={view.you.done} onClick={() => room.setDone(!view.you.done)} className="pp-btn text-lg uppercase">
        {view.you.done ? 'Keep painting' : 'I’m done'}
      </Button>
    </div>
  ) : null

  const bottomSlot = phase === 'building' ? (
    view?.you.painting ? (
      <PainterTray
        trayRef={trayRef}
        activeColor={activeColor}
        tool={tool}
        tools={<ToolBar tools={DAILY_TOOLS} active={tool} onSelect={setTool} onUndo={handleUndo} onRedo={handleRedo} canUndo={history.past.length > 0} canRedo={history.future.length > 0} compactPick />}
        palette={<Palette activeColor={activeColor} onSelectColor={color => { setActiveColor(color); if (tool === 'erase' || tool === 'pick') setTool('paint') }} />}
      />
    ) : null
  ) : phase === 'voting' && ballot ? (
    <div ref={trayRef} data-testid="battle-rating" className="battle-bar battle-bar--rating pp-panel">
      {ballot.yours ? (
        <p>Sit tight while the others rate yours.</p>
      ) : (
        RATINGS.map((label, index) => (
          <button key={label} type="button" data-testid={`battle-rate-${index + 1}`} data-rating={index + 1} aria-pressed={ballot.yourVote === index + 1}
            disabled={!connected} onClick={() => (spectator ? setSignInOpen(true) : castVote(ballot.index, index + 1))} className="battle-bar__rate">
            <span aria-hidden="true">{index + 1}</span>
            {label}
          </button>
        ))
      )}
    </div>
  ) : phase === 'results' ? (
    <div ref={trayRef} className="battle-bar pp-panel">
      {canStart ? startControls : <p>Waiting for the host to start another battle.</p>}
    </div>
  ) : null

  return (
    <div ref={pageRef} data-testid="room-page" data-play-phase={world.phase} data-battle-phase={phase} style={pageStyle}
      className={`room-play battle-room${playing ? '' : ' room-play--face'} mx-auto flex w-full flex-col px-3 py-1 sm:px-5`}>
      <div className="play-controls">
        <div ref={registerRef} className="play-register" data-registered="">
          <PlayLayout
            top={playing ? (
              <>
                {topBar}
                {sessionExpired && <div role="status" data-testid="session-expired" className="pp-panel px-3 py-1 text-base text-[var(--sunset-1)]">Your session expired — sign in again</div>}
              </>
            ) : phase === 'lobby' && !connectError ? topBar : null}
            prompt={playing ? promptSlot : null}
            timeline={playing ? <PlayersPanel players={roster.length} roster={roster} watching={view?.watching ?? 0} hostId={hostId} youId={youId} /> : null}
            exit={null}
            canvas={boardSlot}
            score={playing ? statusSlot : null}
            actions={playing ? actionsSlot : null}
            bottom={playing ? bottomSlot : null}
            rightSummary="Players"
          />
        </div>
      </div>
      <RoomSignInSlip open={signInOpen} onClose={() => setSignInOpen(false)} />
    </div>
  )
}
