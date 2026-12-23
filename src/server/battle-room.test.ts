import { afterEach, describe, expect, it, vi } from 'vitest'
import { BaseRoom } from 'deepspace/worker'
import type { Env } from '../../worker.js'
import { BATTLE } from '../game/battle/logic'
import type { BattleServerMsg, BattleView } from '../game/battle/protocol'
import { encodeCells } from '../game/grid'
import { BattleRoom } from './battle-room'
import { memoryTools } from './room-test-tools'

const { recordTools } = vi.hoisted(() => ({ recordTools: vi.fn() }))
vi.mock('./server-tools', () => ({ createServerTools: () => recordTools() }))
vi.mock('./usernames', () => ({ getUsername: async () => null }))

type Database = {
  exec(query: string): void
  prepare(query: string): { all(...values: (string | number | null)[]): unknown[] }
  close(): void
}
const sqliteModule = 'node:sqlite'
const { DatabaseSync } = await import(sqliteModule) as { DatabaseSync: new (filename: string) => Database }

class TestBattleRoom extends BattleRoom {
  connect(ws: WebSocket) { return this.onConnect(ws, ws.deserializeAttachment()) }
  command(ws: WebSocket, command: Record<string, unknown>) { return this.onMessage(ws, ws.deserializeAttachment(), { type: 'test', ...command }) }
  tick() { return this.onAlarm() }
}

function harness() {
  vi.stubGlobal('WebSocketRequestResponsePair', class {})
  const memory = memoryTools()
  recordTools.mockReturnValue(memory.tools)
  const database = new DatabaseSync(':memory:')
  const sockets: WebSocket[] = []
  const durable = {
    storage: {
      sql: { exec: (query: string, ...values: (string | number | null)[]) => {
        const rows = database.prepare(query).all(...values)
        return { toArray: () => rows }
      } },
      setAlarm: vi.fn(async () => {}), deleteAlarm: vi.fn(async () => {}),
    },
    getWebSockets: () => sockets,
    setWebSocketAutoResponse: vi.fn(),
    blockConcurrencyWhile: async (callback: () => Promise<unknown>) => callback(),
  }
  const makeRoom = () => new TestBattleRoom(durable as unknown as DurableObjectState, {} as Env)
  const socket = (userId: string) => {
    let attachment = { userId, userName: userId, userEmail: '' }
    const send = vi.fn()
    const connection = {
      readyState: WebSocket.OPEN as number, send,
      close: vi.fn(() => { connection.readyState = WebSocket.CLOSED }),
      serializeAttachment: vi.fn(value => { attachment = value }),
      deserializeAttachment: () => attachment,
    }
    const ws = connection as unknown as WebSocket
    const messages = () => send.mock.calls.map(([raw]) => JSON.parse(raw) as BattleServerMsg)
    const view = () => messages().flatMap(message => (message.t === 'state' ? [message.view] : [])).at(-1) as BattleView
    return { ws, send, messages, view }
  }
  // Open the room through the trusted headers, as the route does.
  const open = async () => {
    vi.spyOn(BaseRoom.prototype, 'fetch').mockResolvedValue(new Response('upgraded'))
    const room = makeRoom()
    await room.fetch(new Request('https://room/ws', { headers: { Upgrade: 'websocket', 'X-Room-Id': 'record-id', 'X-Room-Host': 'host' } }))
    return room
  }
  const connect = async (room: TestBattleRoom, userId: string) => {
    const client = socket(userId)
    sockets.push(client.ws)
    await room.connect(client.ws)
    return client
  }
  return { ...memory, database, durable, makeRoom, open, connect }
}

function painting(color: number): string {
  const cells = new Uint8Array(BATTLE.width * BATTLE.height)
  cells[0] = color
  return encodeCells(cells)
}

describe('BattleRoom', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('plays a battle from lobby to results, keeping canvases private until the vote', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const test = harness()
    const room = await test.open()
    const host = await test.connect(room, 'host')
    const guest = await test.connect(room, 'guest')
    expect(host.view()).toMatchObject({ phase: 'lobby', roster: [{ userId: 'host' }, { userId: 'guest' }] })

    await room.command(guest.ws, { t: 'start', buildSec: 90 })
    expect(guest.messages().at(-1)).toEqual({ t: 'reject', reason: 'not_host' })
    await room.command(host.ws, { t: 'start', buildSec: 90 })
    expect(host.view()).toMatchObject({ phase: 'building', endsAt: 100_000, you: { painting: true } })

    guest.send.mockClear()
    await room.command(host.ws, { t: 'canvas', round: 1, cells: painting(4) })
    await room.command(guest.ws, { t: 'canvas', round: 1, cells: painting(6) })
    expect(JSON.stringify(guest.messages())).not.toContain(painting(4))

    await room.command(host.ws, { t: 'done', round: 1, done: true })
    await room.command(guest.ws, { t: 'done', round: 1, done: true })
    expect(host.view().phase).toBe('voting')

    while (host.view().phase === 'voting') {
      const { index, yours } = host.view().ballot!
      await room.command((yours ? guest : host).ws, { t: 'vote', round: 1, index, rating: yours ? 2 : 5 })
      await vi.advanceTimersByTimeAsync(BATTLE.voteSettleMs)
      await room.tick()
    }
    expect(host.view().results!.map(row => [row.userId, row.average, row.place])).toEqual([['guest', 5, 1], ['host', 2, 2]])
    expect(test.rows('rooms').get('record-id')).toMatchObject({ status: 'intermission', playerCount: 2 })
    test.database.close()
  })

  it('keeps canvases through a reload and a Durable Object restart', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const test = harness()
    const room = await test.open()
    const host = await test.connect(room, 'host')
    await test.connect(room, 'guest')
    await room.command(host.ws, { t: 'start', buildSec: 90 })
    await room.command(host.ws, { t: 'canvas', round: 1, cells: painting(7) })
    await vi.advanceTimersByTimeAsync(300)

    const restored = test.makeRoom()
    const again = await test.connect(restored, 'host')
    expect(again.messages().filter(message => message.t === 'canvas')).toEqual([{ t: 'canvas', round: 1, cells: painting(7) }])
    test.database.close()
  })

  it('lets only the host call time', async () => {
    const test = harness()
    const room = await test.open()
    const host = await test.connect(room, 'host')
    const guest = await test.connect(room, 'guest')
    await room.command(host.ws, { t: 'start', buildSec: 90 })
    await room.command(host.ws, { t: 'canvas', round: 1, cells: painting(4) })
    await room.command(guest.ws, { t: 'skip', round: 1, phase: 'building', index: 0 })
    expect(guest.messages().at(-1)).toEqual({ t: 'reject', reason: 'not_host' })
    await room.command(host.ws, { t: 'skip', round: 1, phase: 'building', index: 0 })
    expect(host.view().phase).toBe('voting')
    test.database.close()
  })

  it('closes for the host alone and refuses new sockets afterwards', async () => {
    const test = harness()
    const room = await test.open()
    const host = await test.connect(room, 'host')
    const close = (by: string) => room.fetch(new Request('https://pixel/close', { method: 'POST', headers: { 'X-Room-Id': 'record-id', 'X-Room-Host': by } }))
    expect((await close('guest')).status).toBe(403)
    expect((await close('host')).status).toBe(204)
    expect(host.messages().at(-1)).toEqual({ t: 'closed' })
    expect((await test.makeRoom().fetch(new Request('https://room/ws', { headers: { Upgrade: 'websocket' } }))).status).toBe(410)
    test.database.close()
  })
})
