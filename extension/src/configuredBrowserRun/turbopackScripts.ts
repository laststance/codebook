import { join } from 'node:path'

import { TURBOPACK_PROOF_LIMIT_MS } from '../constants'
import type { CdpScriptId, Participant } from '../domainTypes'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { readTurbopackChunk } from '../utils/readTurbopackChunk'
import { refusedPause, type TurbopackRefusal } from '../utils/turbopackRefusal'
import {
  turbopackScriptOf,
  type TurbopackScript,
} from '../utils/turbopackScriptOf'

import type { PageStopsHost } from './pageStopsHost'

/** A script with its map, or why nothing in it can be proven. */
type ReadScript = { kind: 'script'; script: TurbopackScript } | TurbopackRefusal

/**
 * Reads the scripts of a Turbopack run in which stops stand, each once.
 *
 * Why it exists: parsing a large chunk takes a second on a busy machine, and the line of a stop can run hundreds of times before the hit that counts. The server is held at the first line of such a chunk anyway ({@link ChunkStarts}), so the chunk is read there and the hit finds it.
 * Created by {@link PageStops}; asked by {@link ChunkStarts} and {@link TurbopackModules}.
 * @example await scripts.inTime('server', '1904') // => { kind: 'script', script: { chunkPath: '/shop/.next/dev/server/chunks/ssr/_1p._.js', … } }
 */
export class TurbopackScripts {
  /** What was read, or is being read, by the runtime and its own id of the script. */
  private readonly known = new Map<string, Promise<ReadScript>>()

  constructor(private readonly host: PageStopsHost) {}

  /** The folder Next builds into, absolute. */
  get buildFolder(): string {
    const { packageRoot, buildFolder } = this.host.nextPackageOrRoot
    return join(packageRoot, buildFolder)
  }

  /** Reads a script the first time it is asked for. @example void scripts.scriptOf('server', '1904') // read ahead of the hit */
  scriptOf(name: Participant, scriptId: CdpScriptId): Promise<ReadScript> {
    const key = `${name}:${scriptId}`
    const known = this.known.get(key)
    if (known) return known
    const reading = this.read(name, scriptId).catch((error: unknown) => {
      // Whoever reads ahead waits for no answer; the reason stays for the hit.
      return refusedPause('files-unreadable', String(error))
    })
    this.known.set(key, reading)
    return reading
  }

  /**
   * Gives a script to a hit, which cannot wait for ever: the learner's turn passes meanwhile. A read that goes on is there for the next hit.
   * Called by {@link TurbopackModules} at each hit.
   */
  async inTime(name: Participant, scriptId: CdpScriptId): Promise<ReadScript> {
    try {
      return await awaitResponse(
        this.scriptOf(name, scriptId),
        'the script behind a hit',
        this.host.abort.signal,
        TURBOPACK_PROOF_LIMIT_MS,
      )
    } catch (error) {
      if (!(error instanceof WaitTimeoutError)) throw error
      return refusedPause(
        'script-too-slow',
        `Not read within ${TURBOPACK_PROOF_LIMIT_MS} ms`,
      )
    }
  }

  private async read(
    name: Participant,
    scriptId: CdpScriptId,
  ): Promise<ReadScript> {
    const { cdp, scriptUrls } = this.host.participants[name]
    const scriptUrl = scriptUrls.get(scriptId)
    if (!cdp || scriptUrl === undefined)
      return refusedPause('address-unknown', `Script ${scriptId}`)
    const { scriptSource: scriptText } = await cdp.requestQuietly(
      'Debugger.getScriptSource',
      { scriptId },
    )
    const files = await readTurbopackChunk(
      { scriptText, scriptUrl, buildFolder: this.buildFolder },
      this.host.abort.signal,
    )
    return files.kind === 'refused'
      ? files
      : turbopackScriptOf({ scriptText, scriptUrl, ...files })
  }
}
