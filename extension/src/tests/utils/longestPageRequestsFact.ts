import { describePageRequests } from '../../utils/describePageRequests'
import type {
  PageRequest,
  PageRequestsFact,
} from '../../utils/pageRequestsFact'

/** The parts of a listed request whose words make a `pageRequests` sentence longer or shorter: where the request stands and what answered it. */
type RequestWording = Pick<PageRequest, 'state' | 'status' | 'answeredBy'>

/**
 * Builds a `pageRequests` fact at the size limits the page request log keeps: eight requests with 16-character methods and 2,048-character paths of ASCII letters, sent 599,999 ms after the window's start (the last millisecond of a run's 600,000 ms deadline), requests past the eighth counted and the list unconfirmed; its sentence comes from {@link describePageRequests}.
 *
 * Why it exists: the saved sentence bound and the Study pane's wrapping must hold for the longest sentence a run can save, and which window and which answer words give it is decided by {@link describePageRequests}'s wording. Called by `studyFormat26.test.ts` with the defaults and with each other wording, and by `study-reading-pose-qa.mjs` (compiled) for the pane's line.
 * @param sinceOperation - The window: 0 (the entry load, counted from "the start of the entry load") by default, or an operation's number.
 * @param wording - Where each request stands; by default answered with status 599 by the browser's cache.
 * @returns The fact.
 * @example
 * longestPageRequestsFact().sentence.startsWith('Between the start of the entry load and this pause') // => true
 * longestPageRequestsFact(8, { state: 'unanswered' }).sinceOperation // => 8
 */
export function longestPageRequestsFact(
  sinceOperation = 0,
  wording: RequestWording = {
    state: 'answered',
    status: 599,
    answeredBy: 'browser-cache',
  },
): PageRequestsFact {
  const requests: PageRequest[] = Array.from({ length: 8 }, (_, index) => ({
    method: 'PROPFINDPROPFIND',
    path: `/${String.fromCharCode(97 + index).repeat(2_047)}`,
    type: 'fetch',
    sentAfterMs: 599_999,
    ...wording,
  }))
  const window = {
    sinceOperation,
    requests,
    omitted: 999_999,
    settled: false,
  }
  return {
    available: true,
    ...window,
    basis: 'observed',
    sentence: describePageRequests({ available: true, ...window }),
  }
}
