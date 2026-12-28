import { once } from 'node:events'
import { createServer } from 'node:net'

import { listenOnLoopback } from '../ownDebugServer'

import { ownedDevelopmentPortState } from './ownedDevelopmentPorts'

/**
 * Finds a port of 127.0.0.1 that nothing listens on and no run of this window has claimed.
 *
 * Why it exists: a Laravel page is served at a port of the run's own, since the one of `APP_URL` can be the learner's own server's. The system gives the ports it hands out in a wide range, so another program seldom gets the same one in the second before PHP listens; when it does, PHP says so and the run fails with its sentence.
 * Called by the adapter of a Laravel page right before it starts Vite.
 * @returns The port.
 * @example await freeLoopbackPort() // => 52114
 */
export async function freeLoopbackPort(): Promise<number> {
  const listener = createServer()
  const port = await listenOnLoopback(listener)
  listener.close()
  await once(listener, 'close')
  return ownedDevelopmentPortState(port) === undefined
    ? port
    : freeLoopbackPort()
}
