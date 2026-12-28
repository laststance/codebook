import { z } from 'zod'

import {
  WIKI_CONVERSATION_LIMIT_BYTES,
  WIKI_CONVERSATION_TURN_LIMIT,
} from '../constants'

const citationSchema = z.object({
  path: z.string(),
  line: z.number().int().positive(),
  endLine: z.number().int().positive().optional(),
  sha256: z.string(),
})
const turnSchema = z.object({
  id: z.number().int().positive(),
  question: z.string(),
  askedAt: z.string(),
  state: z.enum(['running', 'done', 'stopped', 'failed', 'handed-over']),
  /** What a running question does now. */
  phase: z.enum(['choosing-files', 'answering']).optional(),
  /** The answer so far: the model's Markdown with its checked marks. */
  text: z.string(),
  /** The cited lines by the mark the answer cites them with: `S1:21`. */
  citations: z.record(z.string(), citationSchema),
  readSources: z.array(
    z.object({
      path: z.string(),
      sha256: z.string(),
      shown: z.number(),
      total: z.number(),
    }),
  ),
  notSeen: z.object({
    names: z.array(z.string()),
    withheldNames: z.array(z.string()),
    changedPaths: z.array(z.string()),
    changedCount: z.number().optional(),
    tooLarge: z
      .object({ paths: z.array(z.string()), count: z.number() })
      .optional(),
    droppedMarks: z.number(),
  }),
  /** Why the question was not answered, or where it waits. */
  note: z.string().optional(),
  /** The last turn that was hidden when this question was asked; the model was told only turns after it. */
  toldAfter: z.number().int().optional(),
  /** Kept by the oldest turn: the files that turns before it were written from, which are no longer stored, each with the last such turn. A turn that is still here can repeat them. */
  formerReads: z
    .array(z.object({ path: z.string(), turn: z.number().int().positive() }))
    .optional(),
})

/** The editor's model a learner picked: two vendors can offer one of the same id. */
const modelSchema = z.object({ vendor: z.string(), id: z.string() })
/** What the editor's workspace storage holds of one conversation; each turn is read by itself. */
const conversationSchema = z.object({
  turns: z.array(z.unknown()),
  model: modelSchema.optional().catch(undefined),
})

export type WikiModelChoice = z.infer<typeof modelSchema>
/** What a conversation keeps over an editor restart. */
export type StoredWikiConversation = {
  turns: readonly WikiTurn[]
  model?: WikiModelChoice
}
/** One question of a Wiki conversation with what came of it. */
export type WikiTurn = z.infer<typeof turnSchema>
/** Lines of a file an answer cites, with the file's hash when it was read. */
export type WikiCitation = z.infer<typeof citationSchema>

/** Reads one stored turn. A question that ran when the editor closed is stopped. Called by {@link storedWikiConversationOf}. @returns The turn; an empty list for one that no longer has the stored form. */
function storedTurnOf(value: unknown): WikiTurn[] {
  const { success, data } = turnSchema.safeParse(value)
  if (!success) return []
  if (data.state !== 'running') return [data]
  const { phase: _phase, ...turn } = data
  return [{ ...turn, state: 'stopped' as const }]
}

/**
 * Reads the conversation an earlier editor session stored, with the model the learner picked for it.
 * Called by {@link createWikiConversation} once per output folder.
 * @param stored - What the editor's workspace storage holds.
 * @returns The turns in order and the model; no turns when nothing readable is stored.
 * @example storedWikiConversationOf(undefined) // => { turns: [] }
 */
export function storedWikiConversationOf(
  stored: unknown,
): StoredWikiConversation {
  const { success, data } = conversationSchema.safeParse(stored)
  if (!success) return { turns: [] }
  return {
    turns: data.turns.flatMap(storedTurnOf),
    ...(data.model ? { model: data.model } : {}),
  }
}

/** Cuts a turn that alone is over {@link WIKI_CONVERSATION_LIMIT_BYTES}: its answer first, whose excerpt ids can stand for long paths, then its note. A citation goes with its mark. Called by {@link newestWikiTurns}. @example turnWithinLimit(turn).text.length // => at most what fits */
function turnWithinLimit(turn: WikiTurn): WikiTurn {
  const isShort = (candidate: WikiTurn): boolean =>
    Buffer.byteLength(JSON.stringify(candidate)) <=
    WIKI_CONVERSATION_LIMIT_BYTES
  let cut = turn
  while (!isShort(cut) && cut.text) {
    const text = cut.text.slice(0, Math.floor(cut.text.length / 2))
    cut = {
      ...cut,
      text,
      citations: Object.fromEntries(
        Object.entries(cut.citations).filter(([mark]) =>
          text.includes(`[[${mark}]]`),
        ),
      ),
    }
  }
  while (!isShort(cut) && cut.note)
    cut = { ...cut, note: cut.note.slice(0, Math.floor(cut.note.length / 2)) }
  return cut
}

/** Hands the files of a turn that leaves on to the next one, with those it was handed itself. Of a file that several turns read the last one counts: whoever was told an earlier one after it was told the last too. The next turn stays the same object, as a running one is written on. Called by {@link newestWikiTurns}. */
function handReadsOn(leaving: WikiTurn, next: WikiTurn): void {
  const turnByPath = new Map(
    leaving.formerReads?.map(({ path, turn }) => [path, turn]),
  )
  for (const path of ownPathsOfWikiTurn(leaving))
    turnByPath.set(path, leaving.id)
  if (turnByPath.size)
    next.formerReads = Array.from(turnByPath, ([path, turn]) => ({
      path,
      turn,
    }))
}

/** Tells whether turns take more than a conversation may keep. Called by {@link newestWikiTurns}. */
function isOverLimit(turns: readonly WikiTurn[]): boolean {
  if (turns.length > WIKI_CONVERSATION_TURN_LIMIT) return true
  const bytes = turns.map((turn) => Buffer.byteLength(JSON.stringify(turn)))
  return (
    bytes.reduce((sum, size) => sum + size, 0) > WIKI_CONVERSATION_LIMIT_BYTES
  )
}

/**
 * Leaves out the oldest turns until the rest is within {@link WIKI_CONVERSATION_TURN_LIMIT} turns and {@link WIKI_CONVERSATION_LIMIT_BYTES}; the newest stays, cut when it alone is too long. The files of a turn that leaves go to the oldest that stays, so an answer after it is still hidden when one of them is left out of the Wiki ({@link hiddenWikiTurns}).
 * Called by {@link createWikiConversation} whenever a turn is added or ends.
 * @param turns - The turns, oldest first.
 * @returns The turns to keep.
 * @example newestWikiTurns(twentyOneTurns).length // => 20
 */
export function newestWikiTurns(turns: readonly WikiTurn[]): WikiTurn[] {
  const kept = [...turns]
  const newest = kept.at(-1)
  // A running turn is written on, so it stays the same object; it is cut when it ends.
  if (newest && newest.state !== 'running')
    kept[kept.length - 1] = turnWithinLimit(newest)
  while (kept.length > 1 && isOverLimit(kept)) {
    const leaving = kept.shift()!
    handReadsOn(leaving, kept[0]!)
  }
  // The files it was handed count too.
  const [only] = kept
  return kept.length === 1 && only!.state !== 'running'
    ? [turnWithinLimit(only!)]
    : kept
}

/** Lists the files a turn itself was written from or cites. Called by {@link hiddenWikiTurns} and {@link pathsOfWikiTurn}. @example ownPathsOfWikiTurn(turn) // => ['src/a.ts'] */
export function ownPathsOfWikiTurn(
  turn: Pick<WikiTurn, 'readSources' | 'citations'>,
): string[] {
  return [...turn.readSources, ...Object.values(turn.citations)].map(
    ({ path }) => path,
  )
}

/** Lists every file that decides whether a turn and those after it may still be shown and told: its own, and those of turns no longer stored that it keeps. Called by the Wiki reader and by {@link answerDeepWikiQuestionWithPrompt}. @example pathsOfWikiTurn(turn) // => ['src/a.ts', 'src/former.ts'] */
export function pathsOfWikiTurn(
  turn: Pick<WikiTurn, 'readSources' | 'citations' | 'formerReads'>,
): string[] {
  return [
    ...ownPathsOfWikiTurn(turn),
    ...(turn.formerReads ?? []).map(({ path }) => path),
  ]
}
