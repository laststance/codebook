import {
  HTTP_REDIRECT_STATUS_END,
  HTTP_REDIRECT_STATUS_MIN,
  HTTP_SERVER_ERROR_STATUS_MIN,
} from '../constants'
import type { StudyError } from '../errors'
import type { LaravelEntryAnswer } from '../laravelRunTypes'

import { laravelServerFailure } from './laravelServerFailure'
import { redactNextEntryPath } from './redactNextEntryPath'
import { withFinalPeriod } from './withFinalPeriod'

const HTTP_UNAUTHORIZED = 401
const HTTP_FORBIDDEN = 403
const HTTP_NOT_FOUND = 404

/**
 * Whom the application answered, as far as it decides what opens the page.
 * - `saved-session`: the run's browser with the learner's saved session
 * - `guest`: a visitor without a session, since none is set up
 * - `declared-guest`: the same, because the configuration declares `session: "fresh"`
 * - `guest-below-root`: the same, because the application lies below the opened folder's root, where a run uses no saved session
 * - `setup`: the window in which the learner signs in, at the sign-in page itself
 */
export type LaravelVisitor =
  'saved-session' | 'guest' | 'declared-guest' | 'guest-below-root' | 'setup'

/** How a sentence names the visitor behind the page's answer. */
const VISITOR_WORDS: Record<LaravelVisitor, string> = {
  'saved-session': ' with your saved session',
  guest: ' for a visitor who is not signed in',
  'declared-guest': ' for a visitor who is not signed in',
  'guest-below-root': ' for a visitor who is not signed in',
  setup: '',
}

/** What opens a page that only a signed-in visitor sees; nothing for a visitor who has a session or signs in now. */
const SIGN_IN_STEPS: Record<LaravelVisitor, string> = {
  'saved-session': '',
  guest:
    'If the page needs a sign-in, run Codebook: Set Up Saved Session… and sign in there. Otherwise ',
  'declared-guest':
    'If the page needs a sign-in, remove session: "fresh" from the configuration, so that the run uses the saved session. Otherwise ',
  'guest-below-root':
    "A run below the opened folder's root uses no saved session. If the page needs a sign-in, begin at the sign-in page and type the password into the editor's box; the run goes on to this page only where the application changes pages without loading a document, as Inertia and wire:navigate do. Otherwise ",
  setup: '',
}

/** Tells whether a status is a redirect. @example isRedirect(302) // => true */
const isRedirect = (status: number): boolean =>
  status >= HTTP_REDIRECT_STATUS_MIN && status < HTTP_REDIRECT_STATUS_END

/** Tells whether the page shows, or leads to one that may. Called by {@link laravelEntryRefusal}. */
function isUsable(
  { status, location }: LaravelEntryAnswer,
  visitor: LaravelVisitor,
): boolean {
  // Nobody gets an answer over https, whoever asks.
  if (location?.isOverHttps) return false
  // The sign-in page of the setup window: only one that is broken for everybody is of no use there, a way to another site can be the sign-in itself.
  if (visitor === 'setup')
    return status !== HTTP_NOT_FOUND && status < HTTP_SERVER_ERROR_STATUS_MIN
  return isRedirect(status)
    ? location?.isOwn === true
    : status < HTTP_REDIRECT_STATUS_MIN
}

/** Why a page of the application can be missing at the address of the run: there it has one name, `localhost`. */
const NO_ROUTE_OF_A_DOMAIN =
  'A route that belongs to a domain of its own (`Route::domain`) has no page at localhost.'

/** The exceptions by which Laravel names what an application lacks, each with the commands that bring it. */
const LACKS: readonly { said: RegExp; step: string }[] = [
  {
    // The built scripts of a page are not there, or are those of an older project.
    said: /\b(?:Vite|Mix) manifest not found|\bUnable to locate (?:file in Vite manifest|Mix file)/i,
    step: 'The page needs its built assets: run `npm install` and `npm run build` in the folder of the application, then start again.',
  },
  {
    said: /\bNo application encryption key has been specified/i,
    step: 'The application has no key: run `php artisan key:generate` in the folder of the application, then start again.',
  },
]

/** Writes the first letter of a sentence large. @example capitalized('open the page.') // => 'Open the page.' */
const capitalized = (sentence: string): string =>
  `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`

/** Says what the learner does next. Called by {@link laravelEntryRefusal}. @example nextStepOf({ status: 404 }, 'setup') // => 'Declare the path as its address bar shows it. A route that belongs to …' */
function nextStepOf(
  { status, exception = '' }: LaravelEntryAnswer,
  visitor: LaravelVisitor,
): string {
  const lack = LACKS.find(({ said }) => said.test(exception))
  if (lack) return lack.step
  const isSignedIn = visitor === 'saved-session'
  if (isSignedIn && [HTTP_UNAUTHORIZED, HTTP_FORBIDDEN].includes(status))
    return 'Declare a page that this member may open, or run Codebook: Set Up Saved Session… again and sign in as one who may. Then start again.'
  const step =
    status === HTTP_NOT_FOUND
      ? `declare the path as its address bar shows it${isSignedIn ? ' while you are signed in' : ''}. ${NO_ROUTE_OF_A_DOMAIN}`
      : 'open the application as you usually do to see whether it runs, then start again.'
  return capitalized(`${SIGN_IN_STEPS[visitor]}${step}`)
}

/**
 * Judges what the entry page of a Laravel application answered: a page that shows, or one the run cannot start from.
 *
 * Why it exists: an application answers a guest otherwise than a member: with 404 to hide a page, with 403, or with 500 from a page that reads the member's name. So the sentence says for whom the page failed, and what opens it.
 * Called by {@link LaravelRun} for the request without a session and for the page as its browser loaded it, and by {@link planLaravelSetupPage} for the sign-in page.
 *
 * @param entry.entryPath - The page's path as declared; its query's values are left out of the sentence.
 * @param entry.answer - What it answered, hidden already.
 * @param entry.visitor - Whom it answered.
 * @returns `LARAVEL_SERVER_FAILED` with `entry-not-found` for 404 and with `entry-error` for every other refusal and for a redirect to another site or to https; `undefined` for a page that shows or leads to another one of the application, and for a sign-in page that is not broken.
 * @example laravelEntryRefusal({ entryPath: '/orders', answer: { status: 403 }, visitor: 'guest' })?.message
 * // => 'The page /orders answered 403 for a visitor who is not signed in. If the page needs a sign-in, run Codebook: Set Up Saved Session… and sign in there. Otherwise open the application …'
 */
export function laravelEntryRefusal({
  entryPath,
  answer,
  visitor,
}: {
  entryPath: string
  answer: LaravelEntryAnswer
  visitor: LaravelVisitor
}): StudyError | undefined {
  if (isUsable(answer, visitor)) return undefined
  const { status, exception, location } = answer
  const path = redactNextEntryPath(entryPath)
  if (location?.isOverHttps)
    return laravelServerFailure(
      'entry-error',
      `The page ${path} answered ${status}, a redirect to its own address over https, and PHP's web server speaks http only. The application forces https, for example with \`URL::forceScheme('https')\`: it has to leave that out on this machine, as with \`php artisan serve\`. Then start again.`,
      { status },
    )
  const who = VISITOR_WORDS[visitor]
  const nextStep = nextStepOf(answer, visitor)
  if (status === HTTP_NOT_FOUND)
    return laravelServerFailure(
      'entry-not-found',
      `The application has no page at ${path}${who} (404). ${nextStep}`,
      { status },
    )
  const said = [
    `The page ${path} answered ${status}${who}`,
    ...(isRedirect(status) ? ['a redirect to another site'] : []),
  ].join(', ')
  const sentence = exception === undefined ? said : `${said}: ${exception}`
  return laravelServerFailure(
    'entry-error',
    `${withFinalPeriod(sentence)} ${nextStep}`,
    { status },
  )
}
