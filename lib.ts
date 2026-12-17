// Pure helpers for the Slack channel. No I/O here, so bun test can cover them.

export type Config = {
  botToken: string
  appToken: string
  channelId: string
  allowedUserId: string
}

// Same pattern as the official Telegram channel: "yes abcde" / "no abcde".
// IDs are five lowercase letters a-z without "l".
export const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    out[m[1]!] = m[2]!.replace(/^["']|["']$/g, '')
  }
  return out
}

export function readConfig(env: Record<string, string | undefined>): Config | string {
  const botToken = env.SLACK_BOT_TOKEN ?? ''
  const appToken = env.SLACK_APP_TOKEN ?? ''
  const channelId = env.SLACK_CHANNEL_ID ?? ''
  const allowedUserId = env.SLACK_ALLOWED_USER_ID ?? ''
  if (!botToken.startsWith('xoxb-')) return 'SLACK_BOT_TOKEN missing or not an xoxb- token'
  if (!appToken.startsWith('xapp-')) return 'SLACK_APP_TOKEN missing or not an xapp- token'
  if (!/^[CG][A-Z0-9]+$/.test(channelId)) return 'SLACK_CHANNEL_ID missing or malformed (expect C... or G...)'
  if (!/^[UW][A-Z0-9]+$/.test(allowedUserId)) return 'SLACK_ALLOWED_USER_ID missing or malformed (expect U... or W...)'
  return { botToken, appToken, channelId, allowedUserId }
}

export type SlackMessageEvent = {
  type?: string
  subtype?: string
  channel?: string
  user?: string
  bot_id?: string
  text?: string
  ts?: string
  thread_ts?: string
}

// The only gate. Anything that is not a plain message from the one allowed
// user in the one configured channel is dropped.
export function acceptMessage(ev: SlackMessageEvent, cfg: Config): boolean {
  if (ev.type !== 'message') return false
  if (ev.subtype !== undefined) return false // edits, joins, bot posts, deletions
  if (ev.bot_id !== undefined) return false
  if (ev.channel !== cfg.channelId) return false
  if (ev.user !== cfg.allowedUserId) return false
  if (typeof ev.text !== 'string' || ev.text.trim() === '') return false
  if (typeof ev.ts !== 'string') return false
  return true
}

export function parsePermissionReply(text: string): { request_id: string; behavior: 'allow' | 'deny' } | null {
  const m = PERMISSION_REPLY_RE.exec(text)
  if (!m) return null
  return {
    request_id: m[2]!.toLowerCase(),
    behavior: m[1]!.toLowerCase().startsWith('y') ? 'allow' : 'deny',
  }
}

// Slack message text: escape the three control characters.
export function escapeSlack(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Slack accepts up to 40k chars but renders long messages poorly. Split on
// line breaks where possible.
export function chunk(text: string, max = 3800): string[] {
  if (text.length <= max) return [text]
  const parts: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max)
    if (cut < max / 2) cut = max
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n/, '')
  }
  if (rest.length) parts.push(rest)
  return parts
}

// Slack markup: <@U123>, <#C123|name>, <https://x|label>. Turn it into plain
// text so Claude sees what the user saw.
export function unSlack(text: string): string {
  return text
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
