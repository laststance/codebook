import type { ConfiguredFactValue } from '../configuredStudySchemas'
import type { RecordingContext } from '../recordingSchemas'

import { declaredStopOfSnapshot } from './declaredStopOfSnapshot'
import { resolveObservationKey } from './format28Fields'
import { maskInspections } from './maskInspections'
import { maskedStateOf } from './maskSavedDebugSnapshot'
import { maskSavedFacts } from './maskSavedFacts'

type SavedStudy = RecordingContext['study']
type SavedObservation = SavedStudy['observations'][number]

/**
 * Masks what one observation of a saved study holds beside its recorded source text: its debugger snapshot, its inspected values and the facts its explanations cite.
 * Called by {@link maskSavedContext}.
 * @example maskedObservationOf(study, study.observations[0]).values // => { 'value:entry.value.id': '[masked]' }
 */
function maskedObservationOf(
  study: SavedStudy,
  observation: SavedObservation,
): SavedObservation {
  const declared =
    declaredStopOfSnapshot(
      study.configuration,
      study.observations,
      observation.id,
    )?.stop.inspections ?? []
  // Every variable of the stop is read for it, so it is prepared once for all values, all cited facts and the state itself.
  const state = observation.debugger && maskedStateOf(observation.debugger)
  /** Masks the value an inspection read, by its shape and then by its place. */
  const maskedValueOf = (
    key: string,
    value: ConfiguredFactValue,
  ): ConfiguredFactValue => {
    const masked = maskSavedFacts(value)
    if (!state) return masked
    // A study of format 28 can name an inspection by its number alone.
    const named = resolveObservationKey(key, declared, true) ?? key
    return maskInspections({ [named]: masked }, state)[named] ?? masked
  }
  return {
    ...observation,
    values: Object.fromEntries(
      Object.entries(observation.values).map(([key, value]) => [
        key,
        maskedValueOf(key, value),
      ]),
    ),
    interpretations: observation.interpretations.map((interpretation) => ({
      ...interpretation,
      facts: interpretation.facts.map((fact) =>
        'path' in fact
          ? { ...fact, value: maskedValueOf(fact.path, fact.value) }
          : fact,
      ),
    })),
    ...(state && { debugger: state.snapshot }),
  }
}

/**
 * Masks what each observation of a recording context holds beside its recorded source text, so a recording made before a mask existed shows and serves no cookie, credential or secret URL query value, and no inspected value that stands in a place its debugger snapshot masks: the snapshot ({@link maskedStateOf}), the captured values and the facts each explanation cites ({@link maskSavedFacts}, {@link maskInspections}). The recorded source text stays as recorded.
 * Called by {@link RecordingStore.readContext} for whoever shows or serves a context, after its hash was verified.
 * @param context - The verified recording context.
 * @returns The context with each observation masked.
 * @example maskSavedContext(context).study.observations[0]?.values // => { 'value:cookieHeader': '[masked]' }
 */
export function maskSavedContext(context: RecordingContext): RecordingContext {
  const { study } = context
  return {
    ...context,
    study: {
      ...study,
      observations: study.observations.map((observation) =>
        maskedObservationOf(study, observation),
      ),
    },
  }
}
