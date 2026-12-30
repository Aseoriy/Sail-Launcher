// The checks and the answer for one problem report, without Deno or Supabase in it so it can be tested on its own.
export const MAX_BODY_BYTES = 900_000

export type Report = {
  id: string
  message: string
  contact: string
  appVersion: string
  platform: string
  details: string
  logs: string | null
}

type Dependencies = {
  store: (report: Report, senderHash: string) => Promise<string>
  hashSender: (address: string) => Promise<string>
  notify: (report: Report) => void
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// Postgres text can't hold NUL, and other control characters only make a report harder to read.
function text(value: unknown, max: number) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') return null
  // deno-lint-ignore no-control-regex
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').toWellFormed().trim()
  return [...clean].length > max ? null : clean
}

export function parseReport(body: unknown): Report | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const input = body as Record<string, unknown>
  const id = typeof input.id === 'string' && UUID.test(input.id) ? input.id.toLowerCase() : null
  const message = text(input.message, 4000)
  const contact = text(input.contact, 200)
  const appVersion = text(input.appVersion, 40)
  const platform = text(input.platform, 40)
  const details = text(input.details, 4000)
  const logs = text(input.logs, 200_000)
  if (!id || !message || contact === null || appVersion === null || platform === null || details === null || logs === null) return null
  return { id, message, contact, appVersion, platform, details, logs: logs || null }
}

async function readBody(req: Request) {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES || !req.body) return null
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

export async function handleReport(req: Request, { store, hashSender, notify }: Dependencies) {
  if (req.method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } }
  const report = parseReport(await readBody(req))
  if (!report) return { status: 400, body: { error: 'This report could not be read.' } }
  const address = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  const result = await store(report, await hashSender(address))
  if (result === 'limited') return { status: 429, body: { error: 'Too many reports right now.' } }
  if (result === 'stored') notify(report)
  return { status: 200, body: { ok: true } }
}

// What the owner's private Discord channel gets: enough to know a report is there, never the logs or the contact.
export function discordMessage(report: Report) {
  const excerpt = report.message.length > 300 ? `${report.message.slice(0, 300)}…` : report.message
  return {
    username: 'Sail reports',
    allowed_mentions: { parse: [] },
    content: `**New Sail report** · ${report.appVersion || 'unknown version'} · ${report.platform || 'unknown system'}`
      + `${report.logs ? ' · with logs' : ''}${report.contact ? ' · left a contact' : ''}\n`
      + `>>> ${excerpt}\n\nReport ID: ${report.id}`,
  }
}
