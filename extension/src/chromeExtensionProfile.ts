import {
  ACTIVE_TIMEOUT_MS,
  CHROME_EXTENSION_MIN_VERSION,
  CHROME_EXTENSION_MINIMUM_EXTENSION_VERSION,
  CHROME_EXTENSION_PROFILE,
  EXTENSION_CLICK_ACTION,
  EXTENSION_CLICK_LIMIT,
  EXTENSION_STOP_LIMIT,
  EXTENSION_WORKER_PAUSE_HOLD_MS,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SETUP_TIMEOUT_MS,
} from './constants'
import { DEFAULT_PAGE_SIZE } from './runtimeSupport/constants'
import type { WxtProjectReport } from './utils/discoverWxtProjects'

/**
 * Describes the chrome-extension profile for `codebook_status`: identity, its one action, limits and machine prerequisites, so an agent knows before a start whether an unpacked extension can run here and what is missing.
 * Called by {@link StudyService.status} with the environment's report.
 * @param prerequisites - Whether the profile can start here and each missing item (Chrome 149 or later, a supported system, the owned adapter), named; the WXT projects of the repository (`wxtProjects`), why that list is incomplete when it is (`wxtProjectsNote`) and, only when one is listed, the external Node the build needs (`wxtNode`).
 * @returns The profile entry; the fix line for an old Chrome is the environment's `missing` sentence.
 * @example
 * describeChromeExtensionProfile({ ready: false, missing: ['Chrome 149 or later is needed to load an unpacked extension; found 148.'] }).prerequisites.ready // => false
 */
export function describeChromeExtensionProfile(prerequisites: {
  ready: boolean
  missing: string[]
  wxtProjects?: WxtProjectReport[]
  wxtProjectsNote?: string
  wxtNode?: { nodeVersion: string | null; nodeReady: boolean }
}) {
  return {
    id: CHROME_EXTENSION_PROFILE,
    title: 'Repository Chrome extension (Manifest V3)',
    description: `Load the repository's own Manifest V3 extension (chrome-mv3-unpacked as it is, wxt-build for a WXT project, or project-build for the project's own build script, any bundler) into a fresh test Chrome with seeded data, perform up to ${EXTENSION_CLICK_LIMIT} declared actions in its popup, extension page, or local content-script host page, and stop in the extension's page, content-script, or service-worker source, or in the routes of its own Node server from the same repository, with native debugger stops.`,
    requiresConfiguration: true,
    configurationVersions: [1],
    minimumExtensionVersion: CHROME_EXTENSION_MINIMUM_EXTENSION_VERSION,
    helpUri: 'codebook://help/chrome-extension',
    adapter: 'chrome-mv3-unpacked',
    // The size of an extension page or a content script's page whose run declares no `viewport`; a popup has its own.
    defaultViewport: DEFAULT_PAGE_SIZE,
    actions: [
      { id: EXTENSION_CLICK_ACTION, title: 'Perform the next declared click' },
    ],
    items: [],
    expectations: [],
    requiredLinks: [],
    capturePhases: [],
    limits: {
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      setupTimeoutMs: REPOSITORY_SETUP_TIMEOUT_MS,
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      pauseHoldTimeoutMs: REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
      workerPauseHoldTimeoutMs: EXTENSION_WORKER_PAUSE_HOLD_MS,
      activeBudget: 'per-action',
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      clicks: EXTENSION_CLICK_LIMIT,
      stops: EXTENSION_STOP_LIMIT,
      minimumChromeVersion: CHROME_EXTENSION_MIN_VERSION,
    },
    prerequisites,
    recording: {
      available: false,
      reason:
        'A chrome-extension run has no application video; its pauses, values and frames are recorded in a history that codebook_explain_node_history saves after codebook_stop.',
    },
  }
}
