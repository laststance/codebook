import { RUST_BUILD_STATE_LIMIT_CHARS } from './constants'
import {
  type BaseLldbHistorySink,
  type LldbRunProfileConfig,
  OwnedLldbRunBase,
  type SharedLldbRunInput,
} from './ownedLldbRunBase'
import type { BuildSpawner } from './utils/buildProcessTypes'
import { buildRustEnvironment } from './utils/buildRustEnvironment'
import type { CargoBuildListener } from './utils/createCargoBuildReader'
import { cutTextToLength } from './utils/cutTextToLength'
import {
  resolveWorkspaceRustPrettyPrinter,
  type ResolveRustToolchainDependencies,
} from './utils/resolveRustToolchain'
import { rustSummaryBoundCommand } from './utils/rustSummaryBoundCommand'

/** Goes back to the start of the terminal's last line and empties it (`ESC [ 2 K`). */
const ERASE_DRAWN_LINE = '\r\u001b[2K'

/** The constructor inputs both Rust runs share: every `codebook-lldb` run's, and the toolchain the Rust formatters come from. */
type SharedRustRunInput = SharedLldbRunInput & {
  toolchainDeps?: ResolveRustToolchainDependencies
  resolvePrettyPrinter?: typeof resolveWorkspaceRustPrettyPrinter
}

/**
 * What the two Rust runs add to {@link OwnedLldbRunBase}: the toolchain's Rust formatters with their 3-level summary bound, whether they were loaded, and the Rust allowlist as `lldb-dap`'s environment.
 *
 * Why it exists: the formatters come from `rustc`'s sysroot and exist for Rust alone; the life cycle of a debugged run does not.
 * Extended by {@link OwnedRustTestRun} and {@link OwnedRustBinRun}.
 */
export abstract class OwnedRustRunBase<
  TState extends string,
  THistory extends BaseLldbHistorySink,
> extends OwnedLldbRunBase<TState, THistory> {
  protected prettyPrintersLoaded = false
  /** Where the running Cargo build stands, private folders hidden; `undefined` before it said anything and once it ended. */
  private buildState?: string
  /** The count of the build drawn in the terminal's last line, which the next write replaces; empty while none is. */
  private drawnCount = ''

  protected constructor(
    private readonly rustDeps: SharedRustRunInput,
    profile: LldbRunProfileConfig,
    initialState: TState,
  ) {
    super(rustDeps, profile, initialState)
  }

  protected adapterEnvironment(): Record<string, string> {
    return buildRustEnvironment(this.rustDeps.env ?? process.env)
  }

  /** Snapshot fields shared identically by `RustTestView` and `RustBinView`. */
  protected override commonViewFields() {
    return {
      ...super.commonViewFields(),
      prettyPrintersLoaded: this.prettyPrintersLoaded,
      ...(this.buildState && !this.isTerminal()
        ? { buildState: this.buildState }
        : {}),
    }
  }

  /**
   * Shows the learner a build that takes minutes: Cargo's own lines in the output terminal, and under them the count, drawn over itself as Cargo draws its bar.
   * The lines go to the terminal alone, never to the output tail or the history: they are not the program's output.
   */
  protected readonly buildListener: CargoBuildListener = {
    onLine: (line) =>
      this.drawBuild(`${this.privateRootHider(line)}\n`, this.drawnCount),
    onState: (state, isCount) => {
      // Hidden whole, then cut: a cut path would no longer be known as a private one.
      this.buildState = cutTextToLength(
        this.privateRootHider(state),
        RUST_BUILD_STATE_LIMIT_CHARS,
      )
      this.drawBuild('', isCount ? state : '')
    },
    onEnd: () => {
      this.buildState = undefined
      this.drawBuild('', '')
    },
  }

  /** Takes the count back before a run that ends during its build leaves the terminal: a stopped or failed run compiles nothing. */
  protected override transition(next: TState): void {
    this.drawBuild('', '')
    super.transition(next)
  }

  /** Writes finished lines over the drawn count and draws the count below them. */
  private drawBuild(lines: string, count: string): void {
    if (this.isTerminal()) return
    const erase = this.drawnCount ? ERASE_DRAWN_LINE : ''
    this.drawnCount = count
    const text = `${erase}${lines}${count}`
    if (text) this.terminalSlot.writeText(text)
  }

  protected async resolveInitCommands(
    rustcExecutable: string,
    workspace: string,
    spawner: BuildSpawner,
  ): Promise<string[]> {
    const resolvePretty =
      this.rustDeps.resolvePrettyPrinter ?? resolveWorkspaceRustPrettyPrinter
    const pretty = await resolvePretty(
      rustcExecutable,
      workspace,
      this.runAbort.signal,
      { ...this.rustDeps.toolchainDeps, spawner },
    )
    this.prettyPrintersLoaded = Boolean(pretty)
    return pretty ? [...pretty.initCommands, rustSummaryBoundCommand()] : []
  }
}
