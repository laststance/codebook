import { HTTP_REDIRECT_STATUS_END } from '../constants'
import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import { answeredValuesOf, type AnsweredValue } from './answeredValuesOf'
import {
  applySetCookies,
  cookieHeaderOf,
  type SessionCookies,
} from './applySetCookies'
import { cookieMaskValues, wordLikeCookieValues } from './cookieMaskValues'
import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import {
  fillCarriedValues,
  type CarriedValue,
  type RunHides,
} from './fillCarriedValues'
import { tokenHeaderOf } from './tokenHeaderOf'
import { tokenOfAnswer, type AnsweredToken } from './tokenOfAnswer'

/** How a declaration names a token's header. */
type TokenDeclaration = Parameters<typeof tokenHeaderOf>[0]

/** What a request took along from the answers before it, in a word a learner may read; never a value. */
export type CarriedKind = 'cookies' | 'token'

/** The answer a token comes from: the sign-in's, or a declared request's by its number. */
export type AnswerSource = 'sign-in' | number

/** The headers one request takes from the answers before it, for the sender alone, and what they are. */
type CarriedHeaders = {
  /** The `Cookie` header's value; absent when no cookie applies to the request's path. */
  cookie?: string
  /** The header of each token, by name; none for a request that carries no token. */
  tokenHeaders?: Record<string, string>
  /** What they are, for the learner and the history. */
  carried: CarriedKind[]
  /** Why the request cannot go out: the answer it needs a token from gave none. */
  problem?: string
}

/** One request as it goes out: its path and body with the values of earlier answers in them, and the headers it takes along. */
export type OutgoingRequest = CarriedHeaders & {
  /** What the sender writes; the request as it was declared when it cannot go out. */
  request: NodeServerRequestDeclaration
  /** Its path as the terminal, the run resource and the history show it. */
  shownPath: string
  /** The plain values it took, in the order of the declaration; none for a request that takes none. */
  carriedValues: CarriedValue[]
}

/** Says that an answer longer than Codebook reads gives no value: what was read may end inside it. */
const CUT_ANSWER_PROBLEM =
  'its answer is longer than the 1 MiB that Codebook reads'

/** The texts that stand for the values an answer gave, by how far they are masked. */
export type LearnedValues = {
  /** Texts no ordinary word equals: masked in everything this window writes or answers from then on. */
  secrets: string[]
  /** Short cookie values of letters or of digits alone (`quietriver`, `90417253`): masked in what this run shows and saves, never in the words of another run or of Codebook, which they could equal. */
  words: string[]
}

/** How far the answer of an earlier request is, for one that needs something of it. */
export type AnswerProgress = {
  /** Whether its status and headers arrived. */
  hasHeaders: boolean
  /** Whether more of it may still come. */
  isOut: boolean
}

/** How an answer ended whose body holds what later requests take. */
export type AnswerEnd = {
  /** Whether it was longer than Codebook reads, so its body is only the beginning. */
  isCut: boolean
  /** Its HTTP status. */
  status: number
}

/**
 * The cookies, tokens and plain values that the answers of one node-server run gave, for the requests after them.
 *
 * Why it exists: a request behind a session, a cart or a CSRF check needs a value only an earlier answer holds, and one that changes what an earlier request created needs its id. The secret ones stay here, in memory, and leave through two doors: the headers of the next request, and the mask list of the run. A plain one goes into the request itself ({@link fillCarriedValues}). Created by the node-server run; a run whose declaration carries nothing keeps it empty.
 * @example
 * const values = new CarriedValues(configuration)
 * run.mask(values.takeCookies(1, ['sid=abc123def456; Path=/'], '/login').secrets)
 * values.headersFor(2).carried // => ['cookies']
 */
export class CarriedValues {
  /** The cookies of each client of the run, by the answer its session began with: the sign-in, or a request that carries no cookies ({@link CarriedValues.clientOf}). */
  private readonly sessions = new Map<AnswerSource, SessionCookies>()
  /** The clients that ever had a cookie to send; a logout takes the cookie away and not the session's place. */
  private readonly signedIn = new Set<AnswerSource>()
  /** The client each request went out as, from the moment it was sent. */
  private readonly clients = new Map<number, AnswerSource>()
  /** Every cookie value an answer set, also in a run that sends none: no plain value may repeat one. */
  private readonly seenCookies = new Set<string>()
  /** The client that `cookies: true` stands for, once it had a cookie to send: a later answer never changes it. */
  private mainClient: AnswerSource | undefined
  /** What each answer that was read whole gave, by the property a request names: two requests may take different ones of the same answer. */
  private readonly tokens = new Map<AnswerSource, Map<string, AnsweredToken>>()
  /** The same for the plain values, which are no secret and hide nothing. */
  private readonly plainValues = new Map<number, Map<string, AnsweredValue>>()
  private readonly requests: readonly NodeServerRequestDeclaration[]

  constructor(
    private readonly configuration: Pick<
      NodeServerConfiguration,
      'request' | 'additionalRequests' | 'signIn'
    >,
  ) {
    this.requests = [
      configuration.request,
      ...(configuration.additionalRequests ?? []),
    ]
  }

  /** Whether the run learns values it has to mask: it signs in, or a request carries cookies or a token; a plain value is none. @example new CarriedValues({ request }).isUsed // => false */
  get isUsed(): boolean {
    return (
      this.keepsCookies ||
      this.requests.some(({ carries }) => carries?.token !== undefined)
    )
  }

  /** Whether a request of the run takes a plain value of an earlier answer, so the run has to know the cookies too: it refuses a value that repeats one. @example new CarriedValues({ request }).takesPlainValues // => false */
  get takesPlainValues(): boolean {
    return this.requests.some(({ carries }) => carries?.values !== undefined)
  }

  /** Whether a request of the run sends cookies that an answer set; the sign-in's go with every one. */
  private get keepsCookies(): boolean {
    return (
      this.configuration.signIn !== undefined ||
      this.requests.some(({ carries }) => carries?.cookies !== undefined)
    )
  }

  /**
   * Says whether the answer of a request may give a value to mask: in a run that signs in every answer may renew the session, else only one that a later request takes something from.
   * Called by the node-server run for what waits until that answer is known: the server's output and the saved history.
   * @param requestNumber - The request, from 1.
   * @returns `true` when a request after it carries cookies, or its token.
   * @example values.mayTeach(1) // => true for a run whose second request carries the cookies
   */
  mayTeach(requestNumber: number): boolean {
    return (
      this.configuration.signIn !== undefined ||
      this.requests
        .slice(requestNumber)
        .some(
          ({ carries }) =>
            carries?.cookies !== undefined ||
            carries?.token?.request === requestNumber,
        )
    )
  }

  /** The properties of an answer that hold a token, each once: every one a request names, also when that request never goes out. */
  private tokenFieldsOf(source: AnswerSource): string[] {
    const { signIn } = this.configuration
    if (source === 'sign-in') return signIn?.token ? [signIn.token.field] : []
    const fields = this.requests.flatMap(({ carries }) =>
      carries?.token?.request === source ? [carries.token.field] : [],
    )
    return [...new Set(fields)]
  }

  /** Whether a request carries a token of this answer, whose body is then read before anything of it is shown. @example values.isTokenSource(1) // => true */
  isTokenSource(source: AnswerSource): boolean {
    return this.tokenFieldsOf(source).length > 0
  }

  /** The properties of an answer that later requests take as plain values, each once. */
  private valueFieldsOf(source: AnswerSource): string[] {
    const fields = this.requests.flatMap(({ carries }) =>
      (carries?.values ?? []).flatMap(({ request, field }) =>
        request === source ? [field] : [],
      ),
    )
    return [...new Set(fields)]
  }

  /** Whether a later request takes a token or a value out of this answer, whose body is then read whole. @example values.isValueSource(1) // => true */
  isValueSource(source: AnswerSource): boolean {
    return this.isTokenSource(source) || this.valueFieldsOf(source).length > 0
  }

  /** Whether an answer was read to its end, for the values later requests take out of it. */
  private wasRead(source: number): boolean {
    return this.tokens.has(source) || this.plainValues.has(source)
  }

  /** What an answer gave at a property; `undefined` until it was read whole. */
  private answeredToken(
    source: AnswerSource,
    field: string,
  ): AnsweredToken | undefined {
    return this.tokens.get(source)?.get(field)
  }

  /** Whether an answer holds a token that nobody has read yet, so nothing of its body may be shown. @example values.awaitsToken(1) // => true until the answer is whole */
  awaitsToken(source: AnswerSource): boolean {
    return this.isTokenSource(source) && !this.tokens.has(source)
  }

  /**
   * Names the client a request goes out as.
   *
   * Why it exists: a request that carries no cookies is another client, and what the server hands that one (a guest's new session) must reach only the requests that name it. The declaration decides this, never the order in which the answers arrive.
   * @param requestNumber - The request, from 1.
   * @returns The sign-in in a run that signs in; the request itself when it carries no cookies; else the client of the request it names, or the run's own ({@link CarriedValues.ownClient}).
   */
  private clientOf(requestNumber: number): AnswerSource {
    if (this.configuration.signIn) return 'sign-in'
    const cookies = this.requests[requestNumber - 1]?.carries?.cookies
    if (cookies === undefined) return requestNumber
    return (
      this.clients.get(requestNumber) ??
      (cookies === true
        ? this.ownClient(requestNumber)
        : this.clientOf(cookies))
    )
  }

  /** The client `cookies: true` stands for: the first in the declaration that ever had a cookie, and the first request's as long as none had. Called by {@link CarriedValues.clientOf}. */
  private ownClient(requestNumber: number): AnswerSource {
    return (
      this.mainClient ??
      this.clientsBefore(requestNumber).find((client) =>
        this.signedIn.has(client),
      ) ??
      1
    )
  }

  /** The clients of the requests before one, each once, in the order of the declaration. */
  private clientsBefore(requestNumber: number): AnswerSource[] {
    const earlier = this.requests.slice(0, requestNumber - 1)
    return [
      ...new Set(earlier.map((_request, index) => this.clientOf(index + 1))),
    ]
  }

  /** The cookies a client has so far. */
  private sessionOf(client: AnswerSource): SessionCookies {
    return this.sessions.get(client) ?? applySetCookies([], 0)
  }

  /**
   * Keeps the cookies an answer set for the client it answered; in a run that sends none only their values, which {@link CarriedValues.requestFor} lets no request take as plain ones.
   * @param source - The sign-in, or the number of the request the answer is for.
   * @param setCookies - The answer's raw `Set-Cookie` values.
   * @param path - The path of the request it answers, the default path of a cookie without one.
   * @returns Every text that stands for a cookie value any answer gave so far, for the run's mask: another client's too, because the server may echo it. None in a run that sends no cookie.
   * @example values.takeCookies(1, ['theme=dark'], '/') // => { secrets: [], words: [] } (too short to be masked)
   */
  takeCookies(
    source: AnswerSource,
    setCookies: readonly string[],
    path: string,
  ): LearnedValues {
    const client = source === 'sign-in' ? source : this.clientOf(source)
    const session = applySetCookies(
      setCookies,
      Date.now(),
      this.sessionOf(client),
      path,
    )
    for (const value of session.seenValues) this.seenCookies.add(value)
    if (!this.keepsCookies) return { secrets: [], words: [] }
    this.sessions.set(client, session)
    if (session.send.size > 0) this.signedIn.add(client)
    return this.cookieTexts()
  }

  /** The texts that stand for the cookie values seen so far, by how far they are masked. */
  private cookieTexts(): LearnedValues {
    const seen = [...this.seenCookies]
    return {
      secrets: cookieMaskValues(seen),
      words: wordLikeCookieValues(seen).filter(
        (value) => !this.isDeclared(value),
      ),
    }
  }

  /** Whether a text stands in the declaration, which the chat wrote and every reader sees: such a word (`dashboard` of a declared path) is no secret, and masking it would hide where a stop stands. */
  private isDeclared(value: string): boolean {
    return JSON.stringify(this.configuration).includes(value)
  }

  /**
   * Keeps what later requests take out of an answer: its tokens and its plain values.
   * @param source - The answer.
   * @param body - Its whole body, or as much of it as Codebook reads.
   * @param end - How it ended ({@link AnswerEnd}): a cut one gives no value, and what it may hold of a token is masked all the same; one of 400 or more gives no plain value.
   * @returns The texts that stand for its tokens, for the run's mask: every property a request names, also one whose text no header can carry; none for a property the answer does not have. A plain value hides nothing.
   * @example values.takeBody(1, Buffer.from('{"token":"abcdefgh12"}'), { isCut: false, status: 200 }) // => ['abcdefgh12']
   */
  takeBody(source: AnswerSource, body: Buffer, end: AnswerEnd): string[] {
    if (source !== 'sign-in')
      this.plainValues.set(
        source,
        plainValuesOf(body, this.valueFieldsOf(source), end),
      )
    const answered = new Map(
      this.tokenFieldsOf(source).map((field) => {
        const token = tokenOfAnswer(body, field)
        return [field, end.isCut ? cutToken(token) : token]
      }),
    )
    this.tokens.set(source, answered)
    const texts = [...answered.values()].flatMap(maskedTextsOf)
    // A signed token is echoed in parts as a signed cookie is.
    return [...new Set([...texts, ...cookieMaskValues(texts)])]
  }

  /** Forgets everything, before a sign-in that is sent again. @example values.clear() */
  clear(): void {
    this.sessions.clear()
    this.signedIn.clear()
    this.clients.clear()
    this.seenCookies.clear()
    this.mainClient = undefined
    this.tokens.clear()
    this.plainValues.clear()
  }

  /**
   * Says what a sign-in's answer lacks of a session.
   * @returns `no-token` for a declared token the answer does not hold, else `no-session-cookie`, with the words that say it; `undefined` when there is a session.
   * @example values.missingSession() // => { reason: 'no-session-cookie', what: 'without a session cookie' }
   */
  missingSession():
    { reason: 'no-session-cookie' | 'no-token'; what: string } | undefined {
    const signInToken = this.configuration.signIn?.token
    if (signInToken) {
      const answered = this.answeredToken('sign-in', signInToken.field)
      return answered && 'token' in answered
        ? undefined
        : {
            reason: 'no-token',
            what: `but ${answered?.problem ?? 'its body did not arrive'}`,
          }
    }
    return this.sessionOf('sign-in').send.size === 0
      ? { reason: 'no-session-cookie', what: 'without a session cookie' }
      : undefined
  }

  /** Lists the tokens a request carries, each with the answer that gives it: the sign-in's goes with every request. */
  private tokensOf(
    request: NodeServerRequestDeclaration | undefined,
  ): (TokenDeclaration & { source: AnswerSource; field: string })[] {
    const signInToken = this.configuration.signIn?.token
    const token = request?.carries?.token
    return [
      ...(signInToken ? [{ ...signInToken, source: 'sign-in' as const }] : []),
      ...(token ? [{ ...token, source: token.request }] : []),
    ]
  }

  /** The `Cookie` header of a request that goes to a path: with a sign-in every one has the session, else only one that carries the cookies. Settles the client the request goes out as. */
  private cookieOf(requestNumber: number, path: string): string | undefined {
    const request = this.requests[requestNumber - 1]
    const cookies = request?.carries?.cookies
    if (!request || !(this.configuration.signIn || cookies)) return undefined
    const client = this.clientOf(requestNumber)
    this.clients.set(requestNumber, client)
    if (cookies === true && this.signedIn.has(client)) this.mainClient = client
    return cookieHeaderOf(this.sessionOf(client), path)
  }

  /**
   * Gives a request as it goes out: its path and body with the values of earlier answers, then the headers that belong to that path.
   *
   * Why it exists: the path a value completes decides which cookies apply and is what the history, the terminal and the run resource show, so it is worked out once, before any of them. Called by the node-server run right before it opens the request.
   * @param requestNumber - The request, from 1.
   * @param hides - What the run hides ({@link RunHides}): no plain value may be one of its secrets.
   * @returns The request with what it takes along; `problem` when an answer it needs gave no value it may take.
   * @example values.requestFor(2, { forms: new Set(), hideRoots: (text) => text }).request.path // => '/items/42/archive'
   */
  requestFor(requestNumber: number, hides: RunHides): OutgoingRequest {
    const unsent = this.declaredRequest(requestNumber)
    const { secrets, words } = this.cookieTexts()
    const filled = fillCarriedValues({
      request: unsent.request,
      valueOf: (source, field) => this.plainValues.get(source)?.get(field),
      hides,
      cookieForms: expandLearnerSecretForms(
        new Set([...secrets, ...words]),
        true,
      ),
      signInPath: this.configuration.signIn?.path,
    })
    if ('problem' in filled)
      return {
        ...unsent,
        problem: `Request ${requestNumber} was not sent: ${filled.problem}.`,
      }
    const headers = this.headersFor(requestNumber, filled.request.path)
    return headers.problem === undefined
      ? { ...headers, ...filled }
      : { ...unsent, ...headers }
  }

  /**
   * Gives a request as it was declared, nothing taken along: what is shown of one that is opened before its sign-in was answered, or that cannot go out.
   * Called by {@link CarriedValues.requestFor} and by the node-server run for the request behind a sign-in.
   * @param requestNumber - The request, from 1.
   * @returns The request.
   * @throws An error for a number the run does not declare.
   * @example values.declaredRequest(2).shownPath // => '/items/{{itemId}}/archive'
   */
  declaredRequest(requestNumber: number): OutgoingRequest {
    const request = this.requests[requestNumber - 1]
    if (!request) throw new Error('No declared request is left.')
    return { request, shownPath: request.path, carried: [], carriedValues: [] }
  }

  /**
   * Gives the headers a request takes from the answers before it.
   * Called by {@link CarriedValues.requestFor}.
   * @param requestNumber - The request, from 1.
   * @param path - The path it goes to, which decides the cookies that apply; the declared one when left out.
   * @returns The headers with what they are; `problem` when the answer it needs a token from gave none.
   * @example values.headersFor(2) // => { cookie: 'sid=…', carried: ['cookies'] }
   */
  headersFor(
    requestNumber: number,
    path = this.requests[requestNumber - 1]?.path ?? '/',
  ): CarriedHeaders {
    const request = this.requests[requestNumber - 1]
    const cookie = this.cookieOf(requestNumber, path)
    const { tokenHeaders, problem } = this.tokenHeadersOf(request)
    if (problem !== undefined)
      return {
        carried: [],
        problem: `Request ${requestNumber} was not sent: it carries ${problem}.`,
      }
    const carried: CarriedKind[] = []
    if (cookie !== undefined) carried.push('cookies')
    if (Object.keys(tokenHeaders).length > 0) carried.push('token')
    return {
      ...(cookie === undefined ? {} : { cookie }),
      tokenHeaders,
      carried,
    }
  }

  /** Builds the header of each token a request carries; `problem` names the first one that no answer gave. */
  private tokenHeadersOf(request: NodeServerRequestDeclaration | undefined): {
    tokenHeaders: Record<string, string>
    problem?: string
  } {
    const tokenHeaders: Record<string, string> = {}
    for (const declared of this.tokensOf(request)) {
      const answered = this.answeredToken(declared.source, declared.field)
      if (!answered || 'problem' in answered)
        return {
          tokenHeaders: {},
          problem: `the token of request ${declared.source}, and ${answered?.problem ?? 'that request was not answered to the end'}`,
        }
      const { header, scheme } = tokenHeaderOf(declared)
      tokenHeaders[header] = scheme
        ? `${scheme} ${answered.token}`
        : answered.token
    }
    return { tokenHeaders }
  }

  /**
   * Says which earlier answer a request has to wait for before it goes out.
   *
   * Why it exists: a request sent before the answer it needs would go out without the value, and the chat would explain another client's answer. A request with `cookies: true` waits for every earlier answer that may still set one of them or decide whose they are; one that names a request waits for that answer alone, because a later one may itself wait for this request (a long poll).
   * @param requestNumber - The request, from 1.
   * @param answers - How far the answer of each request sent before it is, in their order.
   * @returns The number of the request to wait for; `undefined` when it may go.
   * @example values.answerToWaitFor(2, [{ hasHeaders: false, isOut: true }]) // => 1
   */
  answerToWaitFor(
    requestNumber: number,
    answers: readonly AnswerProgress[],
  ): number | undefined {
    const carries = this.requests[requestNumber - 1]?.carries
    if (!carries) return undefined
    const sources = [carries.token, ...(carries.values ?? [])].flatMap(
      (taken) => (taken ? [taken.request] : []),
    )
    return (
      sources.find(
        (source) => !this.wasRead(source) && answers[source - 1]?.isOut,
      ) ?? this.cookiesToWaitFor(requestNumber, carries.cookies, answers)
    )
  }

  /** Names the first answer that holds cookies a request carries, as long as its headers may still come. Called by {@link CarriedValues.answerToWaitFor}. */
  private cookiesToWaitFor(
    requestNumber: number,
    cookies: true | number | undefined,
    answers: readonly AnswerProgress[],
  ): number | undefined {
    const isAwaited = (number: number): boolean => {
      const answer = answers[number - 1]
      return answer?.isOut === true && !answer.hasHeaders
    }
    if (cookies === undefined) return undefined
    if (cookies === true)
      return this.ownCookiesToWaitFor(requestNumber, isAwaited)
    return isAwaited(cookies) ? cookies : undefined
  }

  /** Names the first answer that is still out and may set a cookie of the run's own client, or decide which client that is: a client before it in the declaration comes first, whichever answer arrives first. Called by {@link CarriedValues.cookiesToWaitFor} for `cookies: true`. */
  private ownCookiesToWaitFor(
    requestNumber: number,
    isAwaited: (number: number) => boolean,
  ): number | undefined {
    const earlier = Array.from(
      { length: requestNumber - 1 },
      (_, index) => index + 1,
    )
    const clients =
      this.mainClient === undefined
        ? this.clientsBefore(requestNumber)
        : [this.mainClient]
    for (const client of clients) {
      const awaited = earlier.find(
        (number) => this.clientOf(number) === client && isAwaited(number),
      )
      // The clients behind one that had a cookie are other visitors.
      if (awaited !== undefined || this.signedIn.has(client)) return awaited
    }
    return undefined
  }
}

/** The texts of an answered property that are masked: the token, or those no request can carry. @example maskedTextsOf({ token: 'abcdefgh12' }) // => ['abcdefgh12'] */
function maskedTextsOf(answered: AnsweredToken): string[] {
  return 'token' in answered ? [answered.token] : (answered.unsendable ?? [])
}

/** Withdraws a token of an answer that was cut, for a value nobody read to its end; its text is masked all the same. */
function cutToken(answered: AnsweredToken): AnsweredToken {
  return { problem: CUT_ANSWER_PROBLEM, unsendable: maskedTextsOf(answered) }
}

/** Says why an answer gives no plain value whatever its body holds: it failed, and what it names is not what the request was for, or its end is missing. @example unusableEnd({ isCut: false, status: 200 }) // => undefined */
function unusableEnd({ isCut, status }: AnswerEnd): string | undefined {
  if (status >= HTTP_REDIRECT_STATUS_END)
    return `that request was answered with HTTP ${status}: a value is taken only from an answer below ${HTTP_REDIRECT_STATUS_END}`
  return isCut ? CUT_ANSWER_PROBLEM : undefined
}

/** Reads the plain values of an answer; one that failed or was cut gives none, and one that no request takes a value of is not parsed. */
function plainValuesOf(
  body: Buffer,
  fields: readonly string[],
  end: AnswerEnd,
): Map<string, AnsweredValue> {
  if (fields.length === 0) return new Map()
  const problem = unusableEnd(end)
  return problem === undefined
    ? answeredValuesOf(body, fields)
    : new Map(fields.map((field) => [field, { problem }]))
}
