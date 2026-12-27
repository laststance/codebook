import { NODE_SERVER_SHOWN_VALUE_LIMIT_CHARS } from '../constants'
import {
  nodeServerRequestSchema,
  type NodeServerRequestDeclaration,
} from '../nodeServerRequestSchemas'

import {
  COOKIE_VALUE_PROBLEM,
  SECRET_VALUE_PROBLEM,
  type AnsweredValue,
} from './answeredValuesOf'
import { cutTextToFit } from './cutTextToFit'
import { fillsSecretPlace } from './fillsSecretPlace'
import { hasDotSegment } from './hasDotSegment'
import { isSecretLikeValue } from './isSecretLikeValue'
import { isSignInRoute } from './isSignInRoute'
import { repeatsHiddenValue } from './repeatsHiddenValue'
import {
  mapRequestPlaces,
  placeholderNameOf,
  type RequestPlace,
} from './requestPlaces'
import { stripTerminalControls } from './stripTerminalControls'

/** A plain value a request took from an earlier answer, as the learner reads it beside the request; what goes over the wire stands in the request alone. */
export type CarriedValue = {
  /** The request whose answer held it. */
  request: number
  /** The property it stood at. */
  field: string
  /** The value, free of line breaks and controls and cut to {@link NODE_SERVER_SHOWN_VALUE_LIMIT_CHARS} characters. */
  value: string
}

/** What a run hides of a value: its secrets, and the private folders of this computer. */
export type RunHides = {
  /** The run's secrets, in every form they may be written in ({@link expandLearnerSecretForms}). */
  forms: ReadonlySet<string>
  /** Hides the private folders in a text, for what is shown; the server gets the text as it is. */
  hideRoots: (text: string) => string
}

/** What {@link fillCarriedValues} needs. */
type FillInput = {
  request: NodeServerRequestDeclaration
  /** What an earlier answer holds at a property; `undefined` while it was not read to its end. */
  valueOf: (requestNumber: number, field: string) => AnsweredValue | undefined
  hides: RunHides
  /** Every cookie value an answer of the run set, in every form it may be written in; also in a run that sends no cookie and so masks none. */
  cookieForms: ReadonlySet<string>
  /** The route of the run's sign-in, which no request of the list may repeat. */
  signInPath: string | undefined
}

/** A request as it goes out, with the values it took; or why it does not, in words that quote no value. */
type FilledRequest =
  | {
      request: NodeServerRequestDeclaration
      /** Its path as it is shown. */
      shownPath: string
      carriedValues: CarriedValue[]
    }
  | { problem: string }

/** A value that may be shown and sent. */
type PlainValue = Exclude<AnsweredValue, { problem: string }>

/** A text no percent-encoding can carry: half of a pair of UTF-16 units. */
const LONE_SURROGATE = /\p{Surrogate}/u

/** Gives a value as a reader sees it: without controls, on one line. What a control character held apart stands together there. @example readableTextOf('a\nb') // => 'a b' */
function readableTextOf(text: string): string {
  return stripTerminalControls(text).replace(/\s+/g, ' ')
}

/** Words a value beside its request, the private folders hidden. @example shownValueOf('a\nb', (text) => text) // => 'a b' */
function shownValueOf(text: string, hideRoots: RunHides['hideRoots']): string {
  return cutTextToFit(
    hideRoots(readableTextOf(text)),
    (candidate) => candidate.length <= NODE_SERVER_SHOWN_VALUE_LIMIT_CHARS,
  )
}

/** Gives a value for the path that is shown: as it goes out, or, when a reader would find a private folder in it, without that folder. @example shownInPath('/Users/ada/a', hideHome) // => '~/a' */
function shownInPath(text: string, hideRoots: RunHides['hideRoots']): string {
  const readable = readableTextOf(text)
  const hidden = hideRoots(readable)
  return hidden === readable ? text : hidden
}

/** Writes a value for its place: percent-encoded in a path, as JSON in a body, where a number keeps its digits. */
function writtenFor(
  { part }: RequestPlace,
  { text, isNumber }: PlainValue,
): string {
  if (part !== 'body') return encodeURIComponent(text)
  return isNumber ? text : JSON.stringify(text)
}

/**
 * Checks a filled-in request by every rule of a declared one, and by those its declaration alone could not decide.
 * Called by {@link fillCarriedValues} before anything of the request is shown or sent.
 * @param request - The request with its values.
 * @param signInPath - The route of the run's sign-in.
 * @returns Why it does not go out; `undefined` when it may.
 */
function brokenRuleOf(
  request: NodeServerRequestDeclaration,
  signInPath: string | undefined,
): string | undefined {
  if (hasDotSegment(request.path))
    return 'expected no "." or ".." segment in the path'
  if (isSignInRoute(request.path, signInPath))
    return 'expected a request other than the signIn route'
  const { carries: _carries, ...plain } = request
  const checked = nodeServerRequestSchema.safeParse(plain)
  return checked.success
    ? undefined
    : checked.error.issues[0]?.message.replace(/\.$/, '')
}

/**
 * Puts the values of earlier answers into a declared request, once, right before it is opened.
 *
 * Why it exists: the path decides which cookies go along and what the history, the terminal and the run resource show, so they must all read the one request that goes out. Called by {@link CarriedValues.requestFor}.
 * @param input - The declared request, the answers and what the run hides ({@link FillInput}).
 * @returns The request with its real path and body and the values in words; or the end of the sentence `Request 2 was not sent: …` for a value that is missing, that is or looks like a secret, or that breaks a rule of a declared request.
 * @example fillCarriedValues({ request: { method: 'GET', path: '/items/{{id}}', carries: { values: [{ name: 'id', request: 1, field: 'id' }] } }, valueOf: () => ({ text: '42', isNumber: true }), hides: { forms: new Set(), hideRoots: (text) => text }, cookieForms: new Set(), signInPath: undefined }) // => { request: { method: 'GET', path: '/items/42', … }, shownPath: '/items/42', carriedValues: [{ request: 1, field: 'id', value: '42' }] }
 */
export function fillCarriedValues(input: FillInput): FilledRequest {
  const { request, valueOf, hides, signInPath } = input
  const { hideRoots } = hides
  const declared = request.carries?.values
  if (!declared) return { request, shownPath: request.path, carriedValues: [] }
  const values = new Map<string, PlainValue>()
  const carriedValues: CarriedValue[] = []
  for (const { name, request: source, field } of declared) {
    const answered = plainValueOf(valueOf(source, field), input)
    if ('problem' in answered)
      return {
        problem: `it carries the ${field} of request ${source}'s answer, and ${answered.problem}`,
      }
    values.set(name, answered)
    carriedValues.push({
      request: source,
      field,
      value: shownValueOf(answered.text, hideRoots),
    })
  }
  const filled = { ...request, ...withValues(request, values) }
  if (fillsSecretPlace(request, (place) => writtenAt(place, values)))
    return {
      problem:
        'with the values of earlier answers in it, one of them stands in a place named like a secret; a token goes along with carries.token, which masks it',
    }
  const brokenRule = brokenRuleOf(filled, signInPath)
  if (brokenRule !== undefined)
    return {
      problem: `with the values of earlier answers in it, it breaks a rule of every request: ${brokenRule}`,
    }
  const { path: shownPath } = withValues(request, values, (text) =>
    shownInPath(text, hideRoots),
  )
  return { request: filled, shownPath, carriedValues }
}

/** Writes the values into the places of a request; `show` changes each before it is written, for what a reader sees. Called by {@link fillCarriedValues}. */
function withValues(
  request: NodeServerRequestDeclaration,
  values: ReadonlyMap<string, PlainValue>,
  show: (text: string) => string = (text) => text,
): { path: string; body?: string } {
  return mapRequestPlaces(request, (place) => writtenAt(place, values, show))
}

/** Gives what goes to one place of a request, as {@link withValues} writes it; `undefined` for a place without a placeholder. */
function writtenAt(
  place: RequestPlace,
  values: ReadonlyMap<string, PlainValue>,
  show: (text: string) => string = (text) => text,
): string | undefined {
  const value = values.get(placeholderNameOf(place.text) ?? '')
  return value && writtenFor(place, { ...value, text: show(value.text) })
}

/** Takes an answered value that may be shown and sent, or says why it goes nowhere. Called by {@link fillCarriedValues}. */
function plainValueOf(
  answered: AnsweredValue | undefined,
  { hides, cookieForms }: Pick<FillInput, 'hides' | 'cookieForms'>,
): AnsweredValue {
  if (!answered) return { problem: 'that request was not answered to the end' }
  if ('problem' in answered) return answered
  // Judged as it goes out and as it is read.
  const readings = [answered.text, readableTextOf(answered.text)]
  if (readings.some((text) => repeatsHiddenValue(text, cookieForms)))
    return { problem: COOKIE_VALUE_PROBLEM }
  if (readings.some((text) => isSecretLikeValue(text, hides.forms)))
    return { problem: SECRET_VALUE_PROBLEM }
  return LONE_SURROGATE.test(answered.text)
    ? { problem: 'that text holds a broken character' }
    : answered
}
