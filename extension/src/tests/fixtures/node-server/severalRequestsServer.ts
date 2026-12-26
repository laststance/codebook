// Test-only HTTP server for the node-server runs that declare headers, variables or several requests (Cycle 0205); it never ships (package.test.mjs checks the VSIX).
// Like a repository's own server, it reads its settings from the folder it runs in (fixture-server.json there) and from its environment.
// The tests copy its compiled file into a new folder, so it imports only Node.js built-ins.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'

const settings = JSON.parse(readFileSync('fixture-server.json', 'utf8')) as {
  port: number
}
/** How many streams may be open at once: the learner's own command sets it to see the full server. */
const limit = Number(process.env.STREAM_LIMIT ?? '100')
const languages = ['en', 'ja']
const openStreams = new Set<ServerResponse>()
/** Every request the server received, in order, so a test sees that nothing arrives twice. */
const received: string[] = []

/**
 * Chooses the answer's language from the request's own header.
 * @param header - The `Accept-Language` header.
 * @returns A supported language, or the first one.
 * @example chooseLanguage('xx, ja;q=0.5') // => 'ja'
 */
function chooseLanguage(header: string | undefined): string {
  const wanted = (header ?? '')
    .split(',')
    .map((part) => part.split(';')[0]?.trim() ?? '')
  const chosen = wanted.find((language) => languages.includes(language))
  return chosen ?? 'en' // stop: language
}

/** Opens a stream, or refuses it when the server is full; a `split` one stops in the middle of a credential. */
function answerStream(response: ServerResponse, split: boolean): void {
  const openCount = openStreams.size
  const isFull = openCount >= limit
  received.push(isFull ? 'refused' : 'streamed') // stop: stream
  if (isFull) {
    response.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': 5 })
    response.end('full')
    return
  }
  openStreams.add(response)
  response.on('close', () => openStreams.delete(response))
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  response.write('data: welcome\n\n')
  // Half of a credential, as a stream that is read between two of its writes.
  if (split) response.write('data: Bearer abcdefgh')
}

/** Hands a posted message to every open stream. */
function answerMessage(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  let message = ''
  request.on('data', (chunk: Buffer) => (message += chunk.toString('utf8')))
  request.on('end', () => {
    for (const stream of openStreams) stream.write(`data: ${message}\n\n`) // stop: message
    response.writeHead(202)
    response.end()
  })
}

/** Answers at once and works on after its answer. */
function answerLate(response: ServerResponse): void {
  setTimeout(() => {
    const note = 'after the answer'
    received.push(note) // stop: late
  }, 40)
  response.end('early')
}

createServer((request, response) => {
  const url = request.url ?? '/'
  if (url === '/language') {
    const language = chooseLanguage(request.headers['accept-language'])
    response.writeHead(200, {
      'Content-Language': language,
      'Content-Type': 'text/plain',
      // Headers the run never shows.
      'Set-Cookie': 'sid=hidden',
      'X-Auth': 'hidden',
      'HX-Trigger': 'hidden',
    })
    response.end(`hello in ${language}`)
  } else if (url.startsWith('/stream'))
    answerStream(response, url === '/stream/split')
  else if (url === '/message') answerMessage(request, response)
  else if (url === '/late') answerLate(response)
  // A long poll nobody ends.
  else if (url === '/silent') return
  // Killed from outside: an exit of its own, and process.kill of its own id, wait for the attached debugger to let go.
  else if (url === '/die') execFileSync('kill', ['-KILL', String(process.pid)])
  else response.end(JSON.stringify({ received, limit }))
}).listen(settings.port, '127.0.0.1')
