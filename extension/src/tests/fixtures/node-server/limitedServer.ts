// Test-only HTTP server whose one route limits its own work in time (Cycle 0203); it never ships (package.test.mjs checks the VSIX).
// Without a debugger it answers 200 in a few milliseconds; once `limitMs` passed it answers 500 with `TIMEOUT`, as an application with an AbortSignal.timeout around its work does.
// The tests copy its compiled file into a new folder, so it imports only Node.js built-ins.
import { readFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'

const settings = JSON.parse(readFileSync('fixture-server.json', 'utf8')) as {
  port: number
  limitMs: number
}

/** Looks a price up as a database would: a moment later, and not at all once the request's time is over. */
async function lookUp(price: number, limit: AbortSignal): Promise<number> {
  await delay(1, undefined, { signal: limit })
  return price
}

/** Adds an order up in three steps, all within the request's own limit. */
async function answerOrder(response: ServerResponse): Promise<void> {
  const limit = AbortSignal.timeout(settings.limitMs)
  let status = 200
  let body: unknown
  try {
    const pen = await lookUp(3, limit)
    console.log(`pen ${pen}`) // stop: pen
    const paper = await lookUp(5, limit)
    console.log(`paper ${paper}`) // stop: paper
    const total = pen + (await lookUp(paper, limit))
    console.log(`total ${total}`) // stop: total
    body = { total: await lookUp(total, limit) }
  } catch {
    status = 500
    body = { error: 'TIMEOUT' }
  }
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}

createServer((_request, response) => void answerOrder(response)).listen(
  settings.port,
  '127.0.0.1',
)
