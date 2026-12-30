import { AsyncLocalStorage } from 'node:async_hooks'

import { KeyboardNeedsPressError } from '../errors'

/** A chat's open of a replay, as far as the learner's keyboard goes. */
export interface ChatOpen {
  /** Whether the learner pressed **Open Replay** for it: its replay may take the keyboard then, also in a load that restarts the open, and nobody asks again. */
  isKeyboardAllowed?: boolean
}

/** One try of a part of a chat's open ({@link tryWithoutKeyboard}). */
interface OpenAttempt {
  readonly open: ChatOpen
  /** Aborts as something in the try would take the keyboard, so that all of it ends as a cancelled entry does. */
  readonly refusal: AbortController
  isOver: boolean
}

/**
 * The editor's commands that leave the keyboard where it is, so far as Codebook runs them; {@link movesKeyboard} takes every other one for a command that moves it, also one that is added later.
 * A new group is focused only when the editor area has the keyboard already, and never takes it from a view, a chat or the terminal (read in VS Code 1.151.1); a learner who types in a file is told where the keyboard went ({@link APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE}).
 */
const KEYBOARD_KEEPING_COMMANDS: ReadonlySet<string> = new Set([
  'setContext',
  'vscode.getEditorLayout',
  'vscode.setEditorLayout',
  'workbench.action.decreaseViewHeight',
  'workbench.action.increaseViewHeight',
  'workbench.action.keepEditor',
  'workbench.action.lockEditorGroup',
  'workbench.action.newGroupLeft',
  'workbench.action.newGroupRight',
  'workbench.action.unlockEditorGroup',
])

/** Says whether a value is an object with this key. @example hasKey({ args: 1 }, 'args') // => true */
const hasKey = <Key extends string>(
  value: unknown,
  key: Key,
): value is Record<Key, unknown> =>
  typeof value === 'object' && value !== null && key in value

/**
 * Says whether an editor command can take the keyboard from where the learner has it; asked by {@link PlacementReport.executeEditorCommand} for each one.
 * @param command - The command's id.
 * @param argument - Its first argument: `{ preserveFocus: true }` keeps the keyboard, and a batch of `runCommands` moves it when one of its commands does.
 * @returns `false` only for a command that is known to leave it.
 * @example movesKeyboard('workbench.action.focusSecondEditorGroup') // => true
 * @example movesKeyboard('codebook.learningSummary.focus', { preserveFocus: true }) // => false
 */
export function movesKeyboard(command: string, argument?: unknown): boolean {
  if (command === 'runCommands')
    return !(
      hasKey(argument, 'commands') &&
      Array.isArray(argument.commands) &&
      argument.commands.every(
        (each: unknown) =>
          (typeof each === 'string' && !movesKeyboard(each)) ||
          (hasKey(each, 'command') &&
            typeof each.command === 'string' &&
            !movesKeyboard(
              each.command,
              hasKey(each, 'args') ? each.args : undefined,
            )),
      )
    )
  return !(
    KEYBOARD_KEEPING_COMMANDS.has(command) ||
    (hasKey(argument, 'preserveFocus') && argument.preserveFocus === true)
  )
}

/** The try of a chat's open that the running work belongs to, carried by the work itself through every wait. */
const attempts = new AsyncLocalStorage<OpenAttempt>()

/** The try that the running work belongs to, while it goes on. @example currentAttempt()?.open */
function currentAttempt(): OpenAttempt | undefined {
  const attempt = attempts.getStore()
  return attempt?.isOver ? undefined : attempt
}

/**
 * Does a part of a chat's open, and ends it right before anything in it would take the learner's keyboard without their press.
 *
 * Why not a look before each command: the way to a replay's place has many steps that focus an editor group, each for a reason of its own, and one that nobody had looked at took the letters of a commit message. So {@link PlacementReport}, which every command, show and reveal of the workspace goes through, asks {@link refusalOfKeyboardMove} whoever sent it, and the open is known by the asynchronous work it began, not by an argument that a step can leave out.
 * {@link ReplayOpening} does each part of a chat's open this way. The first step that would take the keyboard ends the part as a cancellation ends an entry, which leaves the window as it was, and the learner is asked. What the learner does themselves meanwhile belongs to no try and goes on as ever.
 * @param open - The chat's open.
 * @param signal - Its cancellation.
 * @param work - The part; the signal it gets aborts with the refusal as well, so that a step which reports a failure and goes on ends too.
 * @returns What `work` returns, or `'needs-press'` when it was ended for the keyboard.
 * @throws What `work` throws for any other reason.
 * @example if ((await tryWithoutKeyboard(open, signal, (tried) => arrange(tried))) === 'needs-press') await askToPlaceReplay(awaitedReplay, studyId, signal)
 */
export async function tryWithoutKeyboard<Result>(
  open: ChatOpen,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<Result>,
): Promise<{ result: Result } | 'needs-press'> {
  const attempt: OpenAttempt = {
    open,
    refusal: new AbortController(),
    isOver: false,
  }
  const refused = attempt.refusal.signal
  try {
    const result = await attempts.run(attempt, () =>
      work(AbortSignal.any([signal, refused])),
    )
    return refused.aborted ? 'needs-press' : { result }
  } catch (error) {
    signal.throwIfAborted()
    if (refused.aborted) return 'needs-press'
    throw error
  } finally {
    // A timer the open began can run for the window's whole life; what it does later is no part of the open.
    attempt.isOver = true
  }
}

/**
 * Does what the learner asked for with a press on a notice that a chat's open showed: it is their own work, and may move the keyboard while that open still goes on. Called by {@link tellKeyboardNoticeOnce}.
 * @param work - What the press does.
 * @returns What `work` returns.
 * @example await asLearnersOwn(action.run)
 */
export function asLearnersOwn<Result>(work: () => Result): Result {
  return attempts.exit(work)
}

/** Says whether the running work belongs to a chat's open; {@link ReplayOpening.windowWaitMs} asks it. @example isInChatsOpen() // => true in the reader's entry of that open */
export function isInChatsOpen(): boolean {
  return currentAttempt() !== undefined
}

/** Says whether the running work may not take the keyboard, for a step that can do without it. @example isKeyboardWithheld() // => false once the learner pressed Open Replay */
export function isKeyboardWithheld(): boolean {
  const attempt = currentAttempt()
  return attempt !== undefined && !attempt.open.isKeyboardAllowed
}

/**
 * Refuses to take the keyboard for a chat's open that the learner has not pressed Open Replay for, and ends the {@link tryWithoutKeyboard} the call belongs to; asked right before each such command, show and reveal by {@link PlacementReport}, and earlier by a step that would change something first.
 * @returns The error to end the call with; `undefined` when the keyboard may move, as for the learner's own work and after their press.
 * @example const refusal = refusalOfKeyboardMove(); if (refusal) return Promise.reject(refusal)
 */
export function refusalOfKeyboardMove(): KeyboardNeedsPressError | undefined {
  const attempt = currentAttempt()
  if (!attempt || !isKeyboardWithheld()) return undefined
  const refusal = new KeyboardNeedsPressError(
    'Placing the replay takes the keyboard, and the learner has not pressed Open Replay yet.',
  )
  attempt.refusal.abort(refusal)
  return refusal
}

/** Throws what {@link refusalOfKeyboardMove} gives, for a call without a promise. @example assertKeyboardMayMove() */
export function assertKeyboardMayMove(): void {
  const refusal = refusalOfKeyboardMove()
  if (refusal) throw refusal
}
