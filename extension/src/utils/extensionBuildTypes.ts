import type { ChromeExtensionConfiguration } from '../chromeExtensionConfigSchemas'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'

/** The external Node as {@link resolveExternalNode} returns it, or none when it could not be resolved. */
export type ExtensionBuildNode =
  { executable: string; version: string } | undefined

/** What both builds of an extension are given: {@link buildWxtExtension} and {@link buildProjectExtension}. */
type ExtensionBuildInput = {
  /** The Git repository root (the tracked-file check runs from it). */
  repositoryRoot: string
  /** The real path of `extensionRoot`, inside the repository. */
  projectRoot: string
  node: ExtensionBuildNode
  signal: AbortSignal
  clock?: BuildClock
  spawner?: BuildSpawner
}

/** What {@link buildWxtExtension} needs to build one WXT project. */
export type WxtBuildInput = ExtensionBuildInput & {
  /** The run's private folder; the build goes to `wxt-build/` inside it. */
  privateFolder: string
}

/** What {@link buildProjectExtension} needs to run the project's own build. */
export type ProjectBuildInput = ExtensionBuildInput & {
  build: NonNullable<ChromeExtensionConfiguration['build']>
}

/** The caller's signal ended the build and the tracked files are verified unchanged; the caller maps this to its stop error. */
type CancelledBuild = { kind: 'cancelled' }

/** A build that wrote an extension. */
type FinishedBuild = {
  kind: 'built'
  /** The folder to load as an unpacked extension. */
  loadRoot: string
  durationMs: number
}

/** The outcome of a WXT build that was not refused. */
export type WxtBuildResult =
  (FinishedBuild & { wxtVersion: string }) | CancelledBuild

/** The outcome of a project's own build that was not refused. */
export type ProjectBuildResult = FinishedBuild | CancelledBuild
