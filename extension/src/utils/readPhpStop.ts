import { PHP_DATA_SET_MAX_CHARS } from '../constants'
import type { PausedPhp, PhpStopReader } from '../phpDebugTypes'
import type { PhpRunMask } from '../phpTestRuntimeTypes'
import type { LldbStopReading } from '../vscodeRustLldbDebugger'

import { PhpReaderFailure } from './askPhpReader'
import { buildPhpStopSnapshot, type PhpLocals } from './buildPhpStopSnapshot'
import { cutTextToLength } from './cutTextToLength'
import type { CheckedRustStop } from './planRustTestExecution'
import { readStopFacts } from './readStopFacts'

/** Lists the variables of the paused function, or says why the reader could not. Called by {@link readPhpStop}. */
async function readLocals(reader: PhpStopReader): Promise<PhpLocals> {
  try {
    const [locals] = await reader.scopes(0)
    return { variables: (await locals?.read()) ?? [] }
  } catch (error) {
    if (!(error instanceof PhpReaderFailure)) throw error
    return {
      variables: [],
      unavailable: `The variables could not be read: ${error.message}.`,
    }
  }
}

/** The name of a data set as a stop keeps it: hidden first and then cut, so no half of a secret is left at its end. Called by {@link readPhpStop}. */
function shownDataSet(dataSet: string, mask: PhpRunMask): string {
  const shown = mask.hide(dataSet)
  return shown.length <= PHP_DATA_SET_MAX_CHARS
    ? shown
    : `${cutTextToLength(shown, PHP_DATA_SET_MAX_CHARS - 1)}…`
}

/**
 * Reads what a declared stop asks for from a paused PHP, and records the stop for the replay.
 * Called by the php-test run at each declared stop, before the run reads as paused.
 * @param input - The pause, the stop, the cited text, the run's mask and, while a history records the run, `records: true`.
 * @returns The facts, the required ones without a value and why, the data set the stop was reached in, and the replay's snapshot: the variables of the paused function, and what the article asks for beside them.
 * @throws When the process does not stand at this pause any more.
 * @example (await readPhpStop(input)).facts // => [{ path: "$data['title']", mode: 'value', display: "'tea'", type: 'string' }]
 */
export async function readPhpStop(input: {
  paused: PausedPhp
  stop: Pick<CheckedRustStop, 'citedPath' | 'hash' | 'inspections'>
  sourceText: string
  workspaceRoot: string
  mask: PhpRunMask
  records: boolean
}): Promise<LldbStopReading> {
  const { paused, stop, mask } = input
  const { reading, declared, missing } = await readStopFacts(
    stop.inspections,
    (path) => paused.reader.at(path),
    ({ value }) => value,
  )
  const dataSet = paused.runningTest?.dataSet
  const stopReading: LldbStopReading = {
    ...reading,
    ...(dataSet === undefined ? {} : { dataSet: shownDataSet(dataSet, mask) }),
  }
  if (!input.records) return stopReading
  const replaySnapshot = await buildPhpStopSnapshot({
    frames: paused.frames,
    locals: await readLocals(paused.reader),
    declared,
    source: { path: stop.citedPath, hash: stop.hash, text: input.sourceText },
    missing,
    workspaceRoot: input.workspaceRoot,
    mask,
  })
  return { ...stopReading, ...(replaySnapshot ? { replaySnapshot } : {}) }
}
