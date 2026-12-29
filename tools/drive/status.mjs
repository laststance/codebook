import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const editor = process.argv[2]
const agent = join(
  homedir(),
  'Library/Application Support',
  editor,
  'User/globalStorage/laststance.codebook/agent',
)
for (const n of readdirSync(agent).filter((n) =>
  n.endsWith('.connection.json'),
)) {
  const d = JSON.parse(readFileSync(join(agent, n), 'utf8'))
  let session
  const rpc = async (method, params, notify) => {
    const auth = d.token ?? d.bearerToken ?? d.secret
    const r = await fetch(d.url, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${auth}`,
        ...(session && { 'mcp-session-id': session }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(notify ? {} : { id: 1 }),
        method,
        params,
      }),
    })
    session ??= r.headers.get('mcp-session-id') ?? undefined
    if (notify) return
    const t = await r.text()
    const l = t.startsWith('{')
      ? t
      : t
          .split('\n')
          .find((x) => x.startsWith('data: '))
          .slice(6)
    return JSON.parse(l).result
  }
  try {
    await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'status', version: '1' },
    })
    await rpc('notifications/initialized', {}, true)
    const s = await rpc('tools/call', {
      name: 'codebook_status',
      arguments: {},
    })
    const t = JSON.stringify(s.structuredContent ?? s)
    if (!t.includes(process.argv[3])) continue
    const data = s.structuredContent?.data ?? s.structuredContent
    console.log(
      JSON.stringify(data?.readiness ?? data?.profiles ?? data, null, 1).slice(
        0,
        3500,
      ),
    )
  } catch (e) {
    console.log(String(e).slice(0, 100))
  }
}
