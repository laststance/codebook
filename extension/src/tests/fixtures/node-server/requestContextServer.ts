// Test-only HTTP server for the request-context tests of a node-server run (Issue 388); it never ships (package.test.mjs checks the VSIX).
// Like a repository's own server, it reads its settings from the folder it runs in (fixture-server.json there), never from Codebook.
// The tests copy its compiled file into a new folder, so it imports only Node.js built-ins.
import { readFileSync } from 'node:fs'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'

const settings: unknown = JSON.parse(
  readFileSync('fixture-server.json', 'utf8'),
)

/**
 * Reads one setting of fixture-server.json.
 * @param name - The setting's name.
 * @returns Its value, or `undefined` when the file does not set it.
 * @example setting('port') // => 4100
 */
function setting(name: string): unknown {
  return typeof settings === 'object' && settings !== null
    ? Reflect.get(settings, name)
    : undefined
}

/**
 * The work each mode lets reach the declared line:
 * - `sign-in-timer`: a timer the sign-in handler starts, once the declared request is out, then the declared request's own handler
 * - `boot-interval`: an interval the server starts at boot, once the declared request is out, then the declared request's own handler
 * - `declared-body`: the declared POST's own handler, from the listener that reads its body
 * - `declared-only`: the declared GET's own handler
 */
const mode = String(setting('mode') ?? 'declared-only')

/** Set once the declared request's handler started: from then on the declared request is out. */
let declaredArrived = false
/** Called once the work of another origin passed the declared line. */
let otherWorkPassed: () => void = () => undefined
/** Settles once the work of another origin passed the declared line, so the declared request's own handler reaches it after that work. */
const otherWorkFinished = new Promise<void>((resolve) => {
  otherWorkPassed = resolve
})

/**
 * The declared line of every test: whichever work reaches it names itself in `origin`.
 * @param origin - Who reached the line.
 * @returns A sentence naming it.
 * @example explain('boot interval') // => 'boot interval explained'
 */
function explain(origin: string): string {
  return `${origin} explained`
}

/**
 * Runs some work once the declared request is out, from a timer started in the caller's own async context.
 * @param work - What reaches the declared line.
 * @example onceDeclaredIsOut(() => explain('boot interval'))
 */
function onceDeclaredIsOut(work: () => void): void {
  const poll = setInterval(() => {
    if (!declaredArrived) return
    clearInterval(poll)
    work()
    otherWorkPassed()
  }, 5)
}

// Work the server starts at boot, outside every request.
if (mode === 'boot-interval') onceDeclaredIsOut(() => explain('boot interval'))

/**
 * Answers the sign-in with a session cookie; the body is read with listeners, as a callback-style handler does, and the timer starts from the body's end.
 * @param request - The sign-in request.
 * @param response - Its response.
 */
function answerSignIn(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  request.on('data', () => undefined)
  request.on('end', () => {
    // A dummy session the run sends back with the declared request; it signs nobody in.
    response.setHeader('Set-Cookie', 'sid=fixture; Path=/; HttpOnly')
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end('{"signedIn":true}')
    if (mode === 'sign-in-timer')
      onceDeclaredIsOut(() => explain('sign-in timer'))
  })
}

/**
 * Answers the declared request: work another origin started passes the declared line first while this request is out, then this handler reaches it itself.
 * @param request - The declared request.
 * @param response - Its response.
 */
async function answerDeclared(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  declaredArrived = true
  if (mode === 'declared-body') {
    // The body is read with listeners, and the declared line is reached from the listener of its end.
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
    request.on('end', () => {
      const origin = String(Reflect.get(JSON.parse(body), 'origin'))
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ answer: explain(origin) }))
    })
    return
  }
  if (mode === 'sign-in-timer' || mode === 'boot-interval')
    await otherWorkFinished
  const answer = explain('declared request')
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify({ answer }))
}

createServer((request, response) => {
  if (request.url === '/sign-in') {
    answerSignIn(request, response)
    return
  }
  if (request.url === '/profile') {
    void answerDeclared(request, response)
    return
  }
  response.writeHead(404, { 'Content-Type': 'application/json' })
  response.end('{"error":"not found"}')
}).listen(Number(setting('port')), String(setting('host') ?? '127.0.0.1'))
