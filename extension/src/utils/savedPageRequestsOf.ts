import { pageRequestsFactSchema } from '../configuredStudySchemas'
import type {
  ConfiguredRuntimeSnapshot,
  RuntimeView,
  StudyRuntime,
} from '../runtime'

/** The journal event of a pause whose `pageRequests` fact a saved study leaves out. */
const PAGE_REQUESTS_WITHHELD_EVENT = 'page.requests-withheld'

/**
 * Says whether the run's journal already tells that a pause's `pageRequests` fact was left out of the saved study.
 * @example isWithheldJournaled(runtime.view().events, 'browser-session:1') // => false before the first capture that left it out
 */
function isWithheldJournaled(
  events: RuntimeView['events'],
  snapshotId: string,
): boolean {
  return events.some(
    (event) =>
      event.type === PAGE_REQUESTS_WITHHELD_EVENT &&
      typeof event.detail === 'object' &&
      event.detail !== null &&
      'snapshotId' in event.detail &&
      event.detail.snapshotId === snapshotId,
  )
}

/**
 * Gives a pause's `pageRequests` fact to its saved observation only when the saved schema accepts it; a fact it refuses is left out, and the run's journal tells it once, as `page.requests-withheld`.
 *
 * Why it exists: the fact is auxiliary, and a whole study must never fail to save because of it. A fact the saved schema refuses (a path a mask changed, a fact built by hand) is left out of that observation alone, so the replay says page requests were not recorded at that moment, and the other observations keep theirs. The pause's fact never changes, so every checkpoint of the run decides alike and an earlier observation stays as it was ({@link assertStudyCheckpoint}); the journal, as with a withheld image (`capture.withheld`), says which pause and which field. Called by {@link captureStudy} for each observation of a browser run.
 * @param snapshot - The pause's id and its live fact.
 * @param runtime - The run whose journal tells a left-out fact; absent for a record without a runtime, which journals nothing.
 * @returns `{ pageRequests }` when the fact parses with {@link pageRequestsFactSchema}; `{}` when the pause carried none or the schema refuses it.
 * @example
 * savedPageRequestsOf({ id: 'browser-session:1', pageRequests: fact }, record.runtime) // => { pageRequests: fact }
 * savedPageRequestsOf({ id: 'browser-session:1', pageRequests: factWithPathWithoutSlash }, record.runtime) // => {}, journaled once as page.requests-withheld { snapshotId: 'browser-session:1', field: 'requests.0.path' }
 */
export function savedPageRequestsOf(
  snapshot: Pick<ConfiguredRuntimeSnapshot, 'id' | 'pageRequests'>,
  runtime: Pick<StudyRuntime, 'evidence' | 'view'> | undefined,
): Pick<ConfiguredRuntimeSnapshot, 'pageRequests'> {
  if (snapshot.pageRequests === undefined) return {}
  const parsed = pageRequestsFactSchema.safeParse(snapshot.pageRequests)
  if (parsed.success) return { pageRequests: snapshot.pageRequests }
  // Told once per pause, however many checkpoints leave the fact out; the field names where it broke, never a value.
  if (runtime && !isWithheldJournaled(runtime.view().events, snapshot.id))
    runtime.evidence.record(PAGE_REQUESTS_WITHHELD_EVENT, {
      snapshotId: snapshot.id,
      field: parsed.error.issues[0]?.path.map(String).join('.'),
    })
  return {}
}
