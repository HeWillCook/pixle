/**
 * One build battle room. The rules are in `game/battle/logic.ts`; this class owns the sockets, the
 * clock (a Durable Object alarm) and the saved state, and sends each player only their own view.
 * Nothing here calls an AI model or any paid integration.
 */
import { isAnonymousUserId } from 'deepspace'
import { BaseRoom } from 'deepspace/worker'
import type { UserAttachment } from 'deepspace/worker'
import type { Env } from '../../worker.js'
import { encodeCells } from '../game/grid'
import {
  advance, deserializeBattle, join, newBattle, nextAlarmAt, nextEntry, serializeBattle, setCanvas, setDone,
  startBattle, startRejection, startVoting, vote, type BattleState, type Player,
} from '../game/battle/logic'
import { parseBattleClientMsg, viewFor, type BattleClientMsg, type BattleServerMsg } from '../game/battle/protocol'
import { createServerTools } from './server-tools'
import { getUsername } from './usernames'
import type { RoomData } from './rooms'

/** Strokes arrive a few times a second from every painter; they share one durable write per window. */
const CANVAS_PERSIST_COALESCE_MS = 250

const roomStatus: Record<BattleState['phase'], RoomData['status']> = { lobby: 'lobby', building: 'playing', voting: 'playing', results: 'intermission' }

export class BattleRoom extends BaseRoom<Env> {
  private battle: BattleState | null = null
  private hostUserId = ''
  private connectingSpectator = false
  private statusWrite: Promise<void> = Promise.resolve()
  private lastStatus = ''
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  /** When each player first connected (memory only), so the roster keeps join order. */
  private joinedAt = new Map<string, number>()

  constructor(state: DurableObjectState, env: Env) {
    super(state, env)
    this.sql.exec('CREATE TABLE IF NOT EXISTS battle_state (id INTEGER PRIMARY KEY CHECK (id = 1), host_id TEXT NOT NULL, state TEXT NOT NULL)')
    const saved = this.sql.exec<{ host_id: string; state: string }>('SELECT host_id, state FROM battle_state WHERE id = 1').toArray()[0]
    if (saved) {
      this.hostUserId = saved.host_id
      this.battle = deserializeBattle(saved.state)
      void this.state.blockConcurrencyWhile(() => this.armAlarm())
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const closing = request.method === 'POST' && new URL(request.url).pathname === '/close'
    const upgrading = request.headers.get('Upgrade') === 'websocket'
    if ((upgrading || closing) && !this.battle) {
      const roomId = request.headers.get('X-Room-Id')
      const hostId = request.headers.get('X-Room-Host')
      if (!roomId || hostId === null) return new Response('Missing room configuration', { status: 400 })
      this.hostUserId = hostId
      this.battle = newBattle(roomId, Date.now())
      this.persist()
    }
    if (closing) {
      if (!this.hostUserId || request.headers.get('X-Room-Host') !== this.hostUserId || request.headers.get('X-Room-Id') !== this.battle!.roomId) return new Response('Forbidden', { status: 403 })
      await this.commit({ ...this.battle!, closed: true, endsAt: null })
      return new Response(null, { status: 204 })
    }
    if (upgrading) {
      if (this.battle!.closed) return new Response('Room closed', { status: 410 })
      this.connectingSpectator = request.headers.get('X-Room-Spectate') === 'true'
      try {
        return await super.fetch(request)
      } finally {
        this.connectingSpectator = false
      }
    }
    return super.fetch(request)
  }

  override async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (typeof message !== 'string' || !parseBattleClientMsg(message)) return
    await super.webSocketMessage(ws, message)
  }

  protected override async onConnect(ws: WebSocket, user: UserAttachment): Promise<UserAttachment | void> {
    const spectate = Boolean(user.spectate) || this.connectingSpectator
    this.connectingSpectator = false
    const username = user.userId && !isAnonymousUserId(user.userId) ? await getUsername(this.env, user.userId) : null
    const attachment: UserAttachment = { ...user, ...(username ? { userName: username } : {}), ...(spectate ? { spectate: true } : {}) }
    ws.serializeAttachment(attachment)
    if (!this.battle || this.battle.closed) {
      this.send(ws, { t: 'closed' })
      ws.close(4001, 'Room closed by host')
      return attachment
    }
    const userId = this.userIdOf(ws)
    let next = this.settle(this.battle)
    if (userId) next = join(next, { userId, name: attachment.userName || 'Painter' })
    await this.commit(next)
    this.sendView(ws)
    this.sendCanvas(ws)
    this.broadcastViews(ws)
    await this.writeStatus()
    return attachment
  }

  protected override async onMessage(ws: WebSocket, _user: UserAttachment, message: { type: string; [key: string]: unknown }): Promise<void> {
    const command = parseBattleClientMsg(JSON.stringify(message))
    if (!command || !this.battle || this.battle.closed) return
    const userId = this.userIdOf(ws)
    if (!userId) {
      this.send(ws, { t: 'reject', reason: 'not_signed_in' })
      return
    }
    await this.commit(this.settle(this.battle))
    await this.apply(ws, userId, command)
  }

  protected override async onDisconnect(ws: WebSocket): Promise<void> {
    try { ws.close(1000, 'Disconnected') } catch {}
    if (!this.battle || this.battle.closed || this.getAttachment(ws)?.spectate) return
    await this.commit(this.settle(this.battle, ws))
    this.broadcastViews(ws)
    await this.writeStatus(ws)
    await this.armAlarm()
  }

  protected override async onAlarm(): Promise<void> {
    if (!this.battle || this.battle.closed) return
    await this.commit(this.settle(this.battle))
    await this.armAlarm()
  }

  private async apply(ws: WebSocket, userId: string, command: BattleClientMsg): Promise<void> {
    const state = this.battle!
    const now = Date.now()
    const players = this.players()
    switch (command.t) {
      case 'start': {
        const reason = startRejection(state, userId, this.hostUserId, players)
        if (reason) this.send(ws, { t: 'reject', reason })
        else await this.commit(startBattle(state, players, command.buildSec, now, Math.random))
        return
      }
      case 'canvas': {
        const next = setCanvas(state, userId, command.round, command.cells)
        if (next === state) return
        this.battle = next
        this.persistSoon()
        for (const other of this.liveSockets(ws)) if (this.userIdOf(other) === userId) this.sendCanvas(other)
        return
      }
      case 'done':
        await this.commit(setDone(state, userId, command.round, command.done, players, now, Math.random))
        return
      case 'vote':
        await this.commit(vote(state, userId, command.round, command.index, command.rating, players, now))
        return
      case 'skip': {
        if (userId !== this.hostUserId) {
          this.send(ws, { t: 'reject', reason: 'not_host' })
          return
        }
        if (command.round !== state.round || command.phase !== state.phase || command.index !== state.ballotIndex) return
        await this.commit(state.phase === 'building' ? startVoting(state, now, Math.random) : nextEntry(state, now))
      }
    }
  }

  private settle(state: BattleState, leaving?: WebSocket): BattleState {
    return advance(state, Date.now(), this.players(leaving).length, Math.random)
  }

  /** Saves a change and tells everyone about it. A no-op when the rules returned the same state. */
  private async commit(next: BattleState): Promise<void> {
    const previous = this.battle
    if (next === previous) return
    this.battle = next
    this.persist()
    if (next.closed) {
      for (const ws of this.liveSockets()) {
        this.send(ws, { t: 'closed' })
        try { ws.close(4001, 'Room closed by host') } catch {}
      }
      await this.state.storage.deleteAlarm()
      await this.writeStatus()
      return
    }
    const newRound = previous?.round !== next.round
    for (const ws of this.liveSockets()) {
      if (newRound) this.sendCanvas(ws)
      this.sendView(ws)
    }
    if (previous?.phase !== next.phase) await this.writeStatus()
    await this.armAlarm()
  }

  /** Keeps the lobby list's row current. Writes are chained so an older one cannot land last. */
  private async writeStatus(leaving?: WebSocket): Promise<void> {
    const state = this.battle!
    const status: RoomData['status'] = state.closed ? 'closed' : roomStatus[state.phase]
    const playerCount = state.closed ? 0 : this.players(leaving).length
    const key = `${status}:${playerCount}:${state.round}`
    if (key === this.lastStatus) return
    this.lastStatus = key
    this.statusWrite = this.statusWrite.then(async () => {
      const result = await createServerTools(this.env).update('rooms', state.roomId, { status, playerCount, lastActiveAt: Date.now(), currentRoundId: String(state.round) })
      if (!result.success) throw new Error('Room status write failed')
    }).catch(() => { console.warn('[BattleRoom] Room status write failed') })
    await this.statusWrite
  }

  private liveSockets(exclude?: WebSocket): WebSocket[] {
    return this.getWebSockets().filter(ws => ws !== exclude && ws.readyState === WebSocket.OPEN)
  }

  private userIdOf(ws: WebSocket): string | null {
    const user = this.getAttachment(ws)
    return !user?.spectate && user?.userId && !isAnonymousUserId(user.userId) ? user.userId : null
  }

  /** Signed-in players in join order, one entry each however many tabs they have open. */
  private players(exclude?: WebSocket): Player[] {
    const players = new Map<string, Player>()
    for (const ws of this.liveSockets(exclude)) {
      const userId = this.userIdOf(ws)
      if (!userId) continue
      if (!this.joinedAt.has(userId)) this.joinedAt.set(userId, Date.now())
      players.set(userId, { userId, name: this.getAttachment(ws)?.userName || 'Painter' })
    }
    return [...players.values()].sort((left, right) => (this.joinedAt.get(left.userId) ?? 0) - (this.joinedAt.get(right.userId) ?? 0))
  }

  private send(ws: WebSocket, message: BattleServerMsg): void {
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
    } catch {}
  }

  private sendView(ws: WebSocket, leaving?: WebSocket): void {
    const watching = this.liveSockets(leaving).filter(socket => !this.getAttachment(socket)?.spectate && !this.userIdOf(socket)).length
    this.send(ws, { t: 'state', view: viewFor(this.battle!, this.userIdOf(ws), this.players(leaving), watching, Date.now()) })
  }

  /** Everyone but `changed`, which has either just been sent its view or has just left. */
  private broadcastViews(changed: WebSocket): void {
    const leaving = changed.readyState === WebSocket.OPEN ? undefined : changed
    for (const ws of this.liveSockets(changed)) this.sendView(ws, leaving)
  }

  private sendCanvas(ws: WebSocket): void {
    const userId = this.userIdOf(ws)
    const painter = userId ? this.battle!.painters[userId] : undefined
    if (painter) this.send(ws, { t: 'canvas', round: this.battle!.round, cells: encodeCells(painter.cells) })
  }

  private persist(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (this.battle) this.sql.exec('INSERT OR REPLACE INTO battle_state (id, host_id, state) VALUES (1, ?, ?)', this.hostUserId, serializeBattle(this.battle))
  }

  private persistSoon(): void {
    if (this.persistTimer !== null) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      try { this.persist() } catch { console.warn('[BattleRoom] Canvas write failed; the next change rewrites it') }
    }, CANVAS_PERSIST_COALESCE_MS)
  }

  private async armAlarm(): Promise<void> {
    const at = this.battle ? nextAlarmAt(this.battle, Date.now()) : null
    try {
      if (at === null) await this.state.storage.deleteAlarm()
      else await this.state.storage.setAlarm(at)
    } catch {
      console.warn('[BattleRoom] Alarm scheduling failed')
    }
  }
}
