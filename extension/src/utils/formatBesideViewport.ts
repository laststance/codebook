import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  GUARDED_VISIT_STUDY_VERSION,
  LARAVEL_STUDY_VERSION,
  SEVERAL_PAGES_STUDY_VERSION,
  TYPED_TEXT_STUDY_VERSION,
  UNMET_DECLARATION_STUDY_VERSION,
  VIEWPORT_STUDY_VERSION,
} from '../constants'

import { declaresLaravelPage } from './declaresLaravelPage'
import { declaresSeveralPages, namesPages } from './declaresSeveralPages'
import { declaresTypedText } from './declaresTypedText'

/**
 * Gives the format that a configuration decides by itself, whatever its run observes: it stands from the first checkpoint on and never changes within the run.
 * Called by {@link studyFormatOfEvidence} for a new save and by {@link formatBesideViewport} for a saved one.
 * @param configuration - The sealed configuration of the run.
 * @returns 33 for a page of a Laravel application, 35 or 34 for several pages, 32 for a text typed key by key; `undefined` when the observations decide.
 * @example formatOfDeclaration({ version: 3, adapter: 'laravel-dev', … }) // => 33
 */
export function formatOfDeclaration(
  configuration: ConfiguredStudy['configuration'],
): ConfiguredStudy['version'] | undefined {
  if (declaresLaravelPage(configuration)) return LARAVEL_STUDY_VERSION
  // Several pages win over a typed text, whose fields formats 34 and 35 hold too. A run that follows pages can meet a redirect, which format 34 has no place for.
  if (namesPages(configuration)) return GUARDED_VISIT_STUDY_VERSION
  if (declaresSeveralPages(configuration)) return SEVERAL_PAGES_STUDY_VERSION
  return declaresTypedText(configuration) ? TYPED_TEXT_STUDY_VERSION : undefined
}

/**
 * Gives the format whose rules a study keeps beside its declared page size: format 36 ({@link VIEWPORT_STUDY_VERSION}) adds the `viewport` of the configuration and nothing else.
 *
 * Why it exists: a run of every kind may declare the size, so each rule that pairs one kind of run with its format asks here instead of reading `study.version`.
 * Called by {@link studyRulesVersionOf}, {@link validateConfiguredStudyEvidence}, {@link assertTypedCharacters} and {@link assertGuardedVisitFields}.
 * @param study - The saved study, or anything with its `version` and `configuration`.
 * @returns `study.version`; for format 36 what the configuration decides by itself, else 31, which holds every other run with or without what it did not get.
 * @example formatBesideViewport({ version: 36, configuration: laravelConfiguration }) // => 33
 */
export function formatBesideViewport({
  version,
  configuration,
}: Pick<ConfiguredStudy, 'version' | 'configuration'>): number {
  return version === VIEWPORT_STUDY_VERSION
    ? (formatOfDeclaration(configuration) ?? UNMET_DECLARATION_STUDY_VERSION)
    : version
}
