import type { ConfiguredStudy } from '../configuredStudySchemas'

import { mayHoldUnmetDeclarations } from './mayHoldUnmetDeclarations'

/**
 * Says whether a learning step may point at a saved run's result: a complete run, or a run that went to its verified result without something it had declared (formats 31 and 32).
 * Why it exists: the result was observed either way; what is missing is named beside it. Called by {@link validateConfiguredStudyEvidence}, which also asks for the verified operation result.
 * @param study - The saved study's format and outcome.
 * @returns `true` for a `demonstrated` study and for a `partial` one of format 31 or 32.
 * @example isResultReferable({ version: 31, finalOutcome: 'partial' }) // => true
 */
export function isResultReferable(
  study: Pick<ConfiguredStudy, 'version' | 'finalOutcome'>,
): boolean {
  return (
    study.finalOutcome === 'demonstrated' ||
    (mayHoldUnmetDeclarations(study.version) &&
      study.finalOutcome === 'partial')
  )
}
