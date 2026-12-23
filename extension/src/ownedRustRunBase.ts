import {
  type BaseLldbHistorySink,
  type LldbRunProfileConfig,
  OwnedLldbRunBase,
  type SharedLldbRunInput,
} from './ownedLldbRunBase'
import type { BuildSpawner } from './utils/buildProcessTypes'
import { buildRustEnvironment } from './utils/buildRustEnvironment'
import {
  resolveWorkspaceRustPrettyPrinter,
  type ResolveRustToolchainDependencies,
} from './utils/resolveRustToolchain'
import { rustSummaryBoundCommand } from './utils/rustSummaryBoundCommand'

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
    }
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
