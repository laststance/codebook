import { pageRequestsFactSchema } from '../configuredStudySchemas'
import type { ConfiguredRuntimeSnapshot, StudyRuntime } from '../runtime'

/** The journal event of a pause whose `pageRequests` fact a saved study leaves out. */
const PAGE_REQUESTS_WITHHELD_EVENT = 'page.requests-withheld'

/** The ids of the pauses whose left-out fact each run's journal was already told, by the run's evidence; kept in memory, because the journal keeps a pause's id masked by the learner's secrets and so cannot be read back to tell. */
const toldPauseIdsByEvidence = new WeakMap<
  StudyRuntime['evidence'],
  Set<string>
>()

/**
 * Journals once per pause, as `page.requests-withheld`, that its `pageRequests` fact was left out of the saved study, and journals nothing once the run's evidence has failed.
 *
 * Why it exists: every checkpoint of a run leaves the same fact out, so the journal is told at the first one only; the journal masks the pause's id with the learner's secrets (a one-digit secret turns `browser-session:1` into `browser-session:[masked]`), so a set in memory remembers which pauses were told. A save never writes into a journal that already failed. Called by {@link savedPageRequestsOf}.
 * @param evidence - The run's evidence, whose journal is told.
 * @param snapshotId - The pause's id.
 * @param field - Where the saved schema refused the fact, never a value.
 * @example journalWithheldOnce(runtime.evidence, 'browser-session:1', 'requests.0.path') // journals at the first call for this pause only
 */
function journalWithheldOnce(
  evidence: StudyRuntime['evidence'],
  snapshotId: string,
  field: string | undefined,
): void {
  const toldPauseIds = toldPauseIdsByEvidence.get(evidence) ?? new Set<string>()
  // A failed journal gets nothing more from a save, and a pause already told is not told again.
  if (evidence.failure || toldPauseIds.has(snapshotId)) return
  toldPauseIdsByEvidence.set(evidence, toldPauseIds.add(snapshotId))
  evidence.record(PAGE_REQUESTS_WITHHELD_EVENT, { snapshotId, field })
}

/**
 * Gives a pause's `pageRequests` fact to its saved observation only when the saved schema accepts it; a fact it refuses is left out, and the run's journal tells it once, as `page.requests-withheld`.
 *
 * Why it exists: the fact is auxiliary, and a whole study must never fail to save because of it. A fact the saved schema refuses (a path a mask changed, a fact built by hand) is left out of that observation alone, and the other observations keep theirs. When another pause of the study kept its fact, the study is format 26 and the replay says page requests were not recorded at that moment; when no pause kept its fact, the study keeps its older format ({@link studyFormatOfEvidence}) and the replay shows no page-request line. The pause's fact never changes, so every checkpoint of the run decides alike and an earlier observation stays as it was ({@link assertStudyCheckpoint}); the journal, as with a withheld image (`capture.withheld`), says which pause and which field ({@link journalWithheldOnce}). Called by {@link captureStudy} for each observation of a browser run.
 * @param snapshot - The pause's id and its live fact.
 * @param runtime - The run whose journal tells a left-out fact; absent for a record without a runtime, which journals nothing.
 * @returns `{ pageRequests }` when the fact parses with {@link pageRequestsFactSchema}; `{}` when the pause carried none or the schema refuses it.
 * @example
 * savedPageRequestsOf({ id: 'browser-session:1', pageRequests: fact }, record.runtime) // => { pageRequests: fact }
 * savedPageRequestsOf({ id: 'browser-session:1', pageRequests: factWithPathWithoutSlash }, record.runtime) // => {}, journaled once as page.requests-withheld { snapshotId: 'browser-session:1', field: 'requests.0.path' }
 */
export function savedPageRequestsOf(
  snapshot: Pick<ConfiguredRuntimeSnapshot, 'id' | 'pageRequests'>,
  runtime: Pick<StudyRuntime, 'evidence'> | undefined,
): Pick<ConfiguredRuntimeSnapshot, 'pageRequests'> {
  if (snapshot.pageRequests === undefined) return {}
  const parsed = pageRequestsFactSchema.safeParse(snapshot.pageRequests)
  if (parsed.success) return { pageRequests: snapshot.pageRequests }
  // The field names where the fact broke, never a value.
  if (runtime)
    journalWithheldOnce(
      runtime.evidence,
      snapshot.id,
      parsed.error.issues[0]?.path.map(String).join('.'),
    )
  return {}
}
