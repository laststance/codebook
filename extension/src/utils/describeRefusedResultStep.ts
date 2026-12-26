/**
 * Words the refusal of a learning summary's step that cites the run's result (`terminalReference`) and may not; thrown by {@link StudyService.explain}.
 * It names the step, because a summary has several and the chat otherwise corrects a step that was right: a `source-derived` step that cited the result cost one chat six minutes of search in the help.
 * @param position - The step's place in the summary, counted from 1.
 * @param step - The step's own id and the evidence it claims.
 * @returns The sentence: which step, what is wrong with it, and what to write instead.
 * @example
 * describeRefusedResultStep(5, { id: 'mechanism', evidence: 'source-derived' })
 * // => 'Step 5 ("mechanism") cites the run’s result with evidence source-derived, but only an observed step may cite it. …'
 */
export function describeRefusedResultStep(
  position: number,
  step: { id: string; evidence: string },
): string {
  const name = `Step ${position} ("${step.id}")`
  // The result proves what was seen on the page, never a reading of the source.
  if (step.evidence !== 'observed')
    return `${name} cites the run’s result with evidence ${step.evidence}, but only an observed step may cite it. Cite the snapshot whose source the step was read from, or write it with evidence unknown and no reference.`
  return `${name} cites a result this run does not have. Copy the run resource’s terminalReference (kind, configurationHash, captureHash) as it stands once the run has stopped; when the resource gives none, write the step with evidence unknown and no reference.`
}
