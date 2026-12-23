import { describe, expect, it } from 'vitest'
import { encodeCells } from '../grid'
import { ROOMS } from '../config'
import {
  advance, BATTLE, deserializeBattle, join, newBattle, nextAlarmAt, serializeBattle, setCanvas, setDone,
  standings, startBattle, startRejection, vote, type BattleState, type Player,
} from './logic'
import { parseBattleClientMsg, viewFor } from './protocol'
import { BATTLE_THEMES, pickTheme } from './themes'

const players: Player[] = ['ana', 'bo', 'cy'].map(id => ({ userId: id, name: id.toUpperCase() }))
const rng = () => 0.5

function painting(color: number): string {
  const cells = new Uint8Array(BATTLE.width * BATTLE.height)
  cells[0] = color
  return encodeCells(cells)
}

/** Everyone painted something; the clock is at 2000. */
function building(who: Player[] = players): BattleState {
  let state = startBattle(newBattle('room', 0), who, 90, 1000, rng)
  who.forEach((player, index) => { state = setCanvas(state, player.userId, state.round, painting(index + 1)) })
  return state
}

/** Every connected painter is done, so the vote is open. */
function voting(who: Player[] = players): BattleState {
  return who.reduce((state, player) => setDone(state, player.userId, state.round, true, who, 2000, rng), building(who))
}

/** Rates every drawing as the clock moves it on; `score(artist)` decides the rating each voter gives. */
function playOut(state: BattleState, score: (artist: string, voter: string) => number): BattleState {
  let now = 2000
  while (state.phase === 'voting') {
    const artist = state.ballot[state.ballotIndex]!
    for (const player of players) state = vote(state, player.userId, state.round, state.ballotIndex, score(artist, player.userId), players, now)
    now = state.endsAt!
    state = advance(state, now, players.length, rng)
  }
  return state
}

describe('starting a battle', () => {
  it('needs two painters and the host, unless the host has left', () => {
    const lobby = newBattle('room', 0)
    expect(startRejection(lobby, 'ana', 'ana', players.slice(0, 1))).toBe('need_players')
    expect(startRejection(lobby, 'bo', 'ana', players)).toBe('not_host')
    expect(startRejection(lobby, 'bo', 'ana', players.slice(1))).toBeNull()
    expect(startRejection(building(), 'ana', 'ana', players)).toBe('not_now')
  })

  it('gives every connected player a blank canvas and one of the offered times', () => {
    const state = startBattle(newBattle('room', 0), players, 7, 1000, rng)
    expect(state).toMatchObject({ phase: 'building', round: 1, buildSec: BATTLE.defaultBuildSec, endsAt: 1000 + BATTLE.defaultBuildSec * 1000 })
    expect(Object.keys(state.painters)).toEqual(['ana', 'bo', 'cy'])
    expect(BATTLE_THEMES).toContain(state.theme)
  })

  it('does not repeat a recent theme', () => {
    expect(pickTheme(() => 0, [BATTLE_THEMES[0]!])).toBe(BATTLE_THEMES[1])
  })

  it('lets a late arrival paint for the time left, but not join a vote', () => {
    const late = { userId: 'dee', name: 'DEE' }
    expect(join(building(), late).painters.dee).toBeDefined()
    expect(join(voting(), late).painters.dee).toBeUndefined()
  })
})

describe('painting', () => {
  it('accepts only your own canvas, for this battle, in the palette, while building', () => {
    const state = building()
    expect(setCanvas(state, 'stranger', state.round, painting(2))).toBe(state)
    expect(setCanvas(state, 'ana', state.round + 1, painting(2))).toBe(state)
    expect(setCanvas(state, 'ana', state.round, painting(200))).toBe(state)
    expect(setCanvas(state, 'ana', state.round, 'short')).toBe(state)
    const vote = voting()
    expect(setCanvas(vote, 'ana', vote.round, painting(2))).toBe(vote)
  })

  it('still takes strokes just after the clock, then opens the vote', () => {
    const state = building()
    const end = state.endsAt!
    expect(advance(state, end + BATTLE.buildGraceMs - 1, 3, rng)).toBe(state)
    expect(setCanvas(state, 'ana', state.round, painting(5)).painters.ana!.cells[0]).toBe(5)
    expect(advance(state, end + BATTLE.buildGraceMs, 3, rng).phase).toBe('voting')
    expect(nextAlarmAt(state, 1000)).toBe(end + BATTLE.buildGraceMs)
  })

  it('opens the vote early only when every connected painter is done', () => {
    let state = setDone(building(), 'ana', 1, true, players, 2000, rng)
    expect(state.phase).toBe('building')
    state = setDone(state, 'bo', 1, true, players.slice(0, 2), 2000, rng)
    expect(state.phase).toBe('voting')
    expect([...state.ballot].sort()).toEqual(['ana', 'bo', 'cy'])
  })

  it('leaves blank canvases off the ballot, and skips straight to results when all are blank', () => {
    const blank = startBattle(newBattle('room', 0), players, 90, 0, rng)
    const one = setCanvas(blank, 'bo', blank.round, painting(3))
    expect(advance(one, one.endsAt! + BATTLE.buildGraceMs, 3, rng).ballot).toEqual(['bo'])
    expect(advance(blank, blank.endsAt! + BATTLE.buildGraceMs, 3, rng)).toMatchObject({ phase: 'results', endsAt: null })
  })
})

describe('voting', () => {
  it('refuses your own drawing, a stale drawing and an out-of-range rating', () => {
    const state = voting()
    const artist = state.ballot[0]!
    const other = players.find(player => player.userId !== artist)!.userId
    expect(vote(state, artist, state.round, 0, 5, players, 2000)).toBe(state)
    expect(vote(state, other, state.round, 1, 5, players, 2000)).toBe(state)
    expect(vote(state, other, state.round, 0, 6, players, 2000)).toBe(state)
    expect(vote(state, other, state.round, 0, 2.5, players, 2000)).toBe(state)
  })

  it('moves on shortly after the last vote, and lets a vote be changed until then', () => {
    const state = voting()
    const [first, second] = players.filter(player => player.userId !== state.ballot[0]).map(player => player.userId)
    const one = vote(state, first!, state.round, 0, 2, players, 3000)
    expect(one.endsAt).toBe(state.endsAt)
    const both = vote(one, second!, state.round, 0, 4, players, 3000)
    expect(both.endsAt).toBe(3000 + BATTLE.voteSettleMs)
    const changed = vote(both, first!, state.round, 0, 5, players, 3100)
    expect(changed.votes[state.ballot[0]!]![first!]).toBe(5)
    expect(changed.endsAt).toBe(both.endsAt)
  })

  it('moves on by itself when someone never votes', () => {
    const state = voting()
    expect(advance(state, state.endsAt!, 3, rng)).toMatchObject({ phase: 'voting', ballotIndex: 1, endsAt: state.endsAt! + BATTLE.voteMs })
  })

  it('ranks by average, shares a place on a tie and counts only others', () => {
    const scores: Record<string, number> = { ana: 4, bo: 4, cy: 2 }
    const done = playOut(voting(), artist => scores[artist]!)
    expect(done.phase).toBe('results')
    expect(standings(done).map(row => [row.average, row.votes, row.place])).toEqual([[4, 2, 1], [4, 2, 1], [2, 2, 3]])
  })

  it('starts the next battle clean', () => {
    const done = playOut(voting(), () => 3)
    expect(startRejection(done, 'ana', 'ana', players)).toBeNull()
    const next = startBattle(done, players, 90, 9000, rng)
    expect(next).toMatchObject({ round: 2, ballot: [], votes: {} })
    expect(next.theme).not.toBe(done.theme)
  })
})

describe('what each player is sent', () => {
  it('never includes another canvas while building', () => {
    const view = viewFor(building(), 'ana', players, 0, 2000)
    expect(view).toMatchObject({ ballot: null, results: null })
    expect(JSON.stringify(view)).not.toContain(painting(2))
  })

  it('shows one unsigned drawing at a time while voting', () => {
    const state = voting()
    const artist = state.ballot[0]!
    const viewer = players.find(player => player.userId !== artist)!.userId
    const view = viewFor(state, viewer, players, 0, 2000)
    expect(view.ballot).toMatchObject({ index: 0, total: 3, yours: false, voters: 2 })
    expect(Object.keys(view.ballot!)).not.toContain('userId')
    expect(view.results).toBeNull()
    expect(view.roster.every(row => !row.done)).toBe(true)
    expect(viewFor(state, artist, players, 0, 2000).ballot!.yours).toBe(true)
  })
})

describe('the empty room and saved state', () => {
  it('runs a live battle to its results, then closes after the idle window', () => {
    let state = building()
    let now = state.endsAt! + BATTLE.buildGraceMs
    state = advance(state, now, 0, rng)
    while (state.phase === 'voting') state = advance(state, now = state.endsAt!, 0, rng)
    state = advance(state, now, 0, rng)
    expect(state.closed).toBe(false)
    expect(advance(state, state.emptySince! + ROOMS.closeAfterEmptyMs, 0, rng).closed).toBe(true)
  })

  it('round-trips through storage', () => {
    const state = voting()
    expect(deserializeBattle(serializeBattle(state))).toEqual(state)
  })

  it('parses only well-formed messages', () => {
    expect(parseBattleClientMsg('{"t":"vote","round":1,"index":0,"rating":5}')).not.toBeNull()
    for (const bad of ['nope', '{}', '{"t":"vote","round":1,"rating":5}', '{"t":"canvas","round":1}', `{"t":"canvas","round":1,"cells":"${'A'.repeat(5000)}"}`]) {
      expect(parseBattleClientMsg(bad)).toBeNull()
    }
  })
})
