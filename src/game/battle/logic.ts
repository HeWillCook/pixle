/**
 * Build battle rules, with no sockets or storage: lobby → building → voting → results.
 *
 * Every player paints a private canvas against the same theme, then the drawings are shown one at a
 * time, unsigned, and everyone else rates them. Functions return the same object when nothing changed,
 * so the Durable Object can tell whether to persist and broadcast.
 */
import { decodeCells, encodeCells } from '../grid'
import { MAX_COLOR, ROOMS } from '../config'
import { pickTheme, RECENT_THEMES } from './themes'

export const BATTLE = {
  width: 32,
  height: 32,
  buildOptionsSec: [90, 180, 300],
  defaultBuildSec: 180,
  /** How long one drawing is on screen if not everyone votes. */
  voteMs: 20_000,
  /** Once every vote is in, the drawing stays up this long so a last pick can be seen (and changed). */
  voteSettleMs: 1_200,
  /** Strokes sent as the clock ran out are still accepted for this long. */
  buildGraceMs: 1_000,
  minPainters: 2,
  /** A safety bound on stored canvases, far above a group of friends. */
  maxPainters: 100,
} as const

export const RATINGS = ['Scribble', 'Meh', 'Nice', 'Great', 'Masterpiece'] as const

export type BattlePhase = 'lobby' | 'building' | 'voting' | 'results'
export interface Painter { name: string; cells: Uint8Array; done: boolean }
export interface Player { userId: string; name: string }

export interface BattleState {
  roomId: string
  phase: BattlePhase
  /** Counts battles in this room; messages carry it so a late one cannot touch the next battle. */
  round: number
  theme: string
  recentThemes: string[]
  buildSec: number
  endsAt: number | null
  painters: Record<string, Painter>
  /** Painter ids in the order their drawings are shown. */
  ballot: string[]
  ballotIndex: number
  /** votes[artist][voter] = 1..RATINGS.length */
  votes: Record<string, Record<string, number>>
  emptySince: number | null
  closed: boolean
}

export type BattleRejection = 'not_host' | 'need_players' | 'not_now' | 'own_drawing' | 'bad_input'

export function newBattle(roomId: string, now: number): BattleState {
  return { roomId, phase: 'lobby', round: 0, theme: '', recentThemes: [], buildSec: BATTLE.defaultBuildSec, endsAt: null, painters: {}, ballot: [], ballotIndex: 0, votes: {}, emptySince: now, closed: false }
}

const blankCanvas = () => new Uint8Array(BATTLE.width * BATTLE.height)
const isBlank = (cells: Uint8Array) => cells.every(color => color === 0)

/** A player is in the room: someone who arrives mid-build gets a canvas and the time that is left. */
export function join(state: BattleState, player: Player): BattleState {
  const occupied = state.emptySince === null ? state : { ...state, emptySince: null }
  if (state.phase !== 'building' || state.painters[player.userId] || Object.keys(state.painters).length >= BATTLE.maxPainters) return occupied
  return { ...occupied, painters: { ...state.painters, [player.userId]: { name: player.name, cells: blankCanvas(), done: false } } }
}

/** The host starts; if the host is away, anyone connected may (same rule as co-op party). */
export function startRejection(state: BattleState, userId: string, hostId: string, connected: readonly Player[]): BattleRejection | null {
  if (userId !== hostId && connected.some(player => player.userId === hostId)) return 'not_host'
  if (state.phase !== 'lobby' && state.phase !== 'results') return 'not_now'
  if (connected.length < BATTLE.minPainters) return 'need_players'
  return null
}

export function startBattle(state: BattleState, connected: readonly Player[], buildSec: number, now: number, rng: () => number): BattleState {
  const theme = pickTheme(rng, state.recentThemes)
  const painters: Record<string, Painter> = {}
  for (const player of connected.slice(0, BATTLE.maxPainters)) painters[player.userId] = { name: player.name, cells: blankCanvas(), done: false }
  const seconds = (BATTLE.buildOptionsSec as readonly number[]).includes(buildSec) ? buildSec : BATTLE.defaultBuildSec
  return {
    ...state, phase: 'building', round: state.round + 1, theme, recentThemes: [...state.recentThemes, theme].slice(-RECENT_THEMES),
    buildSec: seconds, endsAt: now + seconds * 1000, painters, ballot: [], ballotIndex: 0, votes: {}, emptySince: null,
  }
}

/** A canvas has one writer, so the client sends all of it: paint, erase, fill and undo need no separate messages. */
export function setCanvas(state: BattleState, userId: string, round: number, encoded: string): BattleState {
  const painter = state.painters[userId]
  if (state.phase !== 'building' || round !== state.round || !painter) return state
  let cells: Uint8Array
  try {
    cells = decodeCells(encoded, BATTLE.width * BATTLE.height)
  } catch {
    return state
  }
  if (cells.some(color => color > MAX_COLOR)) return state
  return { ...state, painters: { ...state.painters, [userId]: { ...painter, cells } } }
}

/** "I'm done": once every connected painter says so, voting starts without waiting for the clock. */
export function setDone(state: BattleState, userId: string, round: number, done: boolean, connected: readonly Player[], now: number, rng: () => number): BattleState {
  const painter = state.painters[userId]
  if (state.phase !== 'building' || round !== state.round || !painter || painter.done === done) return state
  const next = { ...state, painters: { ...state.painters, [userId]: { ...painter, done } } }
  const waiting = connected.some(player => next.painters[player.userId] && !next.painters[player.userId]!.done)
  return done && !waiting ? startVoting(next, now, rng) : next
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/** Blank canvases are left out: there is nothing to rate. */
export function startVoting(state: BattleState, now: number, rng: () => number): BattleState {
  const ballot = shuffle(Object.keys(state.painters).filter(id => !isBlank(state.painters[id]!.cells)), rng)
  if (ballot.length === 0) return { ...state, phase: 'results', endsAt: null, ballot, ballotIndex: 0, votes: {} }
  return { ...state, phase: 'voting', endsAt: now + BATTLE.voteMs, ballot, ballotIndex: 0, votes: {} }
}

/** Who may rate the drawing on screen: everyone here except whoever painted it. */
export function eligibleVoters(state: BattleState, connected: readonly Player[]): string[] {
  const artist = state.ballot[state.ballotIndex]
  return connected.map(player => player.userId).filter(id => id !== artist)
}

export function vote(state: BattleState, voterId: string, round: number, index: number, rating: number, connected: readonly Player[], now: number): BattleState {
  if (state.phase !== 'voting' || round !== state.round || index !== state.ballotIndex) return state
  const artist = state.ballot[index]!
  if (artist === voterId || !Number.isInteger(rating) || rating < 1 || rating > RATINGS.length) return state
  const votes = { ...state.votes, [artist]: { ...state.votes[artist], [voterId]: rating } }
  const everyone = eligibleVoters(state, connected).every(id => votes[artist]![id] !== undefined)
  return { ...state, votes, endsAt: everyone && state.endsAt !== null ? Math.min(state.endsAt, now + BATTLE.voteSettleMs) : state.endsAt }
}

export function nextEntry(state: BattleState, now: number): BattleState {
  if (state.phase !== 'voting') return state
  if (state.ballotIndex + 1 >= state.ballot.length) return { ...state, phase: 'results', endsAt: null }
  return { ...state, ballotIndex: state.ballotIndex + 1, endsAt: now + BATTLE.voteMs }
}

/** Everything the clock alone decides. */
export function advance(state: BattleState, now: number, connected: number, rng: () => number): BattleState {
  if (state.closed) return state
  if (state.phase === 'building' && state.endsAt !== null && now >= state.endsAt + BATTLE.buildGraceMs) return startVoting(state, now, rng)
  if (state.phase === 'voting' && state.endsAt !== null && now >= state.endsAt) return nextEntry(state, now)
  if (connected > 0) return state.emptySince === null ? state : { ...state, emptySince: null }
  if (state.emptySince === null) return { ...state, emptySince: now }
  // A battle under way runs out its clocks first; an idle empty room is then packed up.
  const idle = state.phase === 'lobby' || state.phase === 'results'
  return idle && now - state.emptySince >= ROOMS.closeAfterEmptyMs ? { ...state, closed: true } : state
}

export function nextAlarmAt(state: BattleState, now: number): number | null {
  if (state.closed) return null
  if (state.endsAt !== null && (state.phase === 'building' || state.phase === 'voting')) {
    return Math.max(now, state.endsAt + (state.phase === 'building' ? BATTLE.buildGraceMs : 0))
  }
  return state.emptySince === null ? null : Math.max(now, state.emptySince + ROOMS.closeAfterEmptyMs)
}

export interface Standing {
  userId: string
  name: string
  cells: Uint8Array
  /** Null when nobody rated it. */
  average: number | null
  votes: number
  place: number
}

/** Best average first. Equal averages share a place; an unrated drawing comes last. */
export function standings(state: BattleState): Standing[] {
  const rows = state.ballot.map(userId => {
    const ratings = Object.values(state.votes[userId] ?? {})
    const painter = state.painters[userId]!
    return { userId, name: painter.name, cells: painter.cells, votes: ratings.length, average: ratings.length ? ratings.reduce((sum, value) => sum + value, 0) / ratings.length : null }
  }).sort((left, right) => (right.average ?? 0) - (left.average ?? 0) || right.votes - left.votes)
  let place = 0
  return rows.map((row, index) => {
    if (index === 0 || row.average !== rows[index - 1]!.average) place = index + 1
    return { ...row, place }
  })
}

export function serializeBattle(state: BattleState): string {
  const painters = Object.fromEntries(Object.entries(state.painters).map(([id, painter]) => [id, { ...painter, cells: encodeCells(painter.cells) }]))
  return JSON.stringify({ ...state, painters })
}

export function deserializeBattle(json: string): BattleState {
  const saved = JSON.parse(json) as Omit<BattleState, 'painters'> & { painters: Record<string, { name: string; cells: string; done: boolean }> }
  const painters = Object.fromEntries(Object.entries(saved.painters).map(([id, painter]) => [id, { ...painter, cells: decodeCells(painter.cells, BATTLE.width * BATTLE.height) }]))
  return { ...saved, painters }
}
