import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  WIKI_CLEAR_ROUTE,
  WIKI_CONVERSATION_ROUTE,
  WIKI_HTTP_BODY_LIMIT_BYTES,
  WIKI_QUESTION_LIMIT_CHARS,
  WIKI_QUESTION_ROUTE,
  WIKI_QUESTION_RUNNING_REFUSAL,
  WIKI_STOP_ROUTE,
} from './constants'
import { allowedWikiPaths } from './utils/allowedWikiPaths'
import type {
  WikiAnswer,
  WikiIncludedSource,
} from './utils/answerDeepWikiQuestion'
import {
  pathsOfWikiTurn as pathsOf,
  type WikiTurn,
} from './utils/storedWikiConversation'
import type { WikiEditorScheme } from './utils/wikiEditorSchemeOf'
import { wikiPageGuideOf, type WikiPageGuide } from './utils/wikiPageGuideOf'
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
}

/** What the conversation's routes need of the reader that serves them. */
type WikiConversationRoutesInput = {
  conversation: WikiConversation
  projectRoot: string
  editorScheme: WikiEditorScheme
  answerQuestion: AnswerQuestion
  /** Reads the manifest as it is on disk now. */
  readManifest: () => Promise<WikiManifest>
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
  /** The files of the turns that the present manifest allows, looked up again only for another manifest or other turns. */
  let allowed: { key: string; paths: Promise<Set<string>> } | undefined
  /** The turns whose files the Wiki did not allow when they were last shown. */
  let hiddenTurns: ReadonlySet<number> = new Set()

  /** Finds which files of the turns the present manifest allows. @throws When no manifest can be read, as while a publish replaces it; the page then keeps what it shows and asks again. */
  const allowedPathsNow = async (
    turns: readonly WikiTurn[],
  ): Promise<ReadonlySet<string>> => {
    const paths = [...new Set(turns.flatMap(pathsOf))]
    const key = JSON.stringify([await input.manifestStamp(), paths])
    if (allowed?.key !== key)
      allowed = {
        key,
        paths: input
          .readPresentManifest()
          .then((manifest) => allowedWikiPaths(projectRoot, paths, manifest)),
      }
    try {
      return await allowed.paths
    } catch (error) {
      allowed = undefined
      throw error
    }
  }
  /** Finds the turns that name a file the Wiki does not allow now, and tells the pages of those that came or went since. */
  const hiddenTurnsNow = async (): Promise<ReadonlySet<number>> => {
    const turns = conversation.read().turns.map(({ turn }) => turn)
    // A conversation without turns names no file, so no manifest is read for it.
    const allowedPaths = turns.length
      ? await allowedPathsNow(turns)
      : new Set<string>()
    const before = hiddenTurns
    const now = new Set(
      turns
        .filter(
          (turn) => !pathsOf(turn).every((path) => allowedPaths.has(path)),
        )
        .map(({ id }) => id),
    )
    hiddenTurns = now
    const changed = turns.filter(({ id }) => now.has(id) !== before.has(id))
    if (changed.length) conversation.showAgain(changed.map(({ id }) => id))
    return now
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
    // An agent may publish a new owned directory while this reader stays open: the question is answered from the sources and pages the manifest names now.
    const { sources, pages, excludedPaths } = await input.readManifest()
    // A client that went while the body or the manifest was read is closed already, and no model is asked for it.
    if (response.destroyed) return
    const turn = conversation.ask(question, async (run) => {
      const allowed = await withoutExcludedSources(
        projectRoot,
        sources,
        excludedPaths,
      )
      const toldPaths = await allowedWikiPaths(
        projectRoot,
        run.earlierTurns.flatMap(pathsOf),
        { sources, excludedPaths },
      )
      return turnResultOf(
        await input.answerQuestion(
          question,
          allowed,
          {
            ...run,
            // An answer written from a file the Wiki leaves out by now is not told to the model again.
            earlierTurns: run.earlierTurns.filter((earlier) =>
              pathsOf(earlier).every((path) => toldPaths.has(path)),
            ),
          },
          // The guide reads every page's article, so only a question builds it, never a page or asset request.
          wikiPageGuideOf(pages),
        ),
      )
    })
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
    await hiddenTurnsNow()
    await conversation.waitForChange(after, gone.signal)
    const hidden = await hiddenTurnsNow()
    if (response.destroyed) return
    const { revision, turns } = conversation.read()
    sendJson(response, 200, {
      revision,
      turnIds: turns.map(({ turn }) => turn.id),
      turns: turns
        // A page that names no revision of this conversation gets every turn.
        .filter((entry) => !(after <= revision) || entry.revision > after)
        .map(({ turn }) =>
          wikiTurnViewOf(turn, {
            projectRoot,
            editorScheme: input.editorScheme,
            now: Date.now(),
            isHidden: hidden.has(turn.id),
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
