import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  CONFIGURED_CAPTURE_PHASES,
  OPERATIONS_CONFIG_VERSION,
  REPOSITORY_BROWSER_ACTION,
  REPOSITORY_BROWSER_PROFILE,
  REPOSITORY_OPERATION_ACTION,
} from '../constants'
import type { Participant } from '../domainTypes'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'
import type { RetainedStudySelection } from '../retainedStudySchemas'
import type { RuntimeAction } from '../runtime'

import { configuredStops } from './configuredStops'
import { isNoStudySelection } from './isNoStudySelection'

export type StudyDescriptor = {
  title: string
  description: string
  requiredLinks: readonly string[]
  capturePhases: readonly (
    'before' | 'paused-browser' | 'paused-server' | 'after'
  )[]
} & {
  id: RetainedStudySelection['profile']
  items: readonly ({
    title: string
    overview: string
    participant: Participant
    capturePhase: 'paused-browser' | 'paused-server'
  } & { id: RetainedStudySelection['itemId'] })[]
  actions: readonly { id: RuntimeAction; title: string }[]
}
type DescriptorInput =
  | Pick<ConfiguredStudy, 'profile' | 'configuration' | 'descriptor'>
  | Extract<
      RetainedStudySelection,
      { profile: typeof REPOSITORY_BROWSER_PROFILE }
    >

/**
 * Names the one action a study offers: the click of versions 1 and 2 (titled by the configuration's action), or the next operation of version 3.
 * @param configuration - The study's configuration; absent for a study with no configuration.
 * @returns The action's id and title.
 * @example describedAction(undefined) // => { id: 'repository-click', title: 'Repository browser action' }
 */
function describedAction(
  configuration: RetainedRepositoryConfiguration | undefined,
): StudyDescriptor['actions'][number] {
  if (configuration?.version === OPERATIONS_CONFIG_VERSION)
    return { id: REPOSITORY_OPERATION_ACTION, title: 'Send the next operation' }
  return {
    id: REPOSITORY_BROWSER_ACTION,
    title:
      (configuration && 'action' in configuration
        ? configuration.action.title
        : undefined) ?? 'Repository browser action',
  }
}

/** What the reader shows while no study is open; {@link describeStudy} uses it for the reader's own selection. */
const NO_STUDY = {
  title: 'No study is open',
  overview:
    'A run of a test, script or server shows its stops in the editor and in the debugger. Saved replays open from the Learning Library in Codebook’s side bar.',
}
/** What the reader shows for an article whose preparation gave no title or source. */
const UNPREPARED_ARTICLE = {
  title: 'Repository article',
  overview:
    'The configured article remains selected. Recorded source and values are unavailable at this position.',
}

/** Gives Study, history and replay one presentation identity, including failed configured preparation without invented evidence. @example describeStudy(study).items[0]?.id // 'repository/interface/theme' */
export function describeStudy(input: DescriptorInput): StudyDescriptor {
  const configuration =
    'configuration' in input ? input.configuration : undefined
  const itemId =
    'configuration' in input
      ? (input.descriptor?.itemId ??
        `repository/${input.configuration.book.bookId}/${input.configuration.book.nodeId}`)
      : input.itemId
  const descriptor = 'descriptor' in input ? input.descriptor : undefined
  const unprepared = isNoStudySelection(input) ? NO_STUDY : UNPREPARED_ARTICLE
  // Versions 2 and 3 name the first stop's participant.
  const participant =
    configuration && configuration.version !== 1
      ? configuration.participant
      : 'browser'
  const capturePhase =
    participant === 'server' ? 'paused-server' : 'paused-browser'
  const capturePhases: StudyDescriptor['capturePhases'] =
    configuration && configuration.version !== 1
      ? [
          'before',
          ...new Set(
            configuredStops(configuration).map((stop) =>
              stop.participant === 'server'
                ? ('paused-server' as const)
                : ('paused-browser' as const),
            ),
          ),
          'after',
        ]
      : CONFIGURED_CAPTURE_PHASES
  return {
    id: REPOSITORY_BROWSER_PROFILE,
    title: descriptor?.bookTitle ?? 'Repository browser study',
    description:
      'One configured browser action in the selected repository article.',
    items: [
      {
        id: itemId,
        title: descriptor?.nodeTitle ?? unprepared.title,
        participant,
        capturePhase,
        overview: configuration
          ? `Read the article and its cited source at ${configuration.source.path}:${configuration.source.line}. Runtime values appear only after the configured action reaches its verified pause.`
          : unprepared.overview,
      },
    ],
    actions: [describedAction(configuration)],
    capturePhases,
    requiredLinks: [],
  }
}
