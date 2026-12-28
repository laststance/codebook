import { chmodSync, writeFileSync } from 'node:fs'

import { folderWith } from './folderWith'

/**
 * PHP's web server as far as a page run meets it: it says that it listens, writes its lines for each connection, and answers a few paths of an application. `FAKE_PHP` in its environment changes its start: `busy` finds the port taken, `silent` never listens, `stubborn` ignores the first signal, `forking` was starting a worker when that came, which outlives it.
 * Under a stand-in debugger it asks through its channel before it answers, as PHP stands until Xdebug's client lets it go on.
 */
const SERVER = String.raw`
const { spawn } = require('node:child_process')
const { createServer } = require('node:http')
const [, , , address] = process.argv
const [host, port] = address.split(':')
const mode = process.env.FAKE_PHP
const now = () => '[Mon Dec 28 00:22:51 2026] '
const say = (line) => process.stderr.write(now() + line + '\n')
if (mode === 'stubborn') process.on('SIGTERM', () => {})
if (mode === 'forking') process.on('SIGTERM', () => { spawn('sleep', ['120'], { stdio: 'inherit' }).once('spawn', () => process.exit(0)) })
if (mode === 'silent') setInterval(() => {}, 1000)
else if (mode === 'busy') {
  say('Failed to listen on ' + address + ' (reason: Address already in use)')
  process.exit(1)
} else listen()
const waiting = new Map()
process.on('message', ({ id }) => { waiting.get(id)?.(); waiting.delete(id) })
let asked = 0
const letGo = (question) => new Promise((resolve) => {
  if (!process.send) return resolve()
  waiting.set(asked += 1, resolve)
  process.send({ id: asked, ...question })
})
function listen() {
  createServer(async (request, response) => {
    const { method, url, headers, socket } = request
    const from = socket.remoteAddress + ':' + socket.remotePort
    say(from + ' Accepted')
    process.stdout.write(now() + from + ' [' + method + '] URI: ' + url + '\n')
    await letGo({ stamp: headers['x-codebook-request'], method, path: url })
    const wantsJson = headers.accept === 'application/json'
    if (url === '/die') { process.stderr.write('PHP Fatal error: out of memory\n'); process.exit(255) }
    if (url === '/cut') return socket.destroy()
    if (url === '/hang') return
    if (url === '/home') response.writeHead(302, { location: 'http://' + headers.host + '/login?token=secret' })
    else if (url === '/out') response.writeHead(302, { location: 'https://accounts.example.test/o' })
    else if (url === '/secure') response.writeHead(302, { location: 'https://' + headers.host + '/secure?token=secret' })
    else if (url === '/missing') response.writeHead(404)
    else if (url.startsWith('/boom') || url === '/quiet') response.writeHead(500)
    else if (url === '/fails-as-a-page') {
      response.writeHead(wantsJson ? 401 : 500)
      return response.end(wantsJson ? JSON.stringify({ message: 'Unauthenticated.' }) : 'answered')
    }
    const said = wantsJson && url.startsWith('/boom') ? JSON.stringify({ message: (url === '/boom/far' ? 'x'.repeat(480) : url === '/boom/query' ? 'SQLSTATE[42501]: ' : '') + 'denied for ' + process.env.FAKE_PASSWORD + (url === '/boom/query' ? ' (Connection: pgsql, SQL: select * from "sessions" where "id" = made-up-session limit 1)' : ''), exception: 'Illuminate\\Database\\QueryException' }) : ''
    if (url === '/say') process.stderr.write('the application says ' + headers.host + '\n')
    response.end(said || 'answered')
    say(from + ' Closing')
  }).listen(Number(port), host, () => say('PHP 8.5.13 Development Server (http://' + address + ') started'))
}
`

/**
 * Makes a `php` that serves as {@link SERVER} does, so the servers of a page are tested without PHP on the machine.
 * @returns The program's path, and `dispose`.
 */
export async function fakePhpServer(): Promise<{
  php: string
  dispose(): Promise<void>
}> {
  const place = await folderWith({ 'server.cjs': SERVER })
  const php = place.at('php')
  writeFileSync(
    php,
    `#!/bin/sh\nexec '${process.execPath}' '${place.at('server.cjs')}' "$@"\n`,
  )
  chmodSync(php, 0o755)
  return { php, dispose: place.dispose }
}
