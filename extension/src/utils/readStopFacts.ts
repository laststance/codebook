import type { LldbStopReading } from '../vscodeRustLldbDebugger'

import type { NodeTestFact } from './inspectNodeTestVariables'
import type { CheckedRustStop } from './planRustTestExecution'

/** A required inspection without a value, as `value:<path>`, and why, as the end of a sentence that names it. */
export type MissingFact = { fact: string; why: string }

/** What a declared stop under a debugger of Codebook's own told, before its replay is recorded. */
type StopFacts<Variable> = {
  /** What the run hands on: the facts, the required ones without a value, those of them that were only not set, and why the others could not be read. */
  reading: LldbStopReading & { factsNotSet: string[] }
  /** The variables that were read, in the order the article asks for them. */
  declared: Variable[]
  missing: MissingFact[]
}

/**
 * Reads what a declared stop asks for, and sorts out what is missing: a variable the program had not set yet from one that Codebook could not read.
 *
 * Why it exists: a chat goes on differently in the two cases, and every debugger of Codebook's own has to tell them apart in the same words.
 * Called by {@link readBashStop} and {@link readPhpStop} at each declared stop.
 *
 * @param inspections - What the stop declares.
 * @param at - Gives the variable a path names, or why there is none: "was not set at this stop", or a reason that begins with "could not".
 * @param displayOf - The value as the chat reads it.
 * @returns The facts, the variables they came from, and the required ones without a value.
 * @example (await readStopFacts(stop.inspections, at, ({ value }) => value)).reading.facts // => [{ path: '$sum', mode: 'value', display: '480', type: 'int' }]
 */
export async function readStopFacts<Variable extends { type: string }>(
  inspections: CheckedRustStop['inspections'],
  at: (path: string) => Promise<{ variable: Variable } | { missing: string }>,
  displayOf: (variable: Variable) => string,
): Promise<StopFacts<Variable>> {
  const facts: NodeTestFact[] = []
  const missing: MissingFact[] = []
  const declared: Variable[] = []
  for (const { path, mode, required } of inspections) {
    const inspection = await at(path)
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
  return {
    declared,
    missing,
    reading: {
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
    },
  }
}
