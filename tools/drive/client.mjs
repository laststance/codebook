/**
 * The client of the public MCP endpoint that the drives of this folder use: it finds the running window of an editor that has a folder
 * open, ends a run that a former drive left, and publishes the article whose anchors the stops of a run name.
 *
 *   const { tool, read, instanceId } = await connect('Code')
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

/** A name of its own for each request, as the tools ask for it. */
export const keyOf = (name) => `${name}-${Date.now()}`
export const hashOf = (path) =>
  createHash('sha256')
    .update(readFileSync(join(process.cwd(), path)))
    .digest('hex')
export const lineOf = (path, needle) => {
  const lines = readFileSync(join(process.cwd(), path), 'utf8').split('\n')
  const i = lines.findIndex((l) => l.includes(needle))
  if (i < 0) throw new Error(`${path} has no ${needle}`)
  return { line: i + 1, column: lines[i].indexOf(needle) + 1 }
}
/** How long a window may take until its extensions run. */
const WINDOW_WAIT_MS = 90_000
/** Where each editor keeps its installed extensions. */
const EXTENSIONS_OF = { Code: '.vscode', Cursor: '.cursor', Devin: '.devin' }

/**
 * Refuses a window whose extension host started before the build was installed: it runs the build before, and its drive would say nothing about this one.
 * @example assertInstalledBuildIsLoaded('Code', 90296)
 */
function assertInstalledBuildIsLoaded(editor, pid) {
  const folder = join(homedir(), EXTENSIONS_OF[editor], 'extensions')
  const installedAt = Math.max(
    ...readdirSync(folder)
      .filter((name) => name.startsWith('laststance.codebook-'))
      .map((name) => statSync(join(folder, name, 'dist/build.json')).ctimeMs),
  )
  const startedAt = Date.parse(
    execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { LC_ALL: 'C' },
    }),
  )
  if (startedAt < installedAt)
    throw new Error(
      `This window of ${editor} still runs the build before: drive again with RELOAD=1`,
    )
}

/** Connects to the window of the editor that has the folder open. */
export async function connect(editor) {
  const agent = join(
    homedir(),
    'Library/Application Support',
    editor,
    'User/globalStorage/laststance.codebook/agent',
  )
  const workspace = process.cwd()
  const readDescriptors = () =>
    readdirSync(agent)
      .filter((n) => n.endsWith('.connection.json'))
      .map((n) => {
        try {
          return JSON.parse(readFileSync(join(agent, n), 'utf8'))
        } catch {
          return undefined
        }
      })
      .filter((d) => d?.workspace === workspace)
  // A window that was just opened starts its extensions late on a busy machine.
  const until = Date.now() + WINDOW_WAIT_MS
  let descriptors = readDescriptors()
  while (descriptors.length === 0 && Date.now() < until) {
    await setTimeout(1_000)
    descriptors = readDescriptors()
  }
  let id = 0,
    session,
    target
  async function rpc(method, params, notify = false) {
    const response = await fetch(target.url, {
      method: 'POST',
      signal: AbortSignal.timeout(150_000),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${target.token}`,
        ...(session ? { 'mcp-session-id': session } : {}),
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(notify ? {} : { id: ++id }),
        method,
        params,
      }),
    })
    session ??= response.headers.get('mcp-session-id') ?? undefined
    if (notify) return
    const text = await response.text()
    const line = text.startsWith('{')
      ? text
      : (text
          .split('\n')
          .filter((l) => l.startsWith('data: '))
          .map((l) => l.slice(6))
          .find((l) => l.includes('"id"')) ?? text)
    const message = JSON.parse(line)
    if (message.error)
      throw new Error(`${method}: ${JSON.stringify(message.error)}`)
    return message.result
  }
  async function tool(name, args = {}) {
    const result = await rpc('tools/call', { name, arguments: args })
    const outcome = result.structuredContent ?? {
      ok: false,
      error: { message: result.content?.[0]?.text },
    }
    if (result.isError || outcome.ok === false)
      throw new Error(
        `${name}: ${JSON.stringify(outcome.error ?? result.content).slice(0, 3000)}`,
      )
    return outcome.data ?? outcome
  }
  const read = async (uri, waitSeconds) => {
    const result = await rpc('tools/call', {
      name: 'codebook_read_resource',
      arguments: { uri, ...(waitSeconds ? { waitSeconds } : {}) },
    })
    if (result.isError)
      throw new Error(JSON.stringify(result.content).slice(0, 1500))
    const text = result.content.find((c) => c.type === 'text')?.text ?? '{}'
    try {
      return JSON.parse(text)
    } catch {
      return result.structuredContent ?? text
    }
  }
  for (const candidate of descriptors) {
    try {
      target = candidate
      session = undefined
      await rpc('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'drive', version: '1' },
      })
      await rpc('notifications/initialized', {}, true)
      break
    } catch {
      target = undefined
    }
  }
  if (!target)
    throw new Error(
      `No running window of ${editor} has ${workspace} open (${descriptors.length} descriptors)`,
    )
  assertInstalledBuildIsLoaded(editor, target.pid)
  const status = await tool('codebook_status')
  const { instanceId } = status
  console.log(
    'api',
    status.apiVersion ?? target.apiVersion,
    'instance',
    instanceId.slice(0, 8),
  )
  const left =
    /codebook:\/\/run\/([0-9a-f-]{36})/.exec(JSON.stringify(status)) ??
    /"runId":"([0-9a-f-]{36})"/.exec(JSON.stringify(status))
  if (left) {
    try {
      await tool('codebook_stop', { instanceId, runId: left[1] })
      console.log('stopped the run left before')
    } catch (e) {
      console.log('left run:', e.message.slice(0, 120))
    }
  }
  return { tool, read, instanceId }
}

/** Publishes an article with an anchor for each stop; gives what a run's configuration names of it. */
export async function publishArticle({ tool, instanceId }, name, stops) {
  const bookId = `${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 30)
    .replace(/-+$/, '')}-${Date.now().toString(36)}`
  let revision = 0
  const publish = (expectedRevision) =>
    tool('codebook_publish_book', {
      instanceId,
      bookId,
      key: keyOf('book'),
      expectedRevision,
      document: {
        title: name,
        summary: name,
        nodes: [
          {
            id: 'path',
            title: name,
            sections: [{ title: 'Path', text: name }],
            anchors: stops.map((s) => ({
              path: s.path,
              hash: hashOf(s.path),
              startLine: s.line,
              endLine: s.line + (s.more ?? 0),
            })),
          },
        ],
      },
    })
  for (;;) {
    try {
      const r = await publish(revision)
      revision = r.revision ?? r.receipt?.revision ?? revision + 1
      break
    } catch (e) {
      if (revision < 40 && /revision/i.test(e.message)) revision++
      else throw e
    }
  }
  return { bookId, revision }
}
