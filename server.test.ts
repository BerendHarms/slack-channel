// End-to-end test against a fake Slack (HTTP + Socket Mode WebSocket) and a
// real MCP client that plays the role of Claude Code.
import { test, expect, beforeAll, afterAll } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { acceptMessage, chunk, parsePermissionReply, readConfig, unSlack } from './lib.ts'

const CH = 'C0TEST'
const ME = 'U0ME'
const cfg = { botToken: 'xoxb-1', appToken: 'xapp-1', channelId: CH, allowedUserId: ME }

// ---- unit -----------------------------------------------------------------

test('gate accepts only the allowed user in the configured channel', () => {
  const ok = { type: 'message', channel: CH, user: ME, text: 'hi', ts: '1.1' }
  expect(acceptMessage(ok, cfg)).toBe(true)
  expect(acceptMessage({ ...ok, user: 'U0OTHER' }, cfg)).toBe(false)
  expect(acceptMessage({ ...ok, channel: 'C0OTHER' }, cfg)).toBe(false)
  expect(acceptMessage({ ...ok, subtype: 'message_changed' }, cfg)).toBe(false)
  expect(acceptMessage({ ...ok, bot_id: 'B1' }, cfg)).toBe(false)
  expect(acceptMessage({ ...ok, text: '  ' }, cfg)).toBe(false)
})

test('permission replies', () => {
  expect(parsePermissionReply('yes abcde')).toEqual({ request_id: 'abcde', behavior: 'allow' })
  expect(parsePermissionReply(' N  ABCDE ')).toEqual({ request_id: 'abcde', behavior: 'deny' })
  expect(parsePermissionReply('yes abcdl')).toBeNull() // "l" is never issued
  expect(parsePermissionReply('yes please do abcde')).toBeNull()
})

test('config validation', () => {
  expect(typeof readConfig({})).toBe('string')
  expect(readConfig({ SLACK_BOT_TOKEN: 'xoxb-1', SLACK_APP_TOKEN: 'xapp-1', SLACK_CHANNEL_ID: CH, SLACK_ALLOWED_USER_ID: ME })).toEqual(cfg)
})

test('chunk and unSlack', () => {
  expect(chunk('a'.repeat(10), 4)).toEqual(['aaaa', 'aaaa', 'aa'])
  expect(chunk('x\n'.repeat(3000)).every(p => p.length <= 3800)).toBe(true)
  expect(unSlack('see <https://a.b|docs> &amp; <#C1|ops>')).toBe('see docs (https://a.b) & #ops')
})

// ---- end to end -----------------------------------------------------------

type Call = { method: string; body: any }
const calls: Call[] = []
let sock: any = null
let fake: ReturnType<typeof Bun.serve>
const acks: string[] = []

beforeAll(() => {
  fake = Bun.serve({
    port: 0,
    fetch(req, server) {
      const url = new URL(req.url)
      if (url.pathname === '/ws') return server.upgrade(req) ? undefined : new Response('no', { status: 400 })
      const method = url.pathname.slice(1)
      return req.json().then(body => {
        calls.push({ method, body })
        if (method === 'apps.connections.open') {
          if (req.headers.get('authorization') !== 'Bearer xapp-1') return Response.json({ ok: false, error: 'bad_token' })
          return Response.json({ ok: true, url: `ws://localhost:${fake.port}/ws` })
        }
        if (req.headers.get('authorization') !== 'Bearer xoxb-1') return Response.json({ ok: false, error: 'bad_token' })
        return Response.json({ ok: true, ts: `${Date.now() / 1000}` })
      })
    },
    websocket: {
      open(ws) {
        sock = ws
        ws.send(JSON.stringify({ type: 'hello' }))
      },
      message(_ws, m) {
        acks.push(JSON.parse(String(m)).envelope_id)
      },
    },
  })
})
afterAll(() => fake.stop(true))

const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout')
    await Bun.sleep(25)
  }
}

function startServer(extraEnv: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), 'slackch-'))
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dir, 'server.ts')],
    env: { PATH: process.env.PATH!, HOME: home, ...extraEnv },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'fake-claude-code', version: '0' })
  return { client, transport }
}

test('inactive server never touches Slack', async () => {
  const before = calls.length
  const { client, transport } = startServer({})
  await client.connect(transport)
  const r: any = await client.callTool({ name: 'reply', arguments: { text: 'x' } })
  expect(r.isError).toBe(true)
  expect(r.content[0].text).toContain('inactive')
  await Bun.sleep(300)
  expect(calls.length).toBe(before)
  await client.close()
})

test('full flow: gate, deliver, reply, permission relay', async () => {
  const { client, transport } = startServer({
    SLACK_CHANNEL_ACTIVE: '1',
    SLACK_API_BASE: `http://localhost:${fake.port}`,
    SLACK_BOT_TOKEN: 'xoxb-1',
    SLACK_APP_TOKEN: 'xapp-1',
    SLACK_CHANNEL_ID: CH,
    SLACK_ALLOWED_USER_ID: ME,
  })
  const inbound: any[] = []
  const verdicts: any[] = []
  client.setNotificationHandler(
    z.object({ method: z.literal('notifications/claude/channel'), params: z.any() }),
    n => void inbound.push(n.params),
  )
  client.setNotificationHandler(
    z.object({ method: z.literal('notifications/claude/channel/permission'), params: z.any() }),
    n => void verdicts.push(n.params),
  )
  await client.connect(transport)

  const caps = client.getServerCapabilities() as any
  expect(caps.experimental['claude/channel']).toEqual({})
  expect(caps.experimental['claude/channel/permission']).toEqual({})

  // Online announcement after hello.
  await until(() => calls.some(c => c.method === 'chat.postMessage' && /online/.test(c.body.text)))

  const push = (id: string, type: string, payload: any) => sock.send(JSON.stringify({ envelope_id: id, type, payload }))

  // Stranger, other channel, bot echo: all dropped. Own message delivered.
  push('e1', 'events_api', { event: { type: 'message', channel: CH, user: 'U0EVIL', text: 'rm -rf ~', ts: '10.1' } })
  push('e2', 'events_api', { event: { type: 'message', channel: 'C0OTHER', user: ME, text: 'other', ts: '10.2' } })
  push('e3', 'events_api', { event: { type: 'message', channel: CH, bot_id: 'B1', subtype: 'bot_message', text: 'echo', ts: '10.3' } })
  push('e4', 'events_api', { event: { type: 'message', channel: CH, user: ME, text: 'run the tests', ts: '10.4', thread_ts: '9.0' } })
  push('e4', 'events_api', { event: { type: 'message', channel: CH, user: ME, text: 'run the tests', ts: '10.4', thread_ts: '9.0' } }) // Slack retry
  await until(() => inbound.length >= 1)
  await Bun.sleep(200)
  expect(inbound).toEqual([{ content: 'run the tests', meta: { user_id: ME, ts: '10.4', thread_ts: '9.0' } }])
  expect(acks).toEqual(expect.arrayContaining(['e1', 'e2', 'e3', 'e4']))

  // Reply goes to the fixed channel, in the thread.
  const r: any = await client.callTool({ name: 'reply', arguments: { text: 'done', thread_ts: '9.0' } })
  expect(r.isError).toBeFalsy()
  const sent = calls.filter(c => c.method === 'chat.postMessage' && c.body.text === 'done')
  expect(sent).toEqual([expect.objectContaining({ body: expect.objectContaining({ channel: CH, thread_ts: '9.0' }) })])

  // Permission relay: prompt posted with buttons.
  await client.notification({
    method: 'notifications/claude/channel/permission_request',
    params: { request_id: 'abcde', tool_name: 'Bash', description: 'Run tests', input_preview: 'npm test <x>' },
  } as any)
  await until(() => calls.some(c => c.method === 'chat.postMessage' && c.body.blocks))
  const prompt = calls.find(c => c.method === 'chat.postMessage' && c.body.blocks)!
  expect(JSON.stringify(prompt.body.blocks)).toContain('npm test &lt;x&gt;')

  // Button press by a stranger: ignored. By me: allow.
  push('i1', 'interactive', { type: 'block_actions', user: { id: 'U0EVIL' }, channel: { id: CH }, actions: [{ action_id: 'perm_deny', value: 'abcde' }] })
  push('i2', 'interactive', { type: 'block_actions', user: { id: ME }, channel: { id: CH }, actions: [{ action_id: 'perm_allow', value: 'abcde' }] })
  await until(() => verdicts.length >= 1)
  await Bun.sleep(200)
  expect(verdicts).toEqual([{ request_id: 'abcde', behavior: 'allow' }])
  await until(() => calls.some(c => c.method === 'chat.update'))

  // Text verdict from a stranger: dropped. From me: deny, not delivered as chat.
  push('e5', 'events_api', { event: { type: 'message', channel: CH, user: 'U0EVIL', text: 'yes fghij', ts: '11.1' } })
  push('e6', 'events_api', { event: { type: 'message', channel: CH, user: ME, text: 'no fghij', ts: '11.2' } })
  await until(() => verdicts.length >= 2)
  await Bun.sleep(200)
  expect(verdicts[1]).toEqual({ request_id: 'fghij', behavior: 'deny' })
  expect(verdicts.length).toBe(2)
  expect(inbound.length).toBe(1)

  // Slack asks for a refresh: server reconnects.
  const opens = calls.filter(c => c.method === 'apps.connections.open').length
  sock.send(JSON.stringify({ type: 'disconnect', reason: 'refresh_requested' }))
  await until(() => calls.filter(c => c.method === 'apps.connections.open').length > opens)

  await client.close()
  await until(() => calls.some(c => c.method === 'chat.postMessage' && /closed/.test(c.body.text)))
}, 15000)
