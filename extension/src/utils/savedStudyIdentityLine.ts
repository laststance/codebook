import type { StudyCatalogEntry } from '../studySchemas'

import { savedStudyLabel } from './savedStudyLabel'

/**
 * Names one saved study for the removal confirmation with the same parts its Saved studies option shows, so the learner can match the dialog to the list; called by {@link StudyWorkspace} before it asks for confirmation.
 * The date is formatted by the extension host and can differ in format from the option's; the last eight characters of the id are the anchor.
 * @param entry - The catalog entry the learner chose.
 * @returns `[the Learning Library's label · ]kind · saved date · outcome · last eight characters of the id`.
 * @example
 * savedStudyIdentityLine({ id: 'a…_b…9f3c2d1e', profile: 'repository-browser', format: 'v4', savedAt: '2026-10-02T01:00:00.000Z', outcome: 'not-demonstrated' })
 * // => 'Repository browser study · 10/2/2026, 10:00:00 AM · not-demonstrated · 9f3c2d1e'
 */
export function savedStudyIdentityLine(
  entry: Pick<
    StudyCatalogEntry,
    'id' | 'profile' | 'format' | 'savedAt' | 'outcome' | 'label'
  >,
): string {
  const kind =
    entry.profile === 'repository-browser'
      ? 'Repository browser study'
      : 'Unknown scenario'
  return savedStudyLabel(entry, kind)
}
