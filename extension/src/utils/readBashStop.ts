import type { DebugProtocol } from '@vscode/debugprotocol'

import type { BashStopValues, ShownBashVariable } from '../bashStopValues'
import { REPOSITORY_LITERAL_LIMIT_CHARS } from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { buildBashStopSnapshot } from './buildBashStopSnapshot'
import type { NodeTestFact } from './inspectNodeTestVariables'
import type { CheckedRustStop } from './planRustTestExecution'

/** What a declared stop of a Bash run told. */
type BashStopReading = {
  facts: NodeTestFact[]
  /** The required inspections that gave no value, as `value:<path>`. */
  unavailable: string[]
  /** Those of them that were only not set. */
  factsNotSet: string[]
  /** Why, for the ones Codebook could not read; absent when each was only not set. */
  unavailableReason?: string
  /** Present while a history records the run. */
  replaySnapshot?: ReplayDebugSnapshot
}

/** An array as the chat reads it: `([0]="a b" [1]="c")`, or its size when that is too long. */
function displayOf(variable: ShownBashVariable): string {
  if (variable.type !== 'array') return variable.value
  const elements = variable.children.map(
    ({ name, value }) => `${name}=${value}`,
  )
  const written = `(${elements.join(' ')})`
  return written.length <= REPOSITORY_LITERAL_LIMIT_CHARS
    ? written
    : `${variable.value} elements`
}

/**
 * Reads what a declared stop asks for from the waiting shell, and records the stop for the replay.
 * Called by {@link OwnedBashScriptRun} at each declared stop, before the run reads as paused.
 * @param input - The paused script's values and stack, the stop, the cited text and, while a history records the run, `records: true`.
 * @returns The facts, the required ones without a value and why, and the replay's snapshot: the scopes that stand open in the editor, and what the article asks for beside them.
 * @example (await readBashStop(input)).facts // => [{ path: 'usage', mode: 'value', display: '"usage: dw effort"', type: 'text' }]
 */
export async function readBashStop(input: {
  values: BashStopValues
  frames: readonly DebugProtocol.StackFrame[]
  /** Whether Bash named more frames below these. */
  moreFrames: boolean
  stop: Pick<CheckedRustStop, 'citedPath' | 'hash' | 'inspections'>
  sourceText: string
  workspaceRoot: string
  hideRoots: (text: string) => string
  hidePathRoots: (text: string) => string
  records: boolean
}): Promise<BashStopReading> {
  const { values, stop } = input
  const facts: NodeTestFact[] = []
  const missing: Array<{ fact: string; why: string }> = []
  const declared: ShownBashVariable[] = []
  for (const { path, mode, required } of stop.inspections) {
    const inspection = await values.at(path)
    if ('missing' in inspection) {
      if (required)
        missing.push({ fact: `${mode}:${path}`, why: inspection.missing })
      continue
    }
    const { variable } = inspection
    declared.push(variable)
    const { type } = variable
    facts.push({
      path,
      mode,
      display: mode === 'type' ? type : displayOf(variable),
      type,
    })
  }
  const unread = missing.filter(({ why }) => why.startsWith('could not'))
  const reading: BashStopReading = {
    facts,
    unavailable: missing.map(({ fact }) => fact),
    factsNotSet: missing
      .filter((inspection) => !unread.includes(inspection))
      .map(({ fact }) => fact),
    ...(unread.length > 0
      ? {
          unavailableReason: unread
            .map(({ fact, why }) => `${fact} ${why}.`)
            .join(' '),
        }
      : {}),
  }
  if (!input.records) return reading
  const scopes: Array<{ name: string; variables: ShownBashVariable[] }> = []
  for (const { name, isFolded, read } of await values.scopes())
    if (!isFolded) scopes.push({ name, variables: await read() })
  const replaySnapshot = buildBashStopSnapshot({
    ...input,
    scopes,
    declared,
    source: { path: stop.citedPath, hash: stop.hash, text: input.sourceText },
    missing,
  })
  return { ...reading, ...(replaySnapshot ? { replaySnapshot } : {}) }
}
