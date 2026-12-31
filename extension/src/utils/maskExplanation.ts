import type { ExplainNodeHistoryInput } from '../schemas'

/** An explanation as `codebook_explain_node_history` takes it. */
type OfferedContent = ExplainNodeHistoryInput['content']

/** The entry of the history that a step cites. */
type CitedEntry = OfferedContent['steps'][number]['reference']

/**
 * Gives each id of an explanation the one it is saved under: its own, or one of Codebook's when what the learner typed stands in it.
 * Called by {@link maskExplanation}. An id may hold letters, digits, `-` and `_` alone, so a hidden one cannot be written as `[masked]`.
 * @param content - The explanation as the chat wrote it.
 * @param mask - Hides what the learner typed.
 * @returns The saved id by the written one.
 * @example savedIdsOf(content, mask).get('hunter2-popup') // => 'hidden-1'
 */
function savedIdsOf(
  { participants, steps }: OfferedContent,
  mask: (text: string) => string,
): ReadonlyMap<string, string> {
  const written = new Set([
    ...participants.map(({ id }) => id),
    ...steps.flatMap(({ id, from, to }) => [id, from, to]),
  ])
  const saved = new Map<string, string>()
  let hidden = 0
  for (const id of written) {
    if (mask(id) === id) {
      saved.set(id, id)
      continue
    }
    // An id that the chat gave to something else stays with it.
    do hidden += 1
    while (written.has(`hidden-${hidden}`))
    saved.set(id, `hidden-${hidden}`)
  }
  return saved
}

/**
 * Gives the entry that a step cites the kind it was written with: a typed value may spell it (`stop`, `result`), and hidden it is no kind that the save takes.
 * Called by {@link maskExplanation} for each step.
 * @param masked - The cited entry with the typed values hidden.
 * @param written - The same one as the chat wrote it.
 * @returns The step's `reference`; nothing for a step that cites none.
 * @example withWrittenKind({ type: '[masked]', sequence: 4 }, { type: 'stop', sequence: 4 }) // => { reference: { type: 'stop', sequence: 4 } }
 */
function withWrittenKind(
  masked: CitedEntry,
  written: CitedEntry,
): { reference?: CitedEntry } {
  return masked && written
    ? { reference: Object.assign({ ...masked }, { type: written.type }) }
    : {}
}

/**
 * Hides what the learner typed in secret in an explanation, and leaves it one that can be saved.
 *
 * Why it exists: a typed value may spell one of Codebook's own words (`observed`), or stand in the name that the chat gave to a participant (`extension`). Hidden like a sentence, the word is none that the save takes and the name is no id, so an explanation without a fault was refused.
 * Called by {@link StudyService.explainNodeHistory} for the histories of a server and of an extension.
 * @param written - The explanation as the chat wrote it.
 * @param mask - Hides what the learner typed, in a text and in everything below a value.
 * @returns The explanation with the typed values hidden: each step keeps the word for what it stands on, and an id that holds a typed value is replaced everywhere by the same other one.
 * @example maskExplanation({ ...content, participants: [{ id: 'hunter2', label: 'hunter2' }] }, mask).participants // => [{ id: 'hidden-1', label: '[masked]' }]
 */
export function maskExplanation(
  written: OfferedContent,
  mask: <Value>(value: Value) => Value,
): OfferedContent {
  const masked = mask(written)
  const saved = savedIdsOf(written, mask)
  const savedIdOf = (id: string): string => saved.get(id) ?? id
  return {
    ...masked,
    participants: written.participants.map(({ id }, index) => ({
      ...masked.participants[index]!,
      id: savedIdOf(id),
    })),
    steps: written.steps.map(
      ({ id, from, to, evidence, reference }, index) => ({
        ...masked.steps[index]!,
        id: savedIdOf(id),
        from: savedIdOf(from),
        to: savedIdOf(to),
        evidence,
        // The kind of a cited entry is one of Codebook's words too.
        ...withWrittenKind(masked.steps[index]!.reference, reference),
      }),
    ),
  }
}
