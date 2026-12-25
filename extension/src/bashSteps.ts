import type { BashStopDoubt } from './bashSourceReads'
import type { BashStepKind, BashStopReport } from './pausedBashShell'

/** A step the learner asked for, until it ends. */
type OpenBashStep = {
  /** Why each command it came to could not be shown for certain, since the last pause it led to. */
  readonly passed: BashStopDoubt[]
  /** Whether a shell that was started meanwhile can still end it: only for a step into, and once. */
  mayEnter: boolean
}

/** What a report says about steps. */
type StepReport = Pick<BashStopReport, 'step' | 'isStartedMeanwhile'>

/**
 * The steps the learner asked for that can still end.
 *
 * Why it exists: every shell the script starts inherits the step its parent is at, so several shells can report the same one. The shell it was asked in always ends it, also after a subshell did, so the learner comes back to where they stepped; of the shells it started, one is enough.
 * Used by {@link BashDebugServer}.
 *
 * @example
 * const steps = new BashSteps()
 * const number = steps.begin('over') // the shell hears this number and names it in its reports
 * steps.openAt(report)?.passed.push('other-command')
 * steps.end(report)
 */
export class BashSteps {
  private readonly open = new Map<number, OpenBashStep>()
  private lastNumber = 0

  /** Opens a step and gives its number. */
  begin(kind: BashStepKind): number {
    this.lastNumber += 1
    this.open.set(this.lastNumber, { passed: [], mayEnter: kind === 'into' })
    return this.lastNumber
  }

  /** The step that may end at a reported command; none when it ended, or another shell took its place. */
  openAt(report: StepReport): OpenBashStep | undefined {
    const step = this.open.get(report.step)
    return report.isStartedMeanwhile && !step?.mayEnter ? undefined : step
  }

  /** Notes a pause at a reported command. In the step's own shell it ends the step and every later one: those were asked for in shells it started. */
  end({ step: number, isStartedMeanwhile }: StepReport): void {
    if (number === 0) return
    const step = this.open.get(number)
    if (isStartedMeanwhile) {
      if (step) step.mayEnter = false
      return
    }
    for (const other of this.open.keys())
      if (other >= number) this.open.delete(other)
  }

  /** Why each command could not be shown that the open steps went past since the last pause. */
  passed(): BashStopDoubt[] {
    return [...this.open.values()].flatMap(({ passed }) => passed)
  }

  /** Whether a step has not ended. */
  get isOneOpen(): boolean {
    return this.open.size > 0
  }

  /** Ends all of them: the learner, or the chat, continues. */
  cancel(): void {
    this.open.clear()
  }
}
