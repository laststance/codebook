import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  WIKI_CLEAR_ROUTE,
  WIKI_CONVERSATION_ROUTE,
  WIKI_HTTP_BODY_LIMIT_BYTES,
  WIKI_QUESTION_LIMIT_CHARS,
  WIKI_QUESTION_ROUTE,
  WIKI_QUESTION_RUNNING_REFUSAL,
  WIKI_STOP_ROUTE,
  WIKI_UNREAD_EXCLUSIONS_REFUSAL,
} from './constants'
import { allowedWikiPaths } from './utils/allowedWikiPaths'
import type {
  WikiAnswer,
  WikiIncludedSource,
} from './utils/answerDeepWikiQuestion'
import { hiddenWikiTurns } from './utils/hiddenWikiTurns'
import { pathsOfWikiTurn } from './utils/storedWikiConversation'
import type { WikiEditorScheme } from './utils/wikiEditorSchemeOf'
import { areWikiExclusionsReadable } from './utils/wikiGlob'
import { wikiPageGuideOf, type WikiPageGuide } from './utils/wikiPageGuideOf'
import { wikiSectionsOf, type WikiSection } from './utils/wikiSectionsOf'
import { wikiTurnViewOf, type WikiTurnView } from './utils/wikiTurnView'
import { withoutExcludedSources } from './utils/withoutExcludedSources'
import type {
  WikiConversation,
  WikiTurnResult,
  WikiTurnRun,
} from './wikiConversation'

/** Answers a question of the reader's page from the sources that may be quoted, with the editor's model, or hands it to the editor's chat. */
export type AnswerQuestion = (
  question: string,
  sources: WikiIncludedSource[],
  run: WikiTurnRun,
  pageGuide: WikiPageGuide[],
) => Promise<WikiAnswer | { handoff: string }>

/** What the routes read of the Wiki's manifest. */
type WikiManifest = {
  sources: WikiIncludedSource[]
  excludedPaths: string[]
  pages: unknown[]
  /** The language the pages are written in, where the Wiki declares it. */
  language?: string
}

/** What a Wiki covers, which decides which turns may be shown and told. */
type WikiCoverage = Pick<WikiManifest, 'sources' | 'excludedPaths'>

/** What the page needs of the manifest on disk: the Wiki's coverage, and the sections that an answer can name. */
type PresentWiki = WikiCoverage &
  Pick<WikiManifest, 'language'> & { sections: WikiSection[] }

/** The conversation at one moment, with the turns of it that are hidden. */
type JudgedConversation = {
  revision: number
  entries: ReturnType<WikiConversation['read']>['turns']
  hidden: ReadonlySet<number>
}

/** What the conversation's routes need of the reader that serves them. */
type WikiConversationRoutesInput = {
  conversation: WikiConversation
  projectRoot: string
  editorScheme: WikiEditorScheme
  answerQuestion: AnswerQuestion
  /** Reads the manifest by a read of its own: one that joined a read from before a publish would keep the old sources until the next publish. */
  readPresentManifest: () => Promise<WikiManifest>
  /** Tells which manifest is on disk, for little: another text means another manifest. */
  manifestStamp: () => Promise<string>
  /** Tells whether a request with a body comes from the reader's own page. */
  isOfOwnPage: (request: IncomingMessage) => boolean
  sendJson: (response: ServerResponse, status: number, value: unknown) => void
  sendGetOnly: (response: ServerResponse) => void
}

/** What the page gets of the conversation: the turns that changed, and which turns there are. */
export type WikiConversationAnswer = {
  revision: number
  turnIds: number[]
  turns: WikiTurnView[]
}

/** The conversation's routes of one Wiki reader. */
type WikiConversationRoutes = {
  /** Answers a request of the conversation. @returns `false` for a route of something else, which it leaves alone. */
  answer(
    request: IncomingMessage,
    response: ServerResponse,
    url: { route: string; searchParams: URLSearchParams },
  ): Promise<boolean>
}

/** Turns the checked answer of the model into what the conversation keeps. Called by {@link createWikiConversationRoutes} when an answer comes. @example turnResultOf({ handoff: 'Ready.' }) // => { handoff: 'Ready.' } */
function turnResultOf(
  result: WikiAnswer | { handoff: string },
): WikiTurnResult {
  if ('handoff' in result) return result
  return {
    text: result.answer,
    citations: Object.fromEntries(
      result.citations.map(({ mark, uri: _uri, ...citation }) => [
        mark,
        citation,
      ]),
    ),
    readSources: result.readSources,
    notSeen: result.notSeen,
  }
}

/** Reads the question out of a request's body. @returns The question when it is text that is not blank and has at most {@link WIKI_QUESTION_LIMIT_CHARS} characters. @example questionOf({ question: '  ' }) // => undefined */
function questionOf(payload: unknown): string | undefined {
  return typeof payload === 'object' &&
    payload !== null &&
    'question' in payload &&
    typeof payload.question === 'string' &&
    payload.question.trim() &&
    payload.question.length <= WIKI_QUESTION_LIMIT_CHARS
    ? payload.question
    : undefined
}

/** Reads which turn a page asks to stop. @example turnIdOf({ turn: 3 }) // => 3 */
function turnIdOf(payload: unknown): number | undefined {
  return typeof payload === 'object' &&
    payload !== null &&
    'turn' in payload &&
    typeof payload.turn === 'number'
    ? payload.turn
    : undefined
}

/**
 * Makes the routes by which a Wiki's page asks, follows, stops and clears its conversation.
 *
 * Why a waiting GET and not an event stream: a chapter change or a reload picks up where it was with no special case, the send limit of an answer would cut a stream that is silent for minutes, and a pending request is not slowed in a hidden tab as a timer is.
 * Called by {@link startDeepWikiReader} once per reader.
 *
 * @param input - The conversation and what the reader lends.
 * @returns The routes.
 * @example await createWikiConversationRoutes(input).answer(request, response, { route: 'api/ask', searchParams })
 */
export function createWikiConversationRoutes(
  input: WikiConversationRoutesInput,
): WikiConversationRoutes {
  const { conversation, projectRoot, sendJson } = input
  /** What the manifest on disk names, read again only when another one is there. */
  let present: { stamp: string; manifest: Promise<PresentWiki> } | undefined
  /** The turns that were hidden when the pages were last told. */
  let hiddenTurns: ReadonlySet<number> = new Set()

  /** Gives what the manifest on disk includes and excludes, and the sections of its pages. @throws When no manifest can be read, as while a publish replaces it; the page then keeps what it shows and asks again. */
  const presentWiki = async (): Promise<PresentWiki> => {
    const stamp = await input.manifestStamp()
    if (present?.stamp !== stamp)
      present = {
        stamp,
        // The pages of a manifest can be large, so only what their sections cite is kept.
        manifest: input
          .readPresentManifest()
          .then(({ sources, excludedPaths, pages, language }) => ({
            sources,
            excludedPaths,
            sections: wikiSectionsOf(pages, sources),
            language,
          })),
      }
    try {
      return await present.manifest
    } catch (error) {
      present = undefined
      throw error
    }
  }
  /** Judges which turns are hidden by what the Wiki covers, and tells the pages of those that came or went since. Where each file leads to is looked up every time: a link can be turned without a publish. @returns The turns as they were judged: what is sent is taken from these, as a turn can change or leave while the files are looked up. */
  const judgedTurnsBy = async (
    coverage: () => Promise<WikiCoverage>,
  ): Promise<JudgedConversation> => {
    const { revision, turns: present } = conversation.read()
    // A running turn is written on, so each is copied.
    const entries = present.map((entry) => ({
      ...entry,
      turn: { ...entry.turn },
    }))
    const turns = entries.map(({ turn }) => turn)
    // A conversation without turns names no file, so no manifest is read for it.
    const hidden = turns.length
      ? hiddenWikiTurns(
          turns,
          await allowedWikiPaths(
            projectRoot,
            turns.flatMap(pathsOfWikiTurn),
            await coverage(),
          ),
        )
      : new Set<number>()
    const before = hiddenTurns
    hiddenTurns = hidden
    const changed = turns.filter(({ id }) => hidden.has(id) !== before.has(id))
    if (changed.length) conversation.showAgain(changed.map(({ id }) => id))
    return { revision, entries, hidden }
  }

  /** Reads the body of a request of the reader's own page; refuses any other request, and a body that is too long, before the manifest is read. @returns The parsed body, or `undefined` once the request was refused. @throws What `JSON.parse` throws for a body that is no JSON. */
  const readOwnBody = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<{ payload: unknown } | undefined> => {
    if (!input.isOfOwnPage(request)) {
      sendJson(response, 403, {
        error: 'This Wiki question must come from its reader.',
      })
      return undefined
    }
    const bodyParts: Buffer[] = []
    let bodyBytes = 0
    for await (const part of request) {
      bodyParts.push(part)
      bodyBytes += part.length
      if (bodyBytes > WIKI_HTTP_BODY_LIMIT_BYTES) {
        sendJson(response, 413, { error: 'The Wiki question is too long.' })
        return undefined
      }
    }
    // The body is decoded whole: a character whose bytes two parts share is one character, not two replacement characters.
    return { payload: JSON.parse(Buffer.concat(bodyParts).toString('utf8')) }
  }

  /** Starts a turn for a question of the reader's own page and answers with its id at once. */
  const ask = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const body = await readOwnBody(request, response)
    if (!body) return
    const question = questionOf(body.payload)
    if (question === undefined) {
      sendJson(response, 400, { error: 'Enter a shorter Wiki question.' })
      return
    }
    if (conversation.isRunning()) {
      sendJson(response, 409, { error: WIKI_QUESTION_RUNNING_REFUSAL })
      return
    }
    // An agent may publish a new owned directory while this reader stays open: the question is answered from the sources and pages the manifest names now, by a read of its own.
    const { sources, pages, excludedPaths } = await input.readPresentManifest()
    // What the owner excluded must reach no prompt, so nothing does while an exclusion cannot be read.
    if (!areWikiExclusionsReadable(excludedPaths)) {
      sendJson(response, 409, { error: WIKI_UNREAD_EXCLUSIONS_REFUSAL })
      return
    }
    const { hidden } = await judgedTurnsBy(async () => ({
      sources,
      excludedPaths,
    }))
    // A client that went while the body or the manifest was read is closed already, and no model is asked for it.
    if (response.destroyed) return
    const turn = conversation.ask(
      question,
      async (run) => {
        const allowed = await withoutExcludedSources(
          projectRoot,
          sources,
          excludedPaths,
        )
        return turnResultOf(
          await input.answerQuestion(
            question,
            allowed,
            run,
            // The guide reads every page's article, so only a question builds it, never a page or asset request.
            wikiPageGuideOf(pages),
          ),
        )
      },
      // A hidden answer, and one that can repeat it, is not told to the model again.
      Math.max(0, ...hidden),
    )
    // Another page asked while the manifest was read.
    if (turn === undefined)
      sendJson(response, 409, { error: WIKI_QUESTION_RUNNING_REFUSAL })
    else sendJson(response, 202, { turn })
  }

  /** Answers the turns that changed after the revision a page names, and waits for a change while a question runs. */
  const follow = async (
    request: IncomingMessage,
    response: ServerResponse,
    searchParams: URLSearchParams,
  ): Promise<void> => {
    if (request.method !== 'GET') {
      input.sendGetOnly(response)
      return
    }
    const after = Number(searchParams.get('after') ?? -1)
    const gone = new AbortController()
    response.on('close', () => gone.abort())
    // Looked at before the wait too: a page must not wait while it shows what the Wiki leaves out.
    await judgedTurnsBy(presentWiki)
    await conversation.waitForChange(after, gone.signal)
    // What this look itself changes comes with the next request, which is answered at once.
    const { revision, entries, hidden } = await judgedTurnsBy(presentWiki)
    // A page that names no revision of this conversation gets every turn.
    const changed = entries.filter(
      (entry) => !(after <= revision) || entry.revision > after,
    )
    // Only a finished answer names sections, so no manifest is read for a page without one.
    const { sections, language } = changed.some(
      ({ turn }) => turn.state === 'done',
    )
      ? await presentWiki()
      : { sections: [], language: undefined }
    if (response.destroyed) return
    sendJson(response, 200, {
      revision,
      turnIds: entries.map(({ turn }) => turn.id),
      turns: changed.map(({ turn }) =>
        wikiTurnViewOf(turn, {
          projectRoot,
          editorScheme: input.editorScheme,
          now: Date.now(),
          isHidden: hidden.has(turn.id),
          sections,
          language,
        }),
      ),
    } satisfies WikiConversationAnswer)
  }

  /** Runs one change a page asks for, after the same check as a question. */
  const change = async (
    request: IncomingMessage,
    response: ServerResponse,
    apply: (payload: unknown) => void,
  ): Promise<void> => {
    const body = await readOwnBody(request, response)
    if (!body) return
    apply(body.payload)
    sendJson(response, 200, {})
  }

  return {
    async answer(request, response, { route, searchParams }): Promise<boolean> {
      if (route === WIKI_QUESTION_ROUTE) await ask(request, response)
      else if (route === WIKI_CONVERSATION_ROUTE)
        await follow(request, response, searchParams)
      else if (route === WIKI_STOP_ROUTE)
        await change(request, response, (payload) => {
          const turn = turnIdOf(payload)
          if (turn !== undefined) conversation.stop(turn)
        })
      else if (route === WIKI_CLEAR_ROUTE)
        await change(request, response, () => conversation.clear())
      else return false
      return true
    },
  }
}
