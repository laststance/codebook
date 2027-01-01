import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  NEXT_DEBUG_IMPORT_URL,
  PAGES_REQUEST_SENDER_EXPRESSION,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { removeTestFolder } from './utils/removeTestFolder'

/** A server as Next starts it: each request answers at once and leaves a job behind, which says whose request it belongs to. */
const SERVER = `
const http = require('node:http')
const server = http.createServer((request, response) => {
  response.end('made')
  setTimeout(async () => {
    await null
    console.log(request.url, ${PAGES_REQUEST_SENDER_EXPRESSION})
  }, 20)
})
server.listen(0, '127.0.0.1', () => console.log('port', server.address().port))
`

// Value: protects=the word by which a pause in the Pages Router is told from one that Codebook's own request caused, also in work that the page does not wait for; fails_when=the server process keeps no word of a request, mixes two that run at once, or a later request on the same connection keeps the one before; seam=a stand-in at the path of Next's own server script, in a real Node
test('a job that a request left behind tells whether Codebook sent that request', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-request-sender-'))
  context.after(() => removeTestFolder(root))
  const folder = join(root, 'next/dist/server/lib')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'start-server.js'), SERVER)
  const child = spawn(
    process.execPath,
    ['--import', NEXT_DEBUG_IMPORT_URL, join(folder, 'start-server.js')],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  context.after(() => child.kill('SIGKILL'))
  let said = ''
  child.stdout.on('data', (data: Buffer) => (said += data.toString()))
  const port = await waitUntil(
    () => /^port (\d+)$/m.exec(said)?.[1],
    'the server listens',
  )
  const ask = (path: string, agent: string): Promise<string> =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { 'user-agent': agent },
    }).then((answer) => answer.text())

  // Act
  await Promise.all([
    ask('/own', 'node (Codebook)'),
    ask('/page', 'Mozilla/5.0 (a browser)'),
  ])
  await ask('/later', 'Mozilla/5.0 (a browser)')
  await waitUntil(
    () => said.trim().split('\n').length === 4,
    'each request had its job',
  )

  // Assert
  assert.deepEqual(said.trim().split('\n').slice(1).sort(), [
    '/later other',
    '/own codebook',
    '/page other',
  ])
})
