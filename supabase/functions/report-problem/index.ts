import { adminClient, secretKey } from '../_shared/supabase.ts'
import { json, options } from '../_shared/http.ts'
import { discordMessage, handleReport, type Report } from './report.ts'

// The address itself is never stored: a keyed hash that changes every day is enough for the hourly limit.
async function hashSender(address: string) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secretKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const day = new Date().toISOString().slice(0, 10)
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`problem-report:${day}:${address}`))
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function store(report: Report, senderHash: string) {
  const { data, error } = await adminClient().rpc('submit_problem_report', {
    p_id: report.id,
    p_message: report.message,
    p_contact: report.contact,
    p_app_version: report.appVersion,
    p_platform: report.platform,
    p_details: report.details,
    p_logs: report.logs,
    p_sender_hash: senderHash,
  })
  if (error) throw error
  return String(data)
}

// Optional. Without the REPORT_DISCORD_WEBHOOK secret, reports are only stored.
function notify(report: Report) {
  const webhook = Deno.env.get('REPORT_DISCORD_WEBHOOK') ?? ''
  if (!webhook.startsWith('https://discord.com/api/webhooks/')) return
  // @ts-ignore EdgeRuntime is provided by Supabase.
  EdgeRuntime.waitUntil(
    fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(discordMessage(report)),
      signal: AbortSignal.timeout(10_000),
    }).then((response) => {
      if (!response.ok) console.error('Report ping failed', response.status)
    }).catch((error) => console.error('Report ping failed', error?.name)),
  )
}

Deno.serve(async (req) => {
  const preflight = options(req)
  if (preflight) return preflight
  try {
    const { status, body } = await handleReport(req, { store, hashSender, notify })
    return json(body, status)
  } catch (error) {
    console.error('Report could not be stored', (error as { code?: string })?.code ?? (error as Error)?.name)
    return json({ error: 'Unable to take reports right now.' }, 500)
  }
})
