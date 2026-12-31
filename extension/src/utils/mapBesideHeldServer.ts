import { setTimeout as sleep } from 'node:timers/promises'

import { REPOSITORY_MAP_LIMIT_BYTES } from '../constants'

import { readCappedBody } from './readCappedBody'
import {
  isMapOfPageRequest,
  turbopackMapOfRequest,
} from './turbopackMapOfRequest'

/** How often it is looked at whether the server stands by now. */
const HELD_POLL_MS = 25

/** Gives the address of a path at the application's server; nothing for one that leads elsewhere (`//other.example/…`) or cannot be read. */
function addressAt(serverOrigin: string, path: string): string | undefined {
  const address = URL.parse(path, serverOrigin)
  return address?.origin === new URL(serverOrigin).origin
    ? address.href
    : undefined
}

/** Asks the application's server for a map, as the debugger would. @returns `undefined` for every other answer than the map, and for one that is too large to be held. */
async function mapOfServer(
  url: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    const response = await fetch(url, { redirect: 'manual', signal })
    return response.status === 200
      ? await readCappedBody(response, REPOSITORY_MAP_LIMIT_BYTES)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Answers the debugger's request for the map of a page's script: with what the application's server sends, or with the file of the build while that server stands at a stop.
 *
 * Why it exists: before each script the page waits until the debugger has its map, and a server that stands at a stop of the learner sends none; the page then stands too, draws nothing, and passes its own stop once the debugger waits no longer (seen in VS Code 1.151.1). While the server runs, only it knows which map belongs to which script. It can come to stand after it was asked, and before it answers, as while it draws the page; and it can go on while the file is still waited for, which a rebuild may be writing.
 * Called by the run's listener on `[::1]` ({@link startIpv6LoopbackForwarder}), which `localhost` reaches first on macOS and Windows; the debugger asks from its own process, so an answer in the page's network would not reach it.
 * @param path - The path of the request, as it was sent.
 * @param run - The origin the server listens on, the folder Next builds into, whether the server stands now, and the run's signal.
 * @returns The map's text; `undefined` for everything that is the server's to answer.
 * @example await mapBesideHeldServer('/_next/static/chunks/_1p._.js.map', run) // => '{"version":3,"sections":[…'
 */
export async function mapBesideHeldServer(
  path: string,
  {
    serverOrigin,
    buildFolder,
    isServerHeld,
    signal,
  }: {
    serverOrigin: string
    buildFolder: string
    isServerHeld: () => boolean
    signal: AbortSignal
  },
): Promise<string | undefined> {
  const address = addressAt(serverOrigin, path)
  if (address === undefined || !isMapOfPageRequest(path)) return undefined
  const asking = new AbortController()
  const asked = AbortSignal.any([signal, asking.signal])
  const keptMap = async (): Promise<{ text?: string } | undefined> => {
    if (!isServerHeld()) return undefined
    const text = await turbopackMapOfRequest(path, buildFolder, asked)
    // A server that went on meanwhile sends the map itself.
    return text !== undefined && isServerHeld() ? { text } : undefined
  }
  const answer = mapOfServer(address, asked).then(async (text) => ({
    text: text ?? (await keptMap())?.text,
  }))
  try {
    for (;;) {
      const isAskedOfDisk = isServerHeld()
      const map = await Promise.race([
        answer,
        isAskedOfDisk ? keptMap() : sleep(HELD_POLL_MS, undefined),
      ])
      if (map) return map.text
      // What the build folder lacks only the server has.
      if (isAskedOfDisk && isServerHeld()) return (await answer).text
    }
  } finally {
    asking.abort()
  }
}
