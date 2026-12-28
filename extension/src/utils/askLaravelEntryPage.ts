import { get } from 'node:http'

import { z } from 'zod'

import {
  HTTP_REDIRECT_STATUS_END,
  HTTP_REDIRECT_STATUS_MIN,
  HTTP_SERVER_ERROR_STATUS_MIN,
  LARAVEL_ERROR_ANSWER_LIMIT_BYTES,
  LARAVEL_ERROR_MESSAGE_MAX_CHARS,
} from '../constants'
import type { LaravelEntryAnswer } from '../laravelRunTypes'

import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import { isOwnOverHttps } from './isOwnOverHttps'
import { isOwnedApplicationOrigin } from './ownedApplicationOrigin'
import { withoutQueryValues } from './withoutQueryValues'

/** What a browser asks a page with; Laravel then answers as it would answer the learner. */
const PAGE_ACCEPT = 'text/html,application/xhtml+xml'
/** What Laravel answers with an error in words of its own instead of a page. */
const JSON_ACCEPT = 'application/json'

/** How Laravel words an error in JSON; without `APP_DEBUG` the exception's class is missing. */
const errorAnswerSchema = z.object({
  message: z.string(),
  exception: z.string().default(''),
})

/** What {@link askLaravelEntryPage} needs. */
type EntryPageQuestion = {
  /** `http://localhost:<port>`, as the page is opened. */
  origin: string
  entryPath: string
  /** Gives the headers of one request beside the usual ones; asked for each request anew. */
  headers(): Record<string, string>
  signal: AbortSignal
  /** Hides the run's secrets in what the application says about an error. */
  hide(text: string): string
}

/** One request to PHP at 127.0.0.1, under the name the browser will use. A page is answered with its first bytes; the rest is read and dropped. */
function ask(
  { origin, entryPath, headers, signal }: EntryPageQuestion,
  accept: string,
): Promise<{ status: number; location: string | undefined; body: string }> {
  const { host, port, pathname, search } = new URL(entryPath, origin)
  return new Promise((resolve, reject) => {
    const request = get(
      {
        host: '127.0.0.1',
        port,
        path: `${pathname}${search}`,
        headers: { host, accept, ...headers() },
        signal,
        // A connection of its own: one that is kept would hold a worker of PHP's server.
        agent: false,
      },
      (response) => {
        const { statusCode: status = 0 } = response
        const { location } = response.headers
        const answer = (body: string): void =>
          resolve({ status, location, body })
        response.on('error', reject)
        if (accept === PAGE_ACCEPT) {
          response.resume()
          answer('')
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size <= LARAVEL_ERROR_ANSWER_LIMIT_BYTES) chunks.push(chunk)
        })
        response.on('end', () => answer(Buffer.concat(chunks).toString('utf8')))
      },
    )
    request.on('error', reject)
  })
}

/** Reads the exception out of a JSON answer: `RuntimeException: No such table.`; nothing when Laravel did not word it so. The query of a database's error is left out. Hidden first and then cut, so no half of a secret is left at its end. */
function exceptionIn(body: string, hide: EntryPageQuestion['hide']): string {
  try {
    const { exception, message } = errorAnswerSchema.parse(JSON.parse(body))
    const text = cutToSavedTextLimit(
      withoutQueryValues(message, hide),
      LARAVEL_ERROR_MESSAGE_MAX_CHARS,
      '',
    )
    return [hide(exception), text].filter(Boolean).join(': ')
  } catch {
    return ''
  }
}

/** Says where a redirect leads: whether to the application itself, and the path alone, since a query can carry a token. */
function locationOf(
  { origin, entryPath }: EntryPageQuestion,
  location: string,
): NonNullable<LaravelEntryAnswer['location']> {
  try {
    const target = new URL(location, new URL(entryPath, origin))
    const isOwned = (asked: string): boolean =>
      isOwnedApplicationOrigin(asked, origin)
    return {
      isOwn: isOwned(target.origin),
      path: target.pathname,
      ...(isOwnOverHttps(target.href, isOwned) && { isOverHttps: true }),
    }
  } catch {
    // An address that is none names no path.
    return { isOwn: false, path: '' }
  }
}

/**
 * Asks for the exception behind an error answer, by the same request once more as JSON. Called by {@link askLaravelEntryPage}.
 * @param question - The page and how it was asked.
 * @param status - What the page answered. An application can answer JSON otherwise, such as with 401 for a guest whose page failed: such words are of another refusal.
 * @returns The exception, hidden; `''` when Laravel names none, answers with another status or the second request failed.
 * @throws What ended the wait.
 */
async function askForException(
  question: EntryPageQuestion,
  status: number,
): Promise<string> {
  const said = await ask(question, JSON_ACCEPT).catch(() => {
    question.signal.throwIfAborted()
    return undefined
  })
  return said?.status === status ? exceptionIn(said.body, question.hide) : ''
}

/**
 * Asks the entry page of a Laravel application once, as a browser without a session does, and says what it answered.
 *
 * Why it exists: the page run has to know before it opens its browser whether the application runs at all. Every status is an answer: a page behind a sign-in gives a guest a redirect, also to https, a 404 or an error of its own, so what it means is judged by who knows whether the learner has a session ({@link laravelEntryRefusal}). An error is asked for a second time as JSON, in which Laravel names the exception while `APP_DEBUG` is on.
 * Called by {@link LaravelServerBase.answerOf}.
 *
 * @param question - The page, the headers of each request, the signal that ends the wait, and the run's mask.
 * @returns The status, where a redirect leads, and the exception behind a status of 500 and above.
 * @throws What the request failed with.
 * @example await askLaravelEntryPage({ origin: 'http://localhost:52011', entryPath: '/orders', headers: () => ({}), signal, hide })
 * // => { status: 302, location: { isOwn: true, path: '/login' } }
 */
export async function askLaravelEntryPage(
  question: EntryPageQuestion,
): Promise<LaravelEntryAnswer> {
  const { status, location } = await ask(question, PAGE_ACCEPT)
  if (status >= HTTP_SERVER_ERROR_STATUS_MIN) {
    const exception = await askForException(question, status)
    return { status, ...(exception !== '' && { exception }) }
  }
  const isRedirect =
    status >= HTTP_REDIRECT_STATUS_MIN && status < HTTP_REDIRECT_STATUS_END
  return {
    status,
    ...(isRedirect && location !== undefined
      ? { location: locationOf(question, location) }
      : {}),
  }
}
