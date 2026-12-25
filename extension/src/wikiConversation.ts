import type * as vscode from 'vscode'

import {
  WIKI_CONVERSATION_ABSENCE_LIMIT_MS,
  WIKI_CONVERSATION_STATE_KEY_PREFIX,
  WIKI_CONVERSATION_TEXT_GATHER_MS,
  WIKI_CONVERSATION_WAIT_MS,
  WIKI_PAGE_RETURN_LIMIT_MS,
  WIKI_TURN_LIMIT_MS,
} from './constants'
import {
  newestWikiTurns,
  storedWikiConversationOf,
  type StoredWikiConversation,
  type WikiModelChoice,
  type WikiTurn,
} from './utils/storedWikiConversation'

/** What a question's answer comes to: its text and sources, or the sentence that says in which chat the question waits. */
export type WikiTurnResult =
  | Pick<WikiTurn, 'text' | 'citations' | 'readSources' | 'notSeen'>
  | { handoff: string }

/** What a running question hands to the code that answers it. */
export type WikiTurnRun = {
  /** Ends when the learner stops the question, no page waits for it any more, or its time is over. */
  signal: AbortSignal
  /** The turns before this one the model may be told, oldest first. */
  earlierTurns: readonly WikiTurn[]
  /** Tells whether a page still shows the question: one waits for its answer, or comes back within {@link WIKI_PAGE_RETURN_LIMIT_MS} from the answer it got. A question goes on for a while after its page went, but no chat of the editor is opened for it. */
  isWatched(): Promise<boolean>
  /** Says that the files are chosen and the model is asked for the answer, and what it gets to read: a turn that is stopped meanwhile still knows which files its text came from. */
  onReading(reading: Pick<WikiTurn, 'readSources' | 'notSeen'>): void
  /** Takes the whole text so far with its checked citations, each time more of it came. */
  onText(text: string, citations: WikiTurn['citations']): void
}

/** The questions and answers of one Wiki, held by the editor's window. The page only shows them. */
export type WikiConversation = {
  /** The model the learner picked for this conversation, also over an editor restart; **Clear** forgets it. */
  model: WikiModelChoice | undefined
  /** Gives the turns, oldest first, each with the revision of its last change, and the conversation's own revision, which rises at every change. */
  read(): {
    revision: number
    turns: readonly { turn: WikiTurn; revision: number }[]
  }
  /** Resolves once the conversation is newer than a revision; at once when it is, or when no question runs; after {@link WIKI_CONVERSATION_WAIT_MS}, or when the signal ends, without a change. A page that waits here keeps the running question alive. */
  waitForChange(after: number, signal: AbortSignal): Promise<void>
  /** Starts a question; the model may be told only the turns after `toldAfter`, the last one that is hidden. @returns The turn's id; `undefined` while another question runs. */
  ask(
    question: string,
    answer: (run: WikiTurnRun) => Promise<WikiTurnResult>,
    toldAfter?: number,
  ): number | undefined
  isRunning(): boolean
  /** Tells the pages that turns are to be shown in another way, though they did not change: a file they name left the Wiki, or came back. */
  showAgain(turnIds: readonly number[]): void
  /** Stops the running question and keeps its text; nothing happens for another turn. Without an id it stops whichever runs. */
  stop(turnId?: number): void
  /** Stops the running question and deletes every turn, in memory and in storage. */
  clear(): void
}

/** Where a conversation is kept over an editor restart. */
type WikiConversationStorage = {
  load(): unknown
  save(conversation: StoredWikiConversation | undefined): void
}

/** A conversation that no editor storage keeps, for a reader started without one. */
const NO_STORAGE: WikiConversationStorage = {
  load: () => undefined,
  save: () => {},
}

/**
 * Opens the conversation of one Wiki: its turns, the question that runs, and who waits for it.
 *
 * Why here and not in the page: opening another chapter ended the page and with it the question, and the answer before was lost.
 * Called by {@link createWikiConversations} once per project, output folder and window, and by a reader started without a conversation.
 *
 * @param storage - Where the turns are kept over an editor restart; nowhere when omitted.
 * @returns The conversation with the stored turns.
 * @example
 * ```ts
 * const conversation = createWikiConversation()
 * conversation.ask('Where does it start?', async () => ({ text: 'In main.ts.', citations: {}, readSources: [], notSeen }))
 * ```
 */
export function createWikiConversation(
  storage: WikiConversationStorage = NO_STORAGE,
): WikiConversation {
  const stored = storedWikiConversationOf(storage.load())
  let turns = newestWikiTurns(stored.turns)
  let model = stored.model
  let revision = 0
  const turnRevisions = new Map<number, number>()
  let nextId = Math.max(0, ...turns.map((turn) => turn.id)) + 1
  let running:
    | {
        turn: WikiTurn
        controller: AbortController
        timeLimit: NodeJS.Timeout
      }
    | undefined
  let gathering: NodeJS.Timeout | undefined
  let absence: NodeJS.Timeout | undefined
  /** The waiting requests of pages, each by the function that answers it. */
  const waiting = new Set<() => void>()

  /** When a page was last answered since the present question was asked, by the clock of this process; a page that went is not counted. */
  let answeredAtMs = -Infinity
  /** Who asks whether a page is there, each by the function that answers it. */
  const lookingForPage = new Set<() => void>()
  /** Tells whether a page waits, or was answered a moment ago and is on its way back. */
  const isPageThere = (): boolean =>
    waiting.size > 0 ||
    performance.now() - answeredAtMs < WIKI_PAGE_RETURN_LIMIT_MS
  /** Waits a moment for a page to come back. @returns Whether one is there. */
  const isWatched = async (): Promise<boolean> => {
    if (isPageThere()) return true
    await new Promise<void>((resolve) => {
      const end = (): void => {
        clearTimeout(limit)
        lookingForPage.delete(end)
        resolve()
      }
      const limit = setTimeout(end, WIKI_PAGE_RETURN_LIMIT_MS)
      lookingForPage.add(end)
    })
    return isPageThere()
  }
  /** Stores the turns and the picked model for the next editor session. */
  const save = (): void => storage.save({ turns, ...(model ? { model } : {}) })
  /** Raises the revision and answers every waiting page. */
  const tell = (turn?: WikiTurn): void => {
    clearTimeout(gathering)
    gathering = undefined
    revision += 1
    if (turn) turnRevisions.set(turn.id, revision)
    for (const answer of [...waiting]) answer()
  }
  /** Ends the running question in one state; its code is told by the signal, and whatever it still says is not heard. */
  const finish = (
    state: Exclude<WikiTurn['state'], 'running'>,
    note?: string,
  ): void => {
    if (!running) return
    const { turn, controller, timeLimit } = running
    running = undefined
    clearTimeout(timeLimit)
    clearTimeout(absence)
    controller.abort()
    turn.state = state
    delete turn.phase
    if (note !== undefined) turn.note = note
    turns = newestWikiTurns(turns)
    tell(turn)
    save()
  }
  /** Counts from now how long no page waits for the running question. */
  const watchForAbsence = (): void => {
    clearTimeout(absence)
    if (!running || waiting.size > 0) return
    absence = setTimeout(
      () =>
        finish('stopped', 'Stopped, because no page waited for the answer.'),
      WIKI_CONVERSATION_ABSENCE_LIMIT_MS,
    )
    absence.unref()
  }
  /** Runs the code that answers a question and takes what it comes to, unless the question ended before. */
  const run = async (
    { turn, controller }: NonNullable<typeof running>,
    earlierTurns: readonly WikiTurn[],
    answer: (run: WikiTurnRun) => Promise<WikiTurnResult>,
  ): Promise<void> => {
    const isRunning = (): boolean => running?.turn === turn
    try {
      const result = await answer({
        signal: controller.signal,
        earlierTurns,
        isWatched,
        onReading(reading): void {
          if (!isRunning()) return
          Object.assign(turn, reading)
          turn.phase = 'answering'
          tell(turn)
        },
        onText(text, citations): void {
          if (!isRunning()) return
          turn.text = text
          turn.citations = citations
          // The chunks of a stream are told together: a page that is told of each would do nothing else.
          gathering ??= setTimeout(
            () => tell(turn),
            WIKI_CONVERSATION_TEXT_GATHER_MS,
          )
        },
      })
      if (!isRunning()) return
      if ('handoff' in result) {
        finish('handed-over', result.handoff)
        return
      }
      Object.assign(turn, result)
      finish('done')
    } catch (error) {
      if (isRunning())
        finish('failed', error instanceof Error ? error.message : String(error))
    }
  }

  return {
    get model(): WikiModelChoice | undefined {
      return model
    },
    set model(picked: WikiModelChoice | undefined) {
      model = picked
      save()
    },
    read: () => ({
      revision,
      turns: turns.map((turn) => ({
        turn,
        revision: turnRevisions.get(turn.id) ?? 0,
      })),
    }),
    async waitForChange(after, signal): Promise<void> {
      if (running && revision <= after && !signal.aborted) {
        clearTimeout(absence)
        await new Promise<void>((resolve) => {
          const end = (): void => {
            clearTimeout(limit)
            waiting.delete(end)
            // Noted in the step that ends the wait: a page that closed is gone at once.
            answeredAtMs = signal.aborted ? -Infinity : performance.now()
            signal.removeEventListener('abort', end)
            resolve()
          }
          const limit = setTimeout(end, WIKI_CONVERSATION_WAIT_MS)
          limit.unref()
          waiting.add(end)
          for (const found of [...lookingForPage]) found()
          signal.addEventListener('abort', end, { once: true })
        })
      } else if (!signal.aborted) answeredAtMs = performance.now()
      // A page that was answered comes back for the next change; one that went does not.
      watchForAbsence()
    },
    ask(question, answer, toldAfter = 0): number | undefined {
      if (running) return undefined
      // A page that was answered before this question does not show it yet.
      answeredAtMs = -Infinity
      const earlierTurns = turns.filter(({ id }) => id > toldAfter)
      const turn: WikiTurn = {
        id: nextId++,
        question,
        askedAt: new Date().toISOString(),
        state: 'running',
        phase: 'choosing-files',
        text: '',
        citations: {},
        readSources: [],
        notSeen: {
          names: [],
          withheldNames: [],
          changedPaths: [],
          droppedMarks: 0,
        },
        ...(toldAfter ? { toldAfter } : {}),
      }
      turns = newestWikiTurns([...turns, turn])
      const timeLimit = setTimeout(
        () =>
          finish(
            'failed',
            `The question took longer than ${WIKI_TURN_LIMIT_MS / 60_000} minutes, so Codebook stopped it. Ask again, or ask a narrower question.`,
          ),
        WIKI_TURN_LIMIT_MS,
      )
      timeLimit.unref()
      running = { turn, controller: new AbortController(), timeLimit }
      tell(turn)
      save()
      watchForAbsence()
      void run(running, earlierTurns, answer)
      return turn.id
    },
    isRunning: () => running !== undefined,
    showAgain(turnIds): void {
      const changed = turns.filter(({ id }) => turnIds.includes(id))
      for (const turn of changed) tell(turn)
    },
    stop(turnId): void {
      if (turnId === undefined || running?.turn.id === turnId) finish('stopped')
    },
    clear(): void {
      finish('stopped')
      turns = []
      turnRevisions.clear()
      model = undefined
      tell()
      storage.save(undefined)
    },
  }
}

/**
 * Keeps the conversations of a window's Wikis, one per project and output folder, so reopening a Wiki shows the turns before, and an editor restart too.
 * Why the project counts: two repositories can be set to one output folder, and the answers about one are not told in a question about the other.
 * Called once by `activate()`; the command that opens a Wiki asks for the one of its project and folder.
 * @param workspaceState - Gives the editor's storage of this workspace, which stays on this machine; read at the first conversation.
 * @returns The conversation of a project's output folder, the same object at every call.
 * @example createWikiConversations(() => context.workspaceState)('/repo', '/repo/.codebook/wiki').read().turns // => []
 */
export function createWikiConversations(
  workspaceState: () => Pick<vscode.Memento, 'get' | 'update'>,
): (projectRoot: string, outputDirectory: string) => WikiConversation {
  const conversations = new Map<string, WikiConversation>()
  return (projectRoot, outputDirectory) => {
    const key = `${WIKI_CONVERSATION_STATE_KEY_PREFIX}${JSON.stringify([projectRoot, outputDirectory])}`
    const known = conversations.get(key)
    if (known) return known
    const conversation = createWikiConversation({
      load: () => workspaceState().get(key),
      save: (stored) => {
        // The turns go on changing after they are stored, so the storage gets a copy.
        const copy = stored && structuredClone(stored)
        // A storage that refuses the turns costs them at the next restart; this window still holds them.
        void (async () => workspaceState().update(key, copy))().catch(() => {})
      },
    })
    conversations.set(key, conversation)
    return conversation
  }
}
