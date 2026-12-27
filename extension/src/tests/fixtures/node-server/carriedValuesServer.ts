// Test-only HTTP server for the node-server runs whose later requests need a cookie, a token or a plain value of an earlier answer (Cycle 0205); it never ships (package.test.mjs checks the VSIX).
// It makes each value anew and writes it to issued.json in its folder, so a test can look for it where it must not stand.
// The tests copy its compiled file into a new folder, so it imports only Node.js built-ins.
import { randomBytes, randomInt } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'

const settings = JSON.parse(readFileSync('fixture-server.json', 'utf8')) as {
  port: number
}
const issued: string[] = []
/** The session that counts now; every signed-in answer rotates it. */
let session = ''
/** The token of the account that was registered last. */
let accountToken = ''

/** Makes a value and prints it, as an application's own log may do before it answers. */
function issue(kind: string): string {
  const made = randomBytes(12).toString('hex')
  issued.push(made)
  writeFileSync('issued.json', JSON.stringify(issued))
  console.log(`made ${kind} ${made}`)
  return made
}

/** Reads a request's body whole. */
async function bodyOf(request: IncomingMessage): Promise<string> {
  let body = ''
  for await (const chunk of request) body += String(chunk)
  return body
}

function answer(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  response.end(JSON.stringify(body))
}

/** Opens a cart and names it in a cookie, as a shop does for a guest; a form's route sends the browser on to the cart's own page. */
function openCart(response: ServerResponse, redirects = false): void {
  const cartId = issue('cart')
  const setCookie = `cart=${cartId}; Path=/` // stop: cart
  if (redirects) {
    answer(
      response,
      303,
      {},
      { 'Set-Cookie': setCookie, Location: `/cart/${cartId}` },
    )
    return
  }
  answer(response, 201, { items: 1 }, { 'Set-Cookie': setCookie })
}

// Work in steps: it stands until the test asks `/next` for its next step, and that question is answered once the step is done. No test then depends on how long a step takes on a busy machine.
/** Lets the work that stands go on. */
let goOn: (() => void) | undefined
/** Questions that came before the work stood. */
let askedBefore = 0
/** The questions whose step is not done yet. */
const unanswered: ServerResponse[] = []

/** Tells the test that the step it asked for is done. */
function tellStepIsDone(): void {
  for (const response of unanswered.splice(0)) answer(response, 200, {})
}

/** Stands until the test asks for the next step. */
function untilAsked(): Promise<void> {
  if (askedBefore > 0) {
    askedBefore -= 1
    return Promise.resolve()
  }
  tellStepIsDone()
  return new Promise((resolve) => (goOn = resolve))
}

/** Answers `/next`: the work goes on, now or as soon as it stands. */
function takeNextStep(response: ServerResponse): void {
  unanswered.push(response)
  const standing = goOn
  goOn = undefined
  if (standing) standing()
  else askedBefore += 1
}

/** Prints on one channel and stands, so a reader sees every line alone, whichever pipe it comes from. */
async function log(channel: 'stdout' | 'stderr', text: string): Promise<void> {
  await new Promise((resolve) => process[channel].write(text, resolve))
  await untilAsked()
}

/** Opens a cart and logs each step on both channels in turn, as an application with its own logger does. The new cart's id leaves in two writes, with a line of the other channel between them, before the answer names it as a cookie. */
async function openCartAndLogSteps(response: ServerResponse): Promise<void> {
  const cartId = randomBytes(12).toString('hex')
  issued.push(cartId)
  writeFileSync('issued.json', JSON.stringify(issued))
  await untilAsked()
  await log('stdout', '1 reads the price\n')
  await log('stderr', '2 the price is old\n')
  const start = cartId.slice(0, 9) // stop: steps
  await log('stdout', `3 opens ${start}`)
  await log('stderr', '4 the stock is low\n')
  await log('stdout', `${cartId.slice(9)} for the guest\n`)
  await log('stderr', '5 cannot save the price\n')
  answer(response, 500, {}, { 'Set-Cookie': `cart=${cartId}; Path=/` })
  await untilAsked()
  await log('stdout', '6 closes the price\n')
}

/** Opens a cart whose cookies are short enough to be words: eight digits and ten letters. */
function openCartWithShortCookies(response: ServerResponse): void {
  const cart = String(randomInt(10_000_000, 99_999_999))
  const guest = Array.from({ length: 10 }, () =>
    String.fromCharCode(97 + randomInt(26)),
  ).join('')
  issued.push(cart, guest)
  writeFileSync('issued.json', JSON.stringify(issued))
  response.setHeader('Set-Cookie', [
    `cart=${cart}; Path=/`,
    `guest=${guest}; Path=/`,
    'last=who; Path=/',
  ])
  answer(response, 201, { cart, guest })
}

/** Creates an account; its token exists from here on, and only a later sign-in answers it. */
function register(response: ServerResponse): void {
  const made = issue('account')
  accountToken = made // stop: register
  answer(response, 201, { created: true })
}

/** Registers a person with the password they typed twice, and repeats it in the log and in the answer, as a careless server does. */
async function enroll(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const { password_confirmation: repeated } = JSON.parse(
    await bodyOf(request),
  ) as { password_confirmation: string }
  console.log(`enrolling with ${repeated}`) // stop: enroll
  answer(response, 201, { welcome: repeated })
}

/** Signs a client in: with a session cookie, or with a token in the body. */
async function signIn(
  request: IncomingMessage,
  response: ServerResponse,
  withToken: boolean,
): Promise<void> {
  const { password } = JSON.parse(await bodyOf(request)) as { password: string }
  // The accepted password stands in no source, because a saved replay keeps the source as it ran.
  if (password.startsWith('another')) {
    answer(response, 401, { error: 'wrong password' })
    return
  }
  const made = issue(withToken ? 'token' : 'session')
  const setCookie = `sid=${made}; Path=/` // stop: token
  if (withToken) {
    answer(response, 200, { data: { accessToken: made } })
    return
  }
  session = made
  answer(response, 200, { ok: true }, { 'Set-Cookie': setCookie })
}

/** Gives the client a new session, as an API does after a change of rights. */
function renewSession(response: ServerResponse): void {
  const made = issue('session')
  session = made // stop: renew
  answer(response, 200, { ok: true }, { 'Set-Cookie': `sid=${made}; Path=/` })
}

/** Says what the client brought, values included, as a debug route does. */
function answerWhoAmI(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const { cookie = '', authorization = '' } = request.headers
  const brought = [cookie, authorization, request.headers['x-csrf-token'] ?? '']
  const isSignedIn = session !== '' && cookie.includes(session) // stop: who
  if (isSignedIn) session = issue('session')
  answer(
    response,
    200,
    { brought, isSignedIn },
    isSignedIn ? { 'Set-Cookie': `sid=${session}; Path=/` } : {},
  )
}

/** The things of the store, by the id the server made for each. */
const items = new Map<string, { name: string; isArchived: boolean }>()
/** The first id is one a JavaScript number cannot hold, as a database's own 64-bit ids are. */
let lastItemId = 9_007_199_254_740_992n

/** Notes what arrived as it stood on the wire, for a test to compare. */
function note(request: IncomingMessage, body: string): void {
  arrived.push({ method: request.method, url: request.url, body })
  writeFileSync('arrived.json', JSON.stringify(arrived))
}
const arrived: { method?: string; url?: string; body: string }[] = []

/** Answers JSON that is already written, so a number keeps its digits. */
function answerWritten(response: ServerResponse, json: string): void {
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(json)
}

/** Creates a thing; the server makes its id. */
function createItem(response: ServerResponse, body: string): void {
  const { name } = JSON.parse(body) as { name: string }
  lastItemId += 1n
  const itemId = String(lastItemId)
  items.set(itemId, { name, isArchived: false }) // stop: create
  answerWritten(response, `{"item":{"id":${itemId},"name":"${name}"}}`)
}

/** Archives the thing its path names. */
function archiveItem(response: ServerResponse, archivedId: string): void {
  const item = items.get(archivedId)
  if (item) item.isArchived = true // stop: archive
  answer(response, item ? 200 : 404, { archived: item?.name ?? null })
}

/** Changes the thing its body names. */
function renameItem(response: ServerResponse, body: string): void {
  // The digits are read from the text, as a parser for 64-bit ids does.
  const renamedId = /"id":(\d+)/.exec(body)?.[1] ?? ''
  const { name } = JSON.parse(body) as { name: string }
  const item = items.get(renamedId)
  if (item) item.name = name // stop: rename
  answer(response, item ? 200 : 404, item ?? null)
}

/** The routes of the store and of answers a test writes itself. */
async function answerStore(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const url = request.url ?? '/'
  const body = await bodyOf(request)
  note(request, body)
  const [, archivedId] = /^\/items\/([^/]+)\/archive$/.exec(url) ?? []
  if (archivedId !== undefined) archiveItem(response, archivedId)
  else if (url !== '/items') answerOdd(response, url, body)
  else if (request.method === 'PATCH') renameItem(response, body)
  else createItem(response, body)
}

/** Gives the headers at once, and the id once the test asks for it. */
async function answerLate(response: ServerResponse): Promise<void> {
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.flushHeaders()
  await untilAsked()
  response.end('{"id":"late-1"}')
  tellStepIsDone()
}

/** Answers what a test asks for; every other route of the store answers the request's own body again. */
function answerOdd(response: ServerResponse, url: string, body: string): void {
  if (url === '/store/long')
    // Longer than Codebook reads, and whole JSON up to there.
    answerWritten(response, `{"id":"near"}${' '.repeat(1_100_000)}`)
  else if (url === '/store/broken') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.write('{"id":"half","items":[', () => response.destroy())
  } else if (url === '/store/late') void answerLate(response)
  else if (url === '/store/secret') {
    // One value under two names, a harmless one among them.
    const made = issue('access')
    answer(response, 200, { id: made, access: { token: made } })
  } else if (url === '/store/session') {
    // A session's id is the session itself.
    const made = issue('session')
    answer(
      response,
      201,
      { id: made },
      { 'Set-Cookie': `sid=${made}; HttpOnly; Path=/` },
    )
  } else if (url === '/store/taken')
    // Names the thing that was there before.
    answer(response, 409, { error: 'taken', id: 3 })
  else if (url === '/store/new') answer(response, 200, { id: issue('id') })
  else if (url.startsWith('/store/keep/'))
    // What was a plain id until now becomes the client's session.
    answer(
      response,
      200,
      {},
      { 'Set-Cookie': `sid=${url.slice('/store/keep/'.length)}; Path=/` },
    )
  else answerWritten(response, body || '{}')
}

createServer((request, response) => {
  const url = request.url ?? '/'
  if (/^\/(?:items|store)/.test(url)) void answerStore(request, response)
  else if (url === '/cart') openCart(response)
  else if (url === '/cart/form') openCart(response, true)
  else if (url === '/cart/late')
    void untilAsked().then(() => {
      openCart(response)
      tellStepIsDone()
    })
  else if (url === '/next') takeNextStep(response)
  else if (url === '/cart/steps') void openCartAndLogSteps(response)
  else if (url === '/cart/short') openCartWithShortCookies(response)
  else if (url === '/tokens')
    answer(response, 200, {
      accessToken: issue('access'),
      csrfToken: issue('csrf'),
      refreshToken: issue('refresh'),
    })
  else if (url === '/register') register(response)
  else if (url === '/enroll') void enroll(request, response)
  else if (url === '/account')
    answer(response, 200, { data: { accessToken: accountToken } })
  else if (url === '/login') void signIn(request, response, false)
  else if (url === '/token') void signIn(request, response, true)
  else if (url === '/renew') renewSession(response)
  else if (url === '/who') answerWhoAmI(request, response)
  else answer(response, 404, { error: 'no route' })
}).listen(settings.port, '127.0.0.1')
