import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  API_ROUTE_STUDY_VERSION,
  DEV_SERVER_STUDY_VERSION,
  ENTRY_BROWSER_STUDY_VERSION,
  EXPO_WEB_API_SERVER_STUDY_VERSION,
  EXPO_WEB_STUDY_VERSION,
  HOLD_STUDY_VERSION,
  LARAVEL_STUDY_VERSION,
  MODULE_EVALUATION_STUDY_VERSION,
  OPERATIONS_CONFIG_VERSION,
  NEXT_LIBRARY_STUDY_VERSION,
  OPERATIONS_STUDY_VERSION,
  PACKAGE_ROOT_STUDY_VERSION,
  PAGE_NOT_DRAWN_STUDY_VERSION,
  PAGE_REQUESTS_STUDY_VERSION,
  PRESS_STUDY_VERSION,
  REACT_SCRIPTS_LIBRARY_STUDY_VERSION,
  REACT_SCRIPTS_STUDY_VERSION,
  RECORDED_LOCATION_STUDY_VERSION,
  REDACTED_CITATION_STUDY_VERSION,
  REVERSE_PROXY_STUDY_VERSION,
  STATIC_PAGE_STUDY_VERSION,
  ROUTE_HANDLER_STUDY_VERSION,
  SERVER_RENDER_STUDY_VERSION,
  GUARDED_VISIT_STUDY_VERSION,
  SEVERAL_PAGES_STUDY_VERSION,
  TYPED_TEXT_STUDY_VERSION,
  UNMET_DECLARATION_STUDY_VERSION,
  VITE_API_SERVER_STUDY_VERSION,
  VITE_LIBRARY_STUDY_VERSION,
  VITE_PACKAGE_ROOT_STUDY_VERSION,
  VITE_SERVER_STUDY_VERSION,
} from '../constants'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

/** The version 3 shape of a retained configuration, the only one that can declare `library` or `apiServer`. */
type OperationsConfiguration = Extract<
  RetainedRepositoryConfiguration,
  { version: 3 }
>

import { afterOperationOf } from './afterOperationOf'
import { configuredStops } from './configuredStops'
import { declaresDevServer } from './declaresDevServer'
import { declaresEntryBrowserStop } from './declaresEntryBrowserStop'
import { declaresLaravelPage } from './declaresLaravelPage'
import { declaresPressOperation } from './declaresPressOperation'
import { declaresReverseProxy } from './declaresReverseProxy'
import { declaresSeveralPages, namesPages } from './declaresSeveralPages'
import { declaresStopHold } from './declaresStopHold'
import { declaresTypedText } from './declaresTypedText'
import { declaresViteServerStop } from './declaresViteServerStop'
import { mayHoldFormat28Fields } from './format28Fields'

/** What the helpers here read of a saved study: its format number and its sealed configuration. */
type StudyFormatSubject = Pick<ConfiguredStudy, 'version' | 'configuration'>

/** The fields of an observation the evidence rules read: the format 12 to 14 fields, the format 26 fact and the format 27 field. */
type FormatEvidence = {
  scope?: string
  attribution?: string
  execution?: string
  pageRequests?: unknown
  pageDrawn?: boolean
}

/** What the helpers that read observations take of a saved study: its format number, its sealed configuration and its observations. */
type StudyEvidenceSubject = StudyFormatSubject & {
  observations: readonly FormatEvidence[]
}

/**
 * Reads the package folder a configuration declares, whatever shape holds it.
 * Called by {@link studyFormatOfConfiguration} and {@link isReadableStudyFormatOfConfiguration}; the field exists only on a version 3 configuration.
 * @param configuration - The sealed configuration.
 * @returns The `packageRoot` value, or `undefined` when the configuration carries none.
 * @example packageRootOf({ ...configuration, packageRoot: 'apps/web' }) // => 'apps/web'
 */
function packageRootOf(
  configuration: ConfiguredStudy['configuration'],
): string | undefined {
  // Only a version 3 configuration declares the field.
  return configuration.version === OPERATIONS_CONFIG_VERSION
    ? configuration.packageRoot
    : undefined
}

/**
 * Says whether a study format is one of the two that hold a run's `apiServer`: format 19 (`expo-web-dev`) and format 20 (`vite-dev`).
 * The one place that names both formats; called by {@link evidenceFormatOfStudy}, {@link observationOfFormat}, {@link assertObservationFormatFields} and {@link configuredStudySchema}'s readers instead of comparing a study version with 19.
 * @param version - The study's saved format.
 * @returns `true` for 19 and 20.
 * @example isApiServerStudyFormat(20) // => true
 */
export function isApiServerStudyFormat(version: number): boolean {
  return (
    version === EXPO_WEB_API_SERVER_STUDY_VERSION ||
    version === VITE_API_SERVER_STUDY_VERSION
  )
}

/**
 * Gives the format of a run that declares `apiServer`, or `undefined` when the adapter or the declaration says otherwise.
 * Why it exists: keeps {@link studyFormatOfConfiguration} within the Fallow limits; an explicit `apiServer: undefined` declares nothing.
 * Called by {@link studyFormatOfConfiguration}.
 * @param configuration - A version 3 configuration.
 * @returns 19 for `expo-web-dev`, 20 for `vite-dev`, `undefined` for a run without `apiServer` or another adapter.
 * @example apiServerFormatOf({ adapter: 'vite-dev', apiServer }) // => 20
 */
function apiServerFormatOf(
  configuration: OperationsConfiguration,
):
  | typeof EXPO_WEB_API_SERVER_STUDY_VERSION
  | typeof VITE_API_SERVER_STUDY_VERSION
  | undefined {
  if (configuration.apiServer === undefined) return undefined
  if (configuration.adapter === 'expo-web-dev')
    return EXPO_WEB_API_SERVER_STUDY_VERSION
  return configuration.adapter === 'vite-dev'
    ? VITE_API_SERVER_STUDY_VERSION
    : undefined
}

/**
 * Derives the evidence rules a version 3 configuration needs: format 8 rules for any server stop, a stop with `afterOperation: 0` or no `operations`, else format 7 rules (browser-only stops).
 * Called by {@link studyFormatOfConfiguration} for a configuration without a package folder and by {@link evidenceFormatOfStudy} for a format 9 or 10 study.
 * @param configuration - A version 3 configuration.
 * @returns {@link SERVER_RENDER_STUDY_VERSION} or {@link OPERATIONS_STUDY_VERSION}.
 * @example derivedEvidenceFormat({ version: 3, participant: 'server', afterOperation: 0 }) // => 8
 */
function derivedEvidenceFormat(
  configuration: RetainedRepositoryConfiguration,
): typeof SERVER_RENDER_STUDY_VERSION | typeof OPERATIONS_STUDY_VERSION {
  // Read as possibly absent: a configuration without `operations` is a saved-session run of entry-render stops only.
  const operations: readonly unknown[] | undefined =
    configuration.version === OPERATIONS_CONFIG_VERSION
      ? configuration.operations
      : undefined
  const needsServerRenderFormat =
    operations === undefined ||
    configuredStops(configuration).some(
      (stop) => stop.participant === 'server' || afterOperationOf(stop) === 0,
    )
  return needsServerRenderFormat
    ? SERVER_RENDER_STUDY_VERSION
    : OPERATIONS_STUDY_VERSION
}

/**
 * Gives the study format a sealed configuration takes when it declares neither a `press` operation nor `reverseProxy`: the format of its other features.
 * Why it exists: formats 21 ({@link PRESS_STUDY_VERSION}) and 22 ({@link REVERSE_PROXY_STUDY_VERSION}) keep every fact this format keeps (both keys are orthogonal to the underlying format), so {@link studyRulesVersionOf} and {@link isReadableStudyFormatOfConfiguration} ask for it. Called by {@link studyFormatOfConfiguration} and those two; {@link legacyStudyFormatOfConfiguration} keeps the mapping of archives saved before format 6.
 * @param configuration - The sealed configuration of the run.
 * @returns
 * - {@link VITE_API_SERVER_STUDY_VERSION} (20) for a version 3 `vite-dev` configuration that declares `apiServer`
 * - {@link EXPO_WEB_API_SERVER_STUDY_VERSION} (19) for a version 3 `expo-web-dev` configuration that declares `apiServer`
 * - {@link NEXT_LIBRARY_STUDY_VERSION} (18) for a version 3 `next-dev-webpack` configuration that declares `library`
 * - {@link REACT_SCRIPTS_LIBRARY_STUDY_VERSION} (17) for a version 3 `react-scripts-dev` configuration that declares `library`
 * - {@link REACT_SCRIPTS_STUDY_VERSION} (11) for every other version 3 `react-scripts-dev` configuration, whatever its `packageRoot` (absent, `"."` or nested)
 * - {@link EXPO_WEB_STUDY_VERSION} (15) for every other version 3 `expo-web-dev` configuration, whatever its `packageRoot`
 * - {@link VITE_LIBRARY_STUDY_VERSION} (16) for a version 3 `vite-dev` configuration that declares `library`
 * - {@link VITE_PACKAGE_ROOT_STUDY_VERSION} (10) for a version 3 `vite-dev` configuration whose `packageRoot` is a folder other than `"."`
 * - {@link PACKAGE_ROOT_STUDY_VERSION} (9) for any other version 3 configuration whose `packageRoot` is a folder other than `"."`
 * - {@link SERVER_RENDER_STUDY_VERSION} (8) for a version 3 configuration with any server stop, a stop with `afterOperation: 0` or no `operations`
 * - {@link OPERATIONS_STUDY_VERSION} (7) for every other version 3 configuration (browser stops only), written exactly as 0.2.72.0 writes it
 * - {@link RECORDED_LOCATION_STUDY_VERSION} (6) for versions 1 and 2
 * @example
 * studyFormatOfConfiguration({ version: 3, participant: 'browser', afterOperation: 1, operations: [op] }) // => 7
 * studyFormatOfConfiguration({ version: 3, participant: 'server', afterOperation: 0 }) // => 8
 * studyFormatOfConfiguration({ version: 3, packageRoot: 'apps/web', participant: 'browser', afterOperation: 1, operations: [op] }) // => 9
 * studyFormatOfConfiguration({ version: 3, adapter: 'vite-dev', packageRoot: 'apps/web', participant: 'browser', afterOperation: 1, operations: [op] }) // => 10
 */
function studyFormatWithoutPress(
  configuration: ConfiguredStudy['configuration'],
): ConfiguredStudy['version'] {
  if (configuration.version !== OPERATIONS_CONFIG_VERSION)
    return RECORDED_LOCATION_STUDY_VERSION
  // Every static-page run takes format 23, root or nested, with or without `library`: an older Codebook refuses the adapter value, so it must list the study as saved by a newer Codebook.
  if (configuration.adapter === 'static-page') return STATIC_PAGE_STUDY_VERSION
  // A next-dev-webpack run that declares `library` takes format 18: an older Codebook refuses the key, so it must list the study as saved by a newer Codebook (an explicit `library: undefined` declares nothing). Format 18 never moves to 12 to 14: it holds those fields itself.
  if (
    configuration.adapter === 'next-dev-webpack' &&
    configuration.library !== undefined
  )
    return NEXT_LIBRARY_STUDY_VERSION
  // A react-scripts-dev run that declares `library` takes format 17: an older Codebook refuses the key, so it must list the study as saved by a newer Codebook (an explicit `library: undefined` declares nothing).
  if (
    configuration.adapter === 'react-scripts-dev' &&
    configuration.library !== undefined
  )
    return REACT_SCRIPTS_LIBRARY_STUDY_VERSION
  // Every other react-scripts-dev run takes format 11, root or nested: an older Codebook refuses the adapter value, so it must list the study as saved by a newer Codebook.
  if (configuration.adapter === 'react-scripts-dev')
    return REACT_SCRIPTS_STUDY_VERSION
  // A run that declares `apiServer` takes format 19 (`expo-web-dev`) or 20 (`vite-dev`): an older Codebook refuses the key, so it must list the study as saved by a newer Codebook (an explicit `apiServer: undefined` declares nothing).
  const apiServerFormat = apiServerFormatOf(configuration)
  if (apiServerFormat !== undefined) return apiServerFormat
  // Every other expo-web-dev run takes format 15, root or nested, for the same reason.
  if (configuration.adapter === 'expo-web-dev') return EXPO_WEB_STUDY_VERSION
  // A Vite run that declares `library` takes format 16: an older Codebook refuses the key, so it must list the study as saved by a newer Codebook.
  if (
    configuration.adapter === 'vite-dev' &&
    configuration.library !== undefined
  )
    return VITE_LIBRARY_STUDY_VERSION
  // A package folder other than the repository root makes a study no earlier Codebook can run or read.
  const packageRoot = packageRootOf(configuration)
  if (packageRoot !== undefined && packageRoot !== '.')
    // A nested Vite app takes format 10: 0.2.77.0 cannot parse a Vite `packageRoot` inside format 9, so it would read it as unreadable instead of as saved by a newer Codebook.
    return configuration.adapter === 'vite-dev'
      ? VITE_PACKAGE_ROOT_STUDY_VERSION
      : PACKAGE_ROOT_STUDY_VERSION
  return derivedEvidenceFormat(configuration)
}

/**
 * Gives the format a configuration takes only because of a key an older Codebook refuses: 22 for `reverseProxy`, else 21 for a `press` operation.
 * Why it exists: both formats keep every fact of the underlying run, so the format decision and the readable-format rule ask this one question; `reverseProxy` wins over a press, as the newer format.
 * Called by {@link studyFormatOfConfiguration} and {@link isReadableStudyFormatOfConfiguration}.
 * @param configuration - The sealed configuration of the run.
 * @returns {@link REVERSE_PROXY_STUDY_VERSION} (22), {@link PRESS_STUDY_VERSION} (21), or `undefined` for a configuration that declares neither (or is not version 3).
 * @example
 * keyOnlyFormatOf({ version: 3, reverseProxy: { origin: 'https://app.example.test', upstreamPort: 4310 } }) // => 22
 * keyOnlyFormatOf({ version: 3 }) // => undefined
 */
function keyOnlyFormatOf(
  configuration: ConfiguredStudy['configuration'],
): typeof PRESS_STUDY_VERSION | typeof REVERSE_PROXY_STUDY_VERSION | undefined {
  if (configuration.version !== OPERATIONS_CONFIG_VERSION) return undefined
  if (declaresReverseProxy(configuration)) return REVERSE_PROXY_STUDY_VERSION
  return declaresPressOperation(configuration) ? PRESS_STUDY_VERSION : undefined
}

/**
 * Gives the study format a new save of a sealed configuration takes: a pure function of the configuration, so the format is fixed before the first checkpoint and never changes within a run.
 * Called by {@link captureStudy} when it writes a checkpoint and by {@link validateConfiguredStudyEvidence} when it reads one.
 * @param configuration - The sealed configuration of the run.
 * @returns {@link LARAVEL_STUDY_VERSION} (33) for a `laravel-dev` configuration, whatever else it declares; {@link REVERSE_PROXY_STUDY_VERSION} (22) for a version 3 configuration that declares `reverseProxy`, whatever else it declares (a press included); {@link PRESS_STUDY_VERSION} (21) for one that declares a `press` operation; otherwise the format {@link studyFormatWithoutPress} gives (6 to 20).
 * @example
 * studyFormatOfConfiguration({ version: 3, participant: 'browser', afterOperation: 1, operations: [clickOperation] }) // => 7
 * studyFormatOfConfiguration({ version: 3, participant: 'browser', afterOperation: 1, operations: [pressOperation] }) // => 21
 * studyFormatOfConfiguration({ version: 3, adapter: 'next-dev-webpack', reverseProxy: { origin: 'https://app.example.test', upstreamPort: 4310 } }) // => 22
 */
export function studyFormatOfConfiguration(
  configuration: ConfiguredStudy['configuration'],
): ConfiguredStudy['version'] {
  const decided =
    configuration.version === OPERATIONS_CONFIG_VERSION
      ? onlyReadableFormatOf(configuration)
      : undefined
  if (decided !== undefined) return decided
  // A press or a reverse proxy makes an older Codebook list the study as saved by a newer one; the facts of the underlying run stay those of studyFormatWithoutPress.
  return (
    keyOnlyFormatOf(configuration) ?? studyFormatWithoutPress(configuration)
  )
}

/**
 * Gives the format whose configuration-derived rules a saved study follows: its own version, except that a format 21, 22 or 24 to 32 study follows the rules of the format its configuration takes without the press.
 * Why it exists: formats 21 and 22 keep every fact the underlying run's format keeps (`apiRequest`, library facts, evidence rules); the sites that compare a study version with a specific format for such a rule ask here instead of reading `study.version`. Formats 26 to 28 keep the rules of their base format, whose configuration-derived rules are these too (formats 12 to 14 follow the rules of the Next format 8 or 9 they move from). Called by {@link evidenceFormatOfStudy}, {@link assertObservationFormatFields}, {@link observationOfFormat}, {@link captureStudy} and {@link validateConfiguredStudyEvidence}.
 * @param study - The saved study, or anything with its `version` and `configuration`.
 * @returns `study.version`, or for formats 21, 22 and 24 to 32 the format {@link studyFormatWithoutPress} gives its configuration.
 * @example
 * studyRulesVersionOf({ version: 21, configuration: viteApiServerPressConfiguration }) // => 20
 * studyRulesVersionOf({ version: 26, configuration: expoApiServerConfiguration }) // => 19
 * studyRulesVersionOf({ version: 28, configuration: expoApiServerConfiguration }) // => 19
 * studyRulesVersionOf({ version: 8, configuration }) // => 8
 */
export function studyRulesVersionOf(study: StudyFormatSubject): number {
  // Format 33 holds one kind of run and has rules of its own.
  if (study.version === LARAVEL_STUDY_VERSION) return LARAVEL_STUDY_VERSION
  return study.version === PRESS_STUDY_VERSION ||
    study.version === REVERSE_PROXY_STUDY_VERSION ||
    study.version === HOLD_STUDY_VERSION ||
    study.version === ENTRY_BROWSER_STUDY_VERSION ||
    study.version === PAGE_REQUESTS_STUDY_VERSION ||
    study.version === PAGE_NOT_DRAWN_STUDY_VERSION ||
    mayHoldFormat28Fields(study.version)
    ? studyFormatWithoutPress(study.configuration)
    : study.version
}

/**
 * Says whether an observation is one only format 12 can keep: a pause inside a module's evaluation (`scope: "module"`) or in Codebook's own preparation request (`attribution: "preparation"`).
 * Called by {@link studyFormatOfEvidence} when a study is written and by {@link assertObservationFormatFields} when one is read.
 * @param observation - The observation, or anything with its `scope` and `attribution`.
 * @returns `true` when the observation carries either field value.
 * @example isModuleEvaluationObservation({ scope: 'module' }) // => true
 */
export function isModuleEvaluationObservation(observation: {
  scope?: string
  attribution?: string
}): boolean {
  return (
    observation.scope === 'module' || observation.attribution === 'preparation'
  )
}

/**
 * Says whether an observation is one only format 13 can keep: a pause in an App Router route handler (`execution: "route-handler"`).
 * Called by {@link studyFormatOfEvidence} when a study is written and by {@link assertObservationFormatFields} when one is read.
 * @param observation - The observation, or anything with its `execution`.
 * @returns `true` when the observation's execution is `route-handler`.
 * @example isRouteHandlerObservation({ execution: 'route-handler' }) // => true
 */
export function isRouteHandlerObservation(observation: {
  execution?: string
}): boolean {
  return observation.execution === 'route-handler'
}

/**
 * Says whether an observation is one only format 14 can keep: a pause in a Pages API route's handler (`execution: "api-route"`).
 * Called by {@link studyFormatOfEvidence} when a study is written and by {@link assertObservationFormatFields} when one is read.
 * @param observation - The observation, or anything with its `execution`.
 * @returns `true` when the observation's execution is `api-route`.
 * @example isApiRouteObservation({ execution: 'api-route' }) // => true
 */
export function isApiRouteObservation(observation: {
  execution?: string
}): boolean {
  return observation.execution === 'api-route'
}

/**
 * Gives the format a save takes without its `pageRequests` facts: the configuration's format ({@link studyFormatOfConfiguration}), except that a Next study (format 8 or 9) holding an API-route observation takes {@link API_ROUTE_STUDY_VERSION}, one holding a route-handler observation takes {@link ROUTE_HANDLER_STUDY_VERSION} and one holding a module-evaluation or preparation observation takes {@link MODULE_EVALUATION_STUDY_VERSION}.
 * Why it exists: it is the format a study takes without the fact, and so the base format whose rules a format 26 or 27 study keeps. Called by {@link studyFormatOfEvidence} and {@link baseStudyFormatOf}.
 * @param configuration - The sealed configuration of the run.
 * @param observations - The observations saved so far.
 * @returns A format from 6 to 25.
 * @example
 * baseFormatOfEvidence(rootServerStopConfiguration, [{ scope: 'module' }]) // => 12
 * baseFormatOfEvidence(rootServerStopConfiguration, [{ scope: 'module' }, { execution: 'route-handler' }]) // => 13
 * baseFormatOfEvidence(rootServerStopConfiguration, [{ execution: 'route-handler' }, { execution: 'api-route' }]) // => 14
 */
function baseFormatOfEvidence(
  configuration: ConfiguredStudy['configuration'],
  observations: readonly FormatEvidence[],
): ConfiguredStudy['version'] {
  const format = studyFormatOfConfiguration(configuration)
  const isNextServerFormat =
    format === SERVER_RENDER_STUDY_VERSION ||
    format === PACKAGE_ROOT_STUDY_VERSION
  if (!isNextServerFormat) return format
  // Format 14 wins: it keeps every field formats 12 and 13 keep.
  if (observations.some(isApiRouteObservation)) return API_ROUTE_STUDY_VERSION
  // Format 13 wins over 12: it keeps every field format 12 keeps.
  if (observations.some(isRouteHandlerObservation))
    return ROUTE_HANDLER_STUDY_VERSION
  return observations.some(isModuleEvaluationObservation)
    ? MODULE_EVALUATION_STUDY_VERSION
    : format
}

/**
 * Gives the format a save takes without its redaction fields and its `devServer` declaration: {@link PAGE_NOT_DRAWN_STUDY_VERSION} for a version 3 study with `pageDrawn: false`, else {@link PAGE_REQUESTS_STUDY_VERSION} for a version 3 study with `pageRequests`, else {@link SERVER_RENDER_STUDY_VERSION} for a `laravel-dev` run, whose rules those are, else {@link baseFormatOfEvidence}.
 * Why it exists: formats 28 to 35 layer over this format and keep its fields and rules. Called by {@link studyFormatOfEvidence} and {@link effectiveEvidenceFormatOf}.
 * @param configuration - The sealed configuration of the run.
 * @param observations - The observations saved so far.
 * @returns A format from 6 to 27.
 * @example
 * evidenceFormatBelowRedaction(browserOnlyConfiguration, [{ pageRequests: fact }]) // => 26
 * evidenceFormatBelowRedaction(rootServerStopConfiguration, [{ pageRequests: fact, pageDrawn: false }]) // => 27
 */
function evidenceFormatBelowRedaction(
  configuration: ConfiguredStudy['configuration'],
  observations: readonly FormatEvidence[],
): ConfiguredStudy['version'] {
  if (configuration.version !== OPERATIONS_CONFIG_VERSION)
    return baseFormatOfEvidence(configuration, observations)
  // A server stop that paused before the page drew anything makes the study format 27, which keeps the format the study takes without it, format 26 included.
  if (observations.some((observation) => observation.pageDrawn === false))
    return PAGE_NOT_DRAWN_STUDY_VERSION
  // Only a version 3 run observes the page's requests; its first fact makes the study format 26, which keeps the rules of the format below.
  if (
    observations.some((observation) => observation.pageRequests !== undefined)
  )
    return PAGE_REQUESTS_STUDY_VERSION
  // Its own number would stand above the formats that a later checkpoint may move it to here.
  if (declaresLaravelPage(configuration)) return SERVER_RENDER_STUDY_VERSION
  return baseFormatOfEvidence(configuration, observations)
}

/**
 * Gives the format a save takes once its observations and optional format 28 redaction fields are known: {@link LARAVEL_STUDY_VERSION} for a page of a Laravel application ({@link declaresLaravelPage}); else {@link TYPED_TEXT_STUDY_VERSION} for a configuration that types a text key by key ({@link declaresTypedText}), whatever the study holds; else {@link UNMET_DECLARATION_STUDY_VERSION} for a study that holds something the run did not get ({@link holdsUnmetDeclarations}); else {@link VITE_SERVER_STUDY_VERSION} for a configuration with a stop in the Vite dev server's own process ({@link declaresViteServerStop}), else {@link DEV_SERVER_STUDY_VERSION} for one that declares `devServer`, whatever the study holds, so the format never changes within its run; else {@link REDACTED_CITATION_STUDY_VERSION} when `hasFormat28` is true, else {@link evidenceFormatBelowRedaction}.
 * Called by {@link captureStudy} at every checkpoint.
 * @param configuration - The sealed configuration of the run.
 * @param observations - The observations saved so far.
 * @param hasFormat28 - Whether the study holds any Cycle 0172 format 28 redaction field.
 * @param isUnmet - Whether the study holds any format 31 fact.
 * @returns The study format to write.
 * @example
 * studyFormatOfEvidence(rootServerStopConfiguration, [{ scope: 'module' }]) // => 12
 * studyFormatOfEvidence(rootServerStopConfiguration, [{ execution: 'route-handler' }, { execution: 'api-route' }]) // => 14
 * studyFormatOfEvidence(browserOnlyConfiguration, [{ pageRequests: fact }]) // => 26
 * studyFormatOfEvidence(rootServerStopConfiguration, [{ pageRequests: fact, pageDrawn: false }]) // => 27
 * studyFormatOfEvidence(rootServerStopConfiguration, [{ pageRequests: fact }], true) // => 28
 * studyFormatOfEvidence({ ...viteConfiguration, devServer: { env: { HTTPS: '0' } } }, [{ pageRequests: fact }], true) // => 29
 */
export function studyFormatOfEvidence(
  configuration: ConfiguredStudy['configuration'],
  observations: readonly FormatEvidence[],
  hasFormat28 = false,
  isUnmet = false,
): ConfiguredStudy['version'] {
  // The first three are decided by the configuration alone, so the format is there from the first checkpoint on and never changes within the run.
  if (declaresLaravelPage(configuration)) return LARAVEL_STUDY_VERSION
  // Several pages win over a typed text, whose fields formats 34 and 35 hold too. A run that follows pages can meet a redirect, which format 34 has no place for.
  if (namesPages(configuration)) return GUARDED_VISIT_STUDY_VERSION
  if (declaresSeveralPages(configuration)) return SEVERAL_PAGES_STUDY_VERSION
  if (declaresTypedText(configuration)) return TYPED_TEXT_STUDY_VERSION
  // It wins over the configuration's other formats: it holds what the run did not get, which no earlier reader accepts.
  if (isUnmet) return UNMET_DECLARATION_STUDY_VERSION
  if (declaresViteServerStop(configuration)) return VITE_SERVER_STUDY_VERSION
  if (declaresDevServer(configuration)) return DEV_SERVER_STUDY_VERSION
  return hasFormat28
    ? REDACTED_CITATION_STUDY_VERSION
    : evidenceFormatBelowRedaction(configuration, observations)
}

/**
 * Strips only format 28 ({@link REDACTED_CITATION_STUDY_VERSION}), 29 ({@link DEV_SERVER_STUDY_VERSION}) 30 ({@link VITE_SERVER_STUDY_VERSION}), 31 ({@link UNMET_DECLARATION_STUDY_VERSION}), 32 ({@link TYPED_TEXT_STUDY_VERSION}) or 33 ({@link LARAVEL_STUDY_VERSION}) down to the underlying format its observations and configuration select (formats 6 to 27, preserving formats 26 and 27).
 * Why it exists: formats 28 to 35 layer over any such study, so `pageRequests`, `pageDrawn` and `pageRequestsNoteOf` rules ask here instead of comparing `study.version` with 26 or 27, while `isReadableStudyFormatOfConfiguration` asks {@link baseStudyFormatOf}. Called by {@link assertObservationFormatFields}, {@link decodeConfiguredStudy}, {@link pageRequestsNoteOf} and {@link isCheckpointFormatKept}.
 * @param study - The saved study, or anything with its `version`, `configuration` and `observations`.
 * @returns `study.version`, or for formats 28 to 35 the underlying format from 6 to 27.
 * @example
 * effectiveEvidenceFormatOf({ version: 28, configuration: rootServerStopConfiguration, observations: [{ pageDrawn: false }] }) // => 27
 * effectiveEvidenceFormatOf({ version: 28, configuration: v2Configuration, observations: [] }) // => 6
 */
export function effectiveEvidenceFormatOf(study: StudyEvidenceSubject): number {
  return mayHoldFormat28Fields(study.version)
    ? evidenceFormatBelowRedaction(study.configuration, study.observations)
    : study.version
}

/**
 * Gives a saved study's base format: its own format, except that a format 26 to 33 study's is the format the same study takes without its typed text, the rank of what the run did not get, its Vite server stop, its `devServer` declaration, format 28, `pageDrawn` and `pageRequests` ({@link baseFormatOfEvidence}); a `laravel-dev` study is its own base.
 * Why it exists: formats 26 to 33 keep every field and rule of their base format, which configuration and observations decide (format 6 for versions 1 and 2; formats 7 to 25 for version 3), so the readers of those rules ask here instead of reading `study.version`. Called by {@link validateConfiguredStudyEvidence}, {@link assertObservationFormatFields} and {@link isCheckpointFormatKept}.
 * @param study - The saved study, or anything with its `version`, `configuration` and `observations`.
 * @returns `study.version`, or for formats 26 to 32 a format from 6 to 25, and 33 for format 33.
 * @example
 * baseStudyFormatOf({ version: 26, configuration: rootServerStopConfiguration, observations: [{ execution: 'route-handler', pageRequests: fact }] }) // => 13
 * baseStudyFormatOf({ version: 28, configuration: v2Configuration, observations: [] }) // => 6
 * baseStudyFormatOf({ version: 8, configuration: rootServerStopConfiguration, observations: [] }) // => 8
 */
export function baseStudyFormatOf(study: StudyEvidenceSubject): number {
  return study.version === PAGE_REQUESTS_STUDY_VERSION ||
    study.version === PAGE_NOT_DRAWN_STUDY_VERSION ||
    mayHoldFormat28Fields(study.version)
    ? baseFormatOfEvidence(study.configuration, study.observations)
    : study.version
}

/**
 * Says whether a later checkpoint may carry a different format than the one before it, because an observation or format 28 redaction field moved it ({@link studyFormatOfEvidence}): the move of a Next study from format 8 or 9 to 12/13/14, from any version 3 format 7 to 25 to 26, from 7 to 26 to 27, from any format 6 to 27 to 28, and from any format 6 to 29 to 31.
 * Called by {@link isCheckpointFormatKept} for a study's outer format, effective evidence format and base format; every other format change of a saved study is refused.
 * @param prior - The format of the kept checkpoint.
 * @param next - The format of the checkpoint being saved.
 * @returns `true` for allowed forward evidence moves.
 * @example
 * isEvidenceFormatMove(9, 12) // => true
 * isEvidenceFormatMove(13, 14) // => true
 * isEvidenceFormatMove(21, 26) // => true
 * isEvidenceFormatMove(6, 28) // => true
 * isEvidenceFormatMove(27, 28) // => true
 * isEvidenceFormatMove(28, 27) // => false
 */
export function isEvidenceFormatMove(prior: number, next: number): boolean {
  // Every format moves to 31 at the checkpoint that holds the first thing the run did not get.
  if (next === UNMET_DECLARATION_STUDY_VERSION)
    return (
      prior >= RECORDED_LOCATION_STUDY_VERSION &&
      prior < UNMET_DECLARATION_STUDY_VERSION
    )
  // Format 28 holds both version 1/2 (format 6) and version 3 (formats 7 to 27) studies once any format 28 redaction field appears.
  if (next === REDACTED_CITATION_STUDY_VERSION)
    return (
      prior >= RECORDED_LOCATION_STUDY_VERSION &&
      prior < REDACTED_CITATION_STUDY_VERSION
    )
  // Every version 3 format below 27 moves to 27 at the checkpoint that holds the run's first server stop whose page had not drawn yet.
  if (next === PAGE_NOT_DRAWN_STUDY_VERSION)
    return (
      prior >= OPERATIONS_STUDY_VERSION && prior < PAGE_NOT_DRAWN_STUDY_VERSION
    )
  // Every version 3 format below 26 moves to 26 at the checkpoint that holds the run's first pageRequests fact.
  if (next === PAGE_REQUESTS_STUDY_VERSION)
    return (
      prior >= OPERATIONS_STUDY_VERSION && prior < PAGE_REQUESTS_STUDY_VERSION
    )
  return isNextEvidenceFormatMove(prior, next)
}

/**
 * Says whether a Next study may move between two of its evidence formats from one checkpoint of a run to the next: to module evaluation (12), route handler (13) or API route (14).
 * Why it exists: such a study takes its format from the first observation that holds the matching field, so a later checkpoint may name a later format; called by {@link isEvidenceFormatMove} for every move that does not end at {@link PAGE_REQUESTS_STUDY_VERSION}.
 * @param prior - The format of the earlier checkpoint.
 * @param next - The format of the later checkpoint.
 * @returns
 * - `true` for a move to 14 from 8, 9, 12 or 13, to 13 from 8, 9 or 12, and to 12 from 8 or 9
 * - `false` for every other pair
 * @example
 * isNextEvidenceFormatMove(8, 13) // => true
 * isNextEvidenceFormatMove(13, 8) // => false
 */
function isNextEvidenceFormatMove(prior: number, next: number): boolean {
  const isFromNextFormat =
    prior === SERVER_RENDER_STUDY_VERSION ||
    prior === PACKAGE_ROOT_STUDY_VERSION
  if (next === API_ROUTE_STUDY_VERSION)
    return (
      isFromNextFormat ||
      prior === MODULE_EVALUATION_STUDY_VERSION ||
      prior === ROUTE_HANDLER_STUDY_VERSION
    )
  if (next === ROUTE_HANDLER_STUDY_VERSION)
    return isFromNextFormat || prior === MODULE_EVALUATION_STUDY_VERSION
  return next === MODULE_EVALUATION_STUDY_VERSION && isFromNextFormat
}

/**
 * Says whether a later checkpoint of a run keeps the format rule of the kept one: its outer format, its effective evidence format ({@link effectiveEvidenceFormatOf}) and its base format ({@link baseStudyFormatOf}) each stay the same or make a move {@link isEvidenceFormatMove} allows.
 * Why it exists: a format 28 study keeps its outer number while its effective evidence format (26 to 27) or base format (8 to 13) may still move forward, and moving from 27 to 28 must never drop `pageDrawn: false` or `pageRequests`. Called by {@link assertStudyCheckpoint}.
 * @param prior - The kept checkpoint.
 * @param next - The checkpoint being saved.
 * @returns `true` when outer, effective and base formats are each kept or moved by an allowed move.
 * @example
 * isCheckpointFormatKept({ version: 8, configuration, observations: [] }, { version: 26, configuration, observations: [{ pageRequests: fact }] }) // => true
 * isCheckpointFormatKept({ version: 26, configuration, observations: [routeHandlerPause] }, { version: 26, configuration, observations: [browserPause] }) // => false (base 13 to 8)
 */
export function isCheckpointFormatKept(
  prior: StudyEvidenceSubject,
  next: StudyEvidenceSubject,
): boolean {
  const isKeptOrMoved = (from: number, to: number): boolean =>
    from === to || isEvidenceFormatMove(from, to)
  return (
    isKeptOrMoved(prior.version, next.version) &&
    isKeptOrMoved(
      effectiveEvidenceFormatOf(prior),
      effectiveEvidenceFormatOf(next),
    ) &&
    isKeptOrMoved(baseStudyFormatOf(prior), baseStudyFormatOf(next))
  )
}

/** The formats whose studies follow the format 7 or 8 rules that their configuration selects ({@link derivedEvidenceFormat}); read by {@link evidenceFormatOfStudy}. */
const DERIVED_RULES_STUDY_VERSIONS: ReadonlySet<number> = new Set([
  PACKAGE_ROOT_STUDY_VERSION,
  VITE_PACKAGE_ROOT_STUDY_VERSION,
  REACT_SCRIPTS_STUDY_VERSION,
  MODULE_EVALUATION_STUDY_VERSION,
  ROUTE_HANDLER_STUDY_VERSION,
  API_ROUTE_STUDY_VERSION,
  EXPO_WEB_STUDY_VERSION,
  VITE_LIBRARY_STUDY_VERSION,
  REACT_SCRIPTS_LIBRARY_STUDY_VERSION,
  NEXT_LIBRARY_STUDY_VERSION,
  STATIC_PAGE_STUDY_VERSION,
])

/**
 * Gives the format whose evidence rules a saved study follows: its own for formats 3 to 8 (so an old format 7 study with a server stop keeps its format 7 rules), and for formats 9 and 10 the rules derived from its configuration (format 7 for browser-only stops, format 8 for any server stop).
 * The one place that turns a study version into rules; every reader of `observations`, `operations` or `firstExecutionObserved` asks here instead of comparing a study version with {@link SERVER_RENDER_STUDY_VERSION} or {@link OPERATIONS_STUDY_VERSION}, which a standing test enforces.
 * @param study - The saved study, or anything with its `version` and `configuration`.
 * @returns The format number whose rules apply.
 * @example
 * evidenceFormatOfStudy({ version: 7, configuration: serverStopConfiguration }) // => 7
 * evidenceFormatOfStudy({ version: 9, configuration: serverStopConfiguration }) // => 8
 * evidenceFormatOfStudy({ version: 10, configuration: viteBrowserStopConfiguration }) // => 7
 */
export function evidenceFormatOfStudy(study: StudyFormatSubject): number {
  // A format 21 study follows the rules of the format its configuration takes without the press.
  const version = studyRulesVersionOf(study)
  if (study.configuration.version !== OPERATIONS_CONFIG_VERSION) return version
  // Formats 19 and 20 (`apiServer`) always follow the format 8 rules: their server stops carry execution, declaredIndex and executionIndex so a mixed browser and API replay keeps the order the run paused in.
  // So does format 33: PHP and the page pause in turn, also in a run whose stops all lie in the page.
  if (isApiServerStudyFormat(version) || version === LARAVEL_STUDY_VERSION)
    return SERVER_RENDER_STUDY_VERSION
  return DERIVED_RULES_STUDY_VERSIONS.has(version)
    ? derivedEvidenceFormat(study.configuration)
    : version
}

/**
 * Says whether a study follows the format 8 rules: observations carry `execution`, `declaredIndex` and `executionIndex`, and an entry-render stop and `firstExecutionObserved` are allowed.
 * Called by {@link captureStudy}, {@link observationOfFormat}, {@link assertObservationFormatFields}, {@link validateConfiguredStudyEvidence} and {@link validateOperationRecords}.
 * @param study - The saved study, or anything with its `version` and `configuration`.
 * @returns `true` for format 8, and for formats 9 and 10 when its configuration has a server stop, a stop at `afterOperation: 0` or no operations.
 * @example usesServerRenderEvidence({ version: 9, configuration: browserOnlyConfiguration }) // => false
 */
export function usesServerRenderEvidence(study: StudyFormatSubject): boolean {
  return evidenceFormatOfStudy(study) === SERVER_RENDER_STUDY_VERSION
}

/**
 * Says whether a saved format number is written only from a version 3 configuration (formats 7 to 27), which no study of version 1 or 2 may carry.
 * Called by {@link validateConfiguredStudyEvidence} for the version 1 and 2 configurations.
 * @param version - The study's saved format.
 * @returns `true` for the formats written only from a version 3 configuration.
 * @example isOperationsStudyFormat(26) // => true
 */
export function isOperationsStudyFormat(version: number): boolean {
  return (
    version >= OPERATIONS_STUDY_VERSION &&
    version <= PAGE_NOT_DRAWN_STUDY_VERSION
  )
}

/**
 * Gives the one format a version 3 configuration is readable in when a feature of its own decides it: 33 for the laravel-dev adapter, 25 for a browser stop at the entry load, 24 for a stop `hold`, 23 for the static-page adapter, in that order of precedence. A format 26 or 27 study of such a configuration has this format as its base format, which is what is judged.
 * Why one feature decides alone, whatever else the run declares: an older Codebook refuses the adapter, the stop or the key, and the format keeps every fact of the underlying run.
 * Called by {@link studyFormatOfConfiguration} for a new save and by {@link isReadableStudyFormatOfConfiguration} for a saved one.
 * @param configuration - A version 3 configuration.
 * @returns The only readable format; `undefined` when none of those features is declared.
 * @example onlyReadableFormatOf({ adapter: 'static-page' }) // => 23
 */
function onlyReadableFormatOf(
  configuration: OperationsConfiguration,
): ConfiguredStudy['version'] | undefined {
  if (declaresLaravelPage(configuration)) return LARAVEL_STUDY_VERSION
  if (declaresEntryBrowserStop(configuration))
    return ENTRY_BROWSER_STUDY_VERSION
  if (declaresStopHold(configuration)) return HOLD_STUDY_VERSION
  return configuration.adapter === 'static-page'
    ? STATIC_PAGE_STUDY_VERSION
    : undefined
}

/**
 * Says whether a saved format number is one of the compatibility formats (21 press, 22 reverse proxy, 23 static page, 24 hold, 25 entry-load browser stop), which hold a configuration only when its own feature is declared. Formats 26 and 27 are none of them: each holds every version 3 configuration, over its base format.
 * Called by {@link isReadableStudyFormatOfConfiguration}.
 * @param version - The study's saved format.
 * @returns `true` for 21 to 25.
 * @example isCompatibilityOnlyFormat(24) // => true
 */
function isCompatibilityOnlyFormat(version: number): boolean {
  return (
    version >= PRESS_STUDY_VERSION && version <= ENTRY_BROWSER_STUDY_VERSION
  )
}

/**
 * Says whether a version 3 configuration declares a key that only a format of its own keeps: `library` under `vite-dev` or `next-dev-webpack` (formats 16 and 18) or `apiServer` under `vite-dev` (format 20).
 * Why it exists: {@link isReadableStudyFormatOfConfiguration} must refuse such a configuration in every older format; one helper keeps that function within the Fallow limits. An explicit `undefined` declares nothing.
 * @param configuration - A version 3 configuration.
 * @returns `true` when the configuration declares one of those keys.
 * @example declaresFormatKeyOfItsOwn({ adapter: 'vite-dev', apiServer }) // => true
 */
function declaresFormatKeyOfItsOwn(
  configuration: OperationsConfiguration,
): boolean {
  const isViteOrNext =
    configuration.adapter === 'vite-dev' ||
    configuration.adapter === 'next-dev-webpack'
  return (
    (isViteOrNext && configuration.library !== undefined) ||
    (configuration.adapter === 'vite-dev' &&
      configuration.apiServer !== undefined)
  )
}

/**
 * Says whether a saved version 3 study's format is one a reader accepts for its configuration.
 * Why it exists: 0.2.72.0 saved every version 3 study, server stops included, as format 7, so a reader accepts format 7 for any configuration format 7 can express (`operations` present, no stop with `afterOperation: 0`); {@link studyFormatOfConfiguration} fixes only the format a new save takes. A configuration with a package folder other than `"."` is readable in format 9 (Next) or 10 (Vite) only, and each of those formats only for its own adapter's configuration. Format 26 holds every version 3 configuration and is judged by its base format, which its observations decide, so the caller passes {@link baseStudyFormatOf}'s answer.
 * Called by {@link validateConfiguredStudyEvidence}.
 * @param version - The study's saved format, or a format 26 or 27 study's base format.
 * @param configuration - The study's version 3 configuration.
 * @returns `true` when the format is the one a new save takes, or format 7 for a configuration format 7 can express.
 * @example isReadableStudyFormatOfConfiguration(7, configurationWithServerActionStop) // => true
 */
export function isReadableStudyFormatOfConfiguration(
  version: number,
  configuration: ConfiguredStudy['configuration'],
): boolean {
  if (configuration.version !== OPERATIONS_CONFIG_VERSION)
    return version === studyFormatWithoutPress(configuration)
  // A configuration with a browser stop at the entry load (25), a stop `hold` (24) or the static-page adapter (23) is readable as that format only, and that format holds no other configuration.
  const onlyFormat = onlyReadableFormatOf(configuration)
  if (onlyFormat !== undefined) return version === onlyFormat
  // A configuration that declares `reverseProxy` is readable as format 22 only and one that declares a press as format 21 only; each format holds only such a configuration.
  const keyOnlyFormat = keyOnlyFormatOf(configuration)
  if (keyOnlyFormat !== undefined) return version === keyOnlyFormat
  if (isCompatibilityOnlyFormat(version)) return false
  if (version === studyFormatWithoutPress(configuration)) return true
  // A react-scripts-dev configuration is readable as format 11 (or 17 with `library`, the equality above) only, also without a packageRoot, so the format 7 fallback below never accepts it (DX-10).
  if (configuration.adapter === 'react-scripts-dev') return false
  // An expo-web-dev configuration is readable as format 15, or as 19 when it declares `apiServer` (the equality above), only.
  if (configuration.adapter === 'expo-web-dev') return false
  // A configuration that declares `library` is readable as format 16, 17 or 18 only, and a `vite-dev` one that declares `apiServer` as format 20 only (the equality above), never through the older fallbacks (formats 12 to 14 included).
  if (declaresFormatKeyOfItsOwn(configuration)) return false
  // Formats 12 to 14 hold a Next study with a server stop, at the repository root or in a package folder; they are what {@link studyFormatOfEvidence} gives once an observation needs them.
  if (
    version === MODULE_EVALUATION_STUDY_VERSION ||
    version === ROUTE_HANDLER_STUDY_VERSION ||
    version === API_ROUTE_STUDY_VERSION
  )
    return (
      configuration.adapter !== 'vite-dev' &&
      derivedEvidenceFormat(configuration) === SERVER_RENDER_STUDY_VERSION
    )
  // Formats 9 and 10 and a package folder belong together; format 7 below must not accept a configuration that declares one.
  if (packageRootOf(configuration) !== undefined) return false
  // Format 7 cannot hold an entry-render stop or a run without operations; its observation fields stay checked by {@link assertObservationFormatFields}.
  return (
    version === OPERATIONS_STUDY_VERSION &&
    configuration.operations !== undefined &&
    configuredStops(configuration).every((stop) => afterOperationOf(stop) !== 0)
  )
}
