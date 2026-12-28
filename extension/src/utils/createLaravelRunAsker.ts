import { NODE_SERVER_MODAL_RUN_ID_CHARS } from '../constants'
import type { RunId, RuntimeId } from '../domainTypes'

import { askRunConfirmation } from './askRunConfirmation'
import type { ShowModalQuestion } from './askToSendStateChangingRequest'

/** What the question before a Laravel page run names; every text is hidden already. */
export type LaravelRunQuestion = {
  runId: RunId | RuntimeId
  /** The name of the application's folder. */
  folderName: string
  packageRoot: string
  laravelVersion: string
  phpVersion: string
  phpPath: string
  /** Whether the project's own Vite is started beside PHP. */
  startsVite: boolean
  /** Set when a stop lies in PHP. */
  debugger?: { xdebugVersion: string; stops: number }
  /** What the declaration adds for PHP. */
  environment: Readonly<Record<string, string>>
}

/** Opens the editor's question; resolves `true` only when the learner agrees while the run still waits. */
export type LaravelRunAsker = (
  question: LaravelRunQuestion,
  signal: AbortSignal,
) => Promise<boolean>

/** The label of the dialog's one button; the editor adds Cancel itself. */
const START_APPLICATION_LABEL = 'Start'

/** Words what PHP does at the stops. Called by {@link createLaravelRunAsker}. @example pausesSentence({ xdebugVersion: '3.5.3', stops: 1 }) // => ' PHP pauses at 1 line, under Xdebug 3.5.3.' */
function pausesSentence({
  xdebugVersion,
  stops,
}: NonNullable<LaravelRunQuestion['debugger']>): string {
  return ` PHP pauses at ${stops} ${stops === 1 ? 'line' : 'lines'}, under Xdebug ${xdebugVersion}.`
}

/** Words what is started, and what each part leaves in the project. Nothing speaks of a Vite where none is started. Called by {@link createLaravelRunAsker}. */
const PARTS = {
  phpAlone: {
    beside: '',
    writes:
      'Laravel does what it does on each start: logs and views in storage/.',
  },
  withVite: {
    beside: ', its Vite dev server beside it,',
    writes:
      "Laravel and Vite do what they do on each start: logs and views in storage/, public/hot while Vite runs, and what the project's own Vite plugins generate.",
  },
} as const

/** Words the declared variables. Called by {@link createLaravelRunAsker}. @example additionsSentence({ QUEUE_CONNECTION: 'sync' }) // => ' It adds for PHP: QUEUE_CONNECTION=sync.' */
function additionsSentence(
  environment: LaravelRunQuestion['environment'],
): string {
  const added = Object.entries(environment).map(
    ([name, value]) => `${name}=${value}`,
  )
  return added.length > 0 ? ` It adds for PHP: ${added.join(', ')}.` : ''
}

/**
 * Makes the question a learner answers before a Laravel page run starts the application.
 * Why it exists: the run uses the learner's own database, which no other page adapter does by itself, and Codebook cannot undo what the page saves there. The chat cannot answer the dialog.
 * Called by `createEnvironment` once per editor window; asked by {@link confirmLaravelRun}.
 * @param show - The editor's modal dialog.
 * @param notifyEnded - Shows a notice when the answer comes after the run stopped waiting.
 * @returns The asker, `true` only for **Start** while the run waits.
 * @example await createLaravelRunAsker(show, notifyEnded)({ runId: 'r1', folderName: 'shop', packageRoot: '.', laravelVersion: '13.41.0', phpVersion: '8.5.13', phpPath: '/usr/bin/php', startsVite: false, environment: {} }, signal)
 */
export function createLaravelRunAsker(
  show: ShowModalQuestion,
  notifyEnded: (shortRunId: string) => void,
): LaravelRunAsker {
  return (question, signal) => {
    const { folderName, packageRoot, laravelVersion } = question
    const { phpVersion, phpPath, environment } = question
    const shortRunId = question.runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)
    const pauses = question.debugger ? pausesSentence(question.debugger) : ''
    const { beside, writes } =
      PARTS[question.startsVite ? 'withVite' : 'phpAlone']
    return askRunConfirmation(
      show,
      notifyEnded,
      {
        title: `Start ${folderName} for this page run?`,
        detail: `Codebook will start this Laravel ${laravelVersion} application (folder ${packageRoot}) with PHP ${phpVersion} (${phpPath}) on 127.0.0.1${beside} and open its page in Codebook's own browser, for run ${shortRunId}.${pauses} The application uses the database and the services of its .env file, and what the page does there is real: Codebook does not undo it. Codebook writes nothing into the project; ${writes}${additionsSentence(environment)} If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.`,
        label: START_APPLICATION_LABEL,
        shortRunId,
      },
      signal,
    )
  }
}
