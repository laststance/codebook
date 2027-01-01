import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  LARAVEL_STUDY_VERSION,
  OPERATIONS_CONFIG_VERSION,
  TYPED_TEXT_STUDY_VERSION,
} from '../constants'

import { afterOperationOf } from './afterOperationOf'
import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { declaresTypedText } from './declaresTypedText'
import { formatBesideViewport } from './formatBesideViewport'
import { isSeveralPagesFormat } from './isSeveralPagesFormat'
import { typedCharactersOf } from './typedKeys'

/**
 * Pairs format 32 with a declared `typing`, which only a study of format 33 or 34 may hold beside it, and checks every saved count of typed characters: it stands on a typed operation or at one of its stops, and never exceeds the declared text.
 * Called by {@link validateConfiguredStudyEvidence}.
 * @param study - The saved study, without its images.
 * @throws When the format and the declaration do not go together, or a count contradicts the declaration.
 * @example assertTypedCharacters({ ...study, version: 31 }) // throws 'Only a study of format 32 keeps a text typed key by key.' for a run with `typing`
 */
export function assertTypedCharacters(
  study: Pick<
    ConfiguredStudy,
    'version' | 'configuration' | 'observations' | 'operations'
  >,
): void {
  const { configuration } = study
  const version = formatBesideViewport(study)
  if (
    version !== LARAVEL_STUDY_VERSION &&
    !isSeveralPagesFormat(version) &&
    (version === TYPED_TEXT_STUDY_VERSION) !== declaresTypedText(configuration)
  )
    throw new Error('Only a study of format 32 keeps a text typed key by key.')
  const operations =
    configuration.version === OPERATIONS_CONFIG_VERSION
      ? declaredOperationsOf(configuration)
      : []
  // The characters of an operation's typed text; none for an operation that types nothing key by key.
  const lengthOf = (index: number | undefined): number => {
    const operation = index ? operations[index - 1] : undefined
    return operation?.kind === 'text' && operation.typing
      ? typedCharactersOf(operation.text ?? '').length
      : -1
  }
  const stops = configuredStops(configuration)
  const counts = [
    ...study.observations.map((observation, position) => {
      const stop = stops[observation.declaredIndex ?? position]
      return {
        count: observation.typedCharacters,
        limit: lengthOf(stop && afterOperationOf(stop)),
      }
    }),
    ...(study.operations ?? []).map((record) => ({
      count: record.typedCharacters,
      limit: lengthOf(record.index),
    })),
  ]
  if (counts.some(({ count, limit }) => count !== undefined && count > limit))
    throw new Error(
      'Configured study counts characters its operation does not type.',
    )
}
