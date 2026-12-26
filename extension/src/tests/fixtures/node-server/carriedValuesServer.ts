// Test-only HTTP server for the node-server runs whose later requests need a cookie or a token of an earlier answer (Cycle 0205); it never ships (package.test.mjs checks the VSIX).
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

createServer((request, response) => {
  const url = request.url ?? '/'
  if (url === '/cart') openCart(response)
  else if (url === '/cart/form') openCart(response, true)
  else if (url === '/cart/late') setTimeout(() => openCart(response), 400)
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
