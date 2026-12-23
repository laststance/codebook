import type { MacDeveloperModeState } from './rustTestRuntimeTypes'

/** What the machine and the workspace offer for `swift-test`, read for `codebook_status` without running anything of the repository. */
export type SwiftToolchainStatus = {
  ready: boolean
  missing: string[]
  /** The compiler's version, as `Apple Swift version …` names it. */
  swiftVersion?: string
  lldbDapVersion?: string
  /** Whether the workspace tracks a `.swift` file; absent when it was not looked for. */
  hasSwiftSources?: boolean
  developerMode?: MacDeveloperModeState
  /** The resolved tools, kept for the run and never written into the public status. */
  tools?: SwiftTools
}

/** The developer tools one swift-test run uses, all from one developer directory. */
type SwiftTools = {
  /** The canonical folder `xcode-select -p` names: Xcode's `Contents/Developer`, or the Command Line Tools. */
  developerDirectory: string
  lldbDap: string
}
