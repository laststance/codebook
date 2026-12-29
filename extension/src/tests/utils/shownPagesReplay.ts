import assert from 'node:assert/strict'

import type { ConfiguredStudy } from '../../configuredStudySchemas'
import { projectReplayFigures } from '../../replayFigures/projectReplayFigures'
import { recordedStopsOfStudy } from '../../replayFigures/recordedStopsOfStudy'
import { figuresOfSavedRecords } from '../../replayFigures/savedExplainers'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import type { StudyViewMessage } from '../../ui/studyHtml'
import { projectLearningSummary } from '../../utils/projectLearningSummary'
import { workspaceHarness } from '../studyWorkspaceHarness'

import { READER_RESULT_BOUND_MS } from './readerResultBound'
import { shownPageReplay } from './shownPageReplay'

/** What a chat saved with the study: a step for each of its three pauses, one more that only the source tells of, and a Trace Table with a row for each pause. */
const LEARNING = {
  question: 'What happens after I press Create Booking?',
  title: 'Creating a booking',
  summary: 'The form sends the booking, and the list is drawn with it.',
  participants: [
    { id: 'form', label: 'Booking form' },
    { id: 'server', label: 'Server' },
  ],
}
const TRACE_TABLE = {
  id: 'theme',
  kind: 'trace-table',
  title: 'The theme on the way',
  point: 'It stays dark.',
  columns: [{ label: 'Next theme', fact: 'nextTheme' }],
  rows: [
    { stop: 1, label: 'Before the press' },
    { stop: 2, label: 'On the server', gaps: ['nextTheme'] },
    { stop: 3 },
  ],
}

/**
 * Gives a study of three pauses the summary of {@link LEARNING}.
 * @param study - A study made by {@link severalPagesStudy} or {@link typedTextStudy}.
 * @returns The study with its saved explanation.
 */
function explained(study: ConfiguredStudy): ConfiguredStudy {
  const [form, list, shown] = study.observations.map(
    ({ snapshotUri, source }) => ({ snapshotUri, sourceHash: source.hash }),
  )
  const step = (
    id: string,
    label: string,
    reference: typeof form,
    [from, to] = ['form', 'server'],
  ) => ({
    ...{ id, label, from, to },
    explanation: `${label}, as the code says.`,
    ...(reference
      ? { evidence: 'observed' as const, reference }
      : { evidence: 'source-derived' as const }),
  })
  return {
    ...study,
    learningSummary: {
      explanationId: study.observations[0]!.interpretations[0]?.id ?? 'summary',
      createdAt: study.createdAt,
      content: {
        ...LEARNING,
        steps: [
          step('send', 'Send the booking', form),
          step('store', 'Store the booking', undefined, ['server', 'server']),
          step('draw', 'Draw the list', list, ['server', 'form']),
          step('show', 'Show the list', shown, ['form', 'form']),
        ],
      },
    },
  }
}

/**
 * Saves a study, opens it in a new reader as a reload of the window does, and gives what the reader tells its panes at one of its pauses, with the study's explanation and Trace Table as a recording of it shows them. For the tests of what a replay names at a stop.
 * @param made - The study, with three pauses.
 * @param pause - The position of the pause that is selected.
 * @returns The Study message.
 * @example (await shownPagesReplay(severalPagesStudy(), 1)).moments[1]?.newPage // => 'on /reception/bookings'
 */
export async function shownPagesReplay(
  made: ConfiguredStudy,
  pause: number,
): Promise<StudyViewMessage> {
  const { recording } = await shownPageReplay()
  assert.ok(recording)
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = { ...made, workspaceKey: library.workspaceKey }
    await library.saveStudy(study)
    await harness.reader.open()
    const view = (): StudyViewMessage => harness.reader.inspect().view!
    harness.receive({
      type: 'history',
      revision: view().revision,
      studyId: study.id,
    })
    await waitUntil(
      () => view().model.selection.studyId === study.id && !view().loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    const shown = view()
    const stops = recordedStopsOfStudy(study.configuration, study.observations)
    const at = stops[pause]!.elapsedMs
    return {
      ...shown,
      model: { ...shown.model, observation: study.observations[pause]! },
      recording: {
        ...recording,
        readiness: 'ready',
        mode: 'paused',
        presentedMs: at,
        range: { startMs: 0, endMs: 10_000, endKnown: true },
        shownStepId: ['send', 'draw', 'show'][pause]!,
        learningSummary: projectLearningSummary(explained(study)),
      },
      replayFamily: 'browser',
      ...projectReplayFigures(figuresOfSavedRecords([TRACE_TABLE], stops), {
        events: stops.map(({ moment }) => ({ sequence: moment })),
        selected: at,
        shownStop: at,
        isPending: false,
      }),
    }
  } finally {
    await harness.close()
  }
}
