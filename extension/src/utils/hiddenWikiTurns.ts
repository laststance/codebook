import { ownPathsOfWikiTurn, type WikiTurn } from './storedWikiConversation'

/**
 * Tells which turns of a conversation may be neither shown nor told to the model: each that read a file the Wiki does not allow now, and every turn after it.
 *
 * Why every later one: the model was told the answers before, so a later answer can repeat what the file said while it names other files. Only a question asked while those turns were hidden already was told none of them (`toldAfter`).
 * A turn that is no longer stored counts too: the oldest one keeps its files (`formerReads`).
 * Called by the Wiki reader for the page and for the next question, and by {@link answerDeepWikiQuestionWithPrompt}.
 *
 * @param turns - The turns, oldest first.
 * @param allowedPaths - The files the present Wiki allows ({@link allowedWikiPaths}).
 * @returns The ids of the hidden turns, those no longer stored among them, so the next question is told nothing after the last of them.
 * @example hiddenWikiTurns([turnFromA, turnFromB], new Set(['b.ts'])) // => Set { 1, 2 }
 */
export function hiddenWikiTurns(
  turns: readonly Pick<
    WikiTurn,
    'id' | 'readSources' | 'citations' | 'toldAfter' | 'formerReads'
  >[],
  allowedPaths: ReadonlySet<string>,
): Set<number> {
  const barred = turns
    .flatMap((turn) => [
      ...(turn.formerReads ?? []),
      ...ownPathsOfWikiTurn(turn).map((path) => ({ path, turn: turn.id })),
    ])
    .filter(({ path }) => !allowedPaths.has(path))
    .map(({ turn }) => turn)
  const told = turns
    .filter(({ id, toldAfter = 0 }) =>
      barred.some((barredId) => barredId < id && barredId > toldAfter),
    )
    .map(({ id }) => id)
  return new Set([...barred, ...told].sort((first, second) => first - second))
}
