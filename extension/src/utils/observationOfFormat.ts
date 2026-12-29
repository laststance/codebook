import type {
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  OPERATIONS_CONFIG_VERSION,
  PAGE_NOT_DRAWN_STUDY_VERSION,
  PAGE_REQUESTS_STUDY_VERSION,
} from '../constants'

import { declaresLaravelPage } from './declaresLaravelPage'
import { namesPages } from './declaresSeveralPages'
import { declaresViteServerStop } from './declaresViteServerStop'
import { mayHoldFormat28Fields } from './format28Fields'
import { mayHoldUnmetDeclarations } from './mayHoldUnmetDeclarations'
import {
  isApiServerStudyFormat,
  studyRulesVersionOf,
  usesServerRenderEvidence,
} from './studyFormatOfConfiguration'

/**
 * Shapes an observation by the evidence rules of its study: format 8 rules keep the observation (without `apiRequest` outside formats 19, 20, 30 and 33), format 7 rules drop the nine format 8 fields.
 * Called by {@link observationOfFormat}.
 * @param observation - The observation built from a pause snapshot.
 * @param study - The study being written.
 * @returns The observation itself, or a copy without the fields its rules do not keep.
 * @example observationOfRules({ ...observation, declaredIndex: 0 }, { version: 7, configuration }).declaredIndex // => undefined
 */
function observationOfRules(
  observation: ConfiguredObservation,
  study: Pick<ConfiguredStudy, 'version' | 'configuration'>,
): ConfiguredObservation {
  if (usesServerRenderEvidence(study)) {
    // `apiRequest` (with the `route`, `proxyPath` and `watched` of format 20) exists in formats 19, 20, 30 and 33 only; another format 8 rules study never keeps it.
    if (
      declaresViteServerStop(study.configuration) ||
      declaresLaravelPage(study.configuration) ||
      isApiServerStudyFormat(studyRulesVersionOf(study)) ||
      observation.apiRequest === undefined
    )
      return observation
    const { apiRequest: _apiRequest, ...withoutApiRequest } = observation
    return withoutApiRequest
  }
  const {
    scope: _scope,
    apiRequest: _apiRequest,
    routeHandler: _routeHandler,
    apiRoute: _apiRoute,
    execution: _execution,
    attribution: _attribution,
    operationIndex: _operationIndex,
    declaredIndex: _declaredIndex,
    executionIndex: _executionIndex,
    ...earlier
  } = observation
  return earlier
}

/**
 * Shapes a pause snapshot's observation for the study format being written: format 8 keeps `execution`, `attribution`, `operationIndex`, `declaredIndex` and `executionIndex`, every earlier format drops them so a browser-only study stays the 0.2.72.0 shape; format 26 keeps the fields of its base format plus `pageRequests`, which every other format but 27 drops; format 27 keeps those plus `pageDrawn`, which every other format drops; formats 31 to 35 keep `declaredIndex` under every rule; only the study of a run that names pages keeps `page`.
 * Called by {@link captureStudy} for every observation, because the runtime puts those fields on every pause of every run.
 * @param observation - The observation built from a pause snapshot.
 * @param study - The study being written: its `version` from {@link studyFormatOfEvidence} and its sealed `configuration`.
 * @returns The observation itself for format 8 rules (format 8, or format 9 or 10 with a server stop), else a copy without the format 8 fields; without `pageRequests` outside format 26.
 * @example
 * observationOfFormat({ ...observation, declaredIndex: 0 }, { version: 7, configuration }).declaredIndex // => undefined
 * observationOfFormat({ ...observation, pageRequests: fact }, { version: 26, configuration }).pageRequests // => fact
 */
export function observationOfFormat(
  observation: ConfiguredObservation,
  study: Pick<ConfiguredStudy, 'version' | 'configuration'>,
): ConfiguredObservation {
  return observationOfVersion(
    withoutUndeclaredPage(observation, study.configuration),
    study,
  )
}

/** Takes the page off a pause of a run that names none, whose study has no place for it. Called by {@link observationOfFormat}. @example withoutUndeclaredPage({ ...observation, page }, oneClickConfiguration).page // => undefined */
function withoutUndeclaredPage(
  observation: ConfiguredObservation,
  configuration: ConfiguredStudy['configuration'],
): ConfiguredObservation {
  if (observation.page === undefined || namesPages(configuration))
    return observation
  const { page: _page, ...withoutPage } = observation
  return withoutPage
}

/** Keeps of an observation what the format's own rules keep, without looking at its page. Called by {@link observationOfFormat}, which says what each format keeps. @example observationOfVersion({ ...observation, declaredIndex: 0 }, { version: 7, configuration }).declaredIndex // => undefined */
function observationOfVersion(
  observation: ConfiguredObservation,
  study: Pick<ConfiguredStudy, 'version' | 'configuration'>,
): ConfiguredObservation {
  // Formats 31 to 35 name the stop of every observation, whatever rules its base format has: a stop that was not reached leaves a gap in the declared order.
  const shaped = mayHoldUnmetDeclarations(study.version)
    ? {
        ...observationOfRules(observation, study),
        declaredIndex: observation.declaredIndex,
      }
    : observationOfRules(observation, study)
  const isV3Format28 =
    mayHoldFormat28Fields(study.version) &&
    study.configuration.version === OPERATIONS_CONFIG_VERSION
  // `pageDrawn` exists in format 27, and in formats 28 to 35 on a version 3 configuration.
  const { pageDrawn: _pageDrawn, ...withoutPageDrawn } = shaped
  const kept =
    study.version === PAGE_NOT_DRAWN_STUDY_VERSION || isV3Format28
      ? shaped
      : withoutPageDrawn
  // `pageRequests` exists in formats 26 and 27, and in formats 28 to 35 on a version 3 configuration.
  if (
    study.version === PAGE_REQUESTS_STUDY_VERSION ||
    study.version === PAGE_NOT_DRAWN_STUDY_VERSION ||
    isV3Format28 ||
    kept.pageRequests === undefined
  )
    return kept
  const { pageRequests: _pageRequests, ...withoutPageRequests } = kept
  return withoutPageRequests
}
