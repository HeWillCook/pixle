/** Messages between a build battle room and its players. */
import { encodeCells } from '../grid'
import { eligibleVoters, standings, type BattlePhase, type BattleRejection, type BattleState, type Player } from './logic'

export type BattleClientMsg =
  | { t: 'start'; buildSec: number }
  | { t: 'canvas'; round: number; cells: string }
  | { t: 'done'; round: number; done: boolean }
  | { t: 'vote'; round: number; index: number; rating: number }
  /** Host only: end the build, or move past the drawing on screen. `index` stops a double click skipping two. */
  | { t: 'skip'; round: number; phase: 'building' | 'voting'; index: number }

/**
 * What one viewer is allowed to see. Canvases are private while building, and a drawing on the ballot
 * carries no name until the results.
 */
export interface BattleView {
  phase: BattlePhase
  round: number
  theme: string
  buildSec: number
  endsAt: number | null
  /** The room's clock, so a browser with a wrong clock still counts down correctly. */
  now: number
  roster: { userId: string; name: string; done: boolean }[]
  watching: number
  you: { userId: string | null; painting: boolean; done: boolean }
  ballot: { index: number; total: number; cells: string; yours: boolean; yourVote: number | null; voted: number; voters: number } | null
  results: { userId: string; name: string; cells: string; average: number | null; votes: number; place: number }[] | null
}

export type BattleServerMsg =
  | { t: 'state'; view: BattleView }
  /** Your own canvas: on connect, at the start of a battle, and when another of your tabs painted. */
  | { t: 'canvas'; round: number; cells: string }
  | { t: 'reject'; reason: BattleRejection | 'not_signed_in' }
  | { t: 'closed' }

export function viewFor(state: BattleState, userId: string | null, connected: readonly Player[], watching: number, now: number): BattleView {
  const painter = userId ? state.painters[userId] : undefined
  const artist = state.phase === 'voting' ? state.ballot[state.ballotIndex] : undefined
  const voters = artist ? eligibleVoters(state, connected) : []
  return {
    phase: state.phase, round: state.round, theme: state.theme, buildSec: state.buildSec, endsAt: state.endsAt, now,
    roster: connected.map(player => ({ ...player, done: state.phase === 'building' && Boolean(state.painters[player.userId]?.done) })),
    watching,
    you: { userId, painting: state.phase === 'building' && Boolean(painter), done: Boolean(painter?.done) },
    ballot: artist
      ? {
          index: state.ballotIndex, total: state.ballot.length, cells: encodeCells(state.painters[artist]!.cells),
          yours: artist === userId,
          yourVote: userId ? state.votes[artist]?.[userId] ?? null : null,
          voted: voters.filter(id => state.votes[artist]?.[id] !== undefined).length,
          voters: voters.length,
        }
      : null,
    results: state.phase === 'results' ? standings(state).map(row => ({ ...row, cells: encodeCells(row.cells) })) : null,
  }
}

const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function parseBattleClientMsg(raw: string): BattleClientMsg | null {
  if (raw.length > 4096) return null
  let value: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    value = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const { t, round, index, rating, done, cells, phase, buildSec } = value
  if (t === 'start') return integer(buildSec) ? { t, buildSec } : null
  if (!integer(round)) return null
  if (t === 'canvas') return typeof cells === 'string' ? { t, round, cells } : null
  if (t === 'done') return typeof done === 'boolean' ? { t, round, done } : null
  if (t === 'vote') return integer(index) && integer(rating) ? { t, round, index, rating } : null
  if (t === 'skip') return integer(index) && (phase === 'building' || phase === 'voting') ? { t, round, phase, index } : null
  return null
}

export function parseBattleServerMsg(raw: string): BattleServerMsg | null {
  try {
    const value = JSON.parse(raw) as BattleServerMsg
    return value && (value.t === 'state' || value.t === 'canvas' || value.t === 'reject' || value.t === 'closed') ? value : null
  } catch {
    return null
  }
}
