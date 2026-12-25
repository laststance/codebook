import type { StudyCatalogEntry } from '../studySchemas'

/**
 * Builds the name of one saved study, so the Saved studies option in the Study pane and the removal dialog in the host cannot drift apart; called by {@link savedStudyIdentityLine} and, serialized into the webview, by the pane's list.
 * It reads nothing outside its arguments, because the pane runs its source text.
 * @param entry - The catalog entry.
 * @param kind - The entry's kind as the caller names it (the pane also knows scenario titles); a test replay's row leaves it out.
 * @returns `[label · ]kind[ (legacy)] · saved date · outcome · last eight characters of the id`; for a test replay `[label · ]outcome · saved date · last eight characters of the id`, where the outcome starts with `Test replay · `. The label is the Learning Library's, once it is known, so a study starts with the same words in both lists.
 * @example
 * savedStudyLabel({ id: 'a…_b…9f3c2d1e', format: 'v4', savedAt: '2026-10-02T01:00:00.000Z', outcome: 'not-demonstrated' }, 'Repository browser study')
 * // => 'Repository browser study · 10/2/2026, 10:00:00 AM · not-demonstrated · 9f3c2d1e'
 */
export function savedStudyLabel(
  entry: Pick<
    StudyCatalogEntry,
    'id' | 'format' | 'savedAt' | 'outcome' | 'label'
  >,
  kind: string,
): string {
  const label = entry.label ? `${entry.label} · ` : ''
  // A test replay's outcome already starts with the String catalog's `Test replay · …`, so it leads the row and no kind goes before it (DS14).
  if (entry.format === 'node-test-history')
    return `${label}${entry.outcome} · ${new Date(entry.savedAt).toLocaleString()} · ${entry.id.slice(-8)}`
  return `${label}${kind}${entry.format === 'legacy-v1' ? ' (legacy)' : ''} · ${new Date(entry.savedAt).toLocaleString()} · ${entry.outcome} · ${entry.id.slice(-8)}`
}
