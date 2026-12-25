import type { ConfiguredStudy } from '../../configuredStudySchemas'
import { operationsRepositoryConfigSchema } from '../../repositoryConfigSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'

import { createOperationsStudy } from './createOperationsStudy'

/**
 * The complete four-operation study whose second operation types `120` key by key, one key every 100 ms; its first stop paused after two characters.
 * @returns A decodable format 32 study, inert as {@link createOperationsStudy}'s.
 * @example typedTextStudy().observations[0]?.typedCharacters // => 2
 */
export function typedTextStudy(): ConfiguredStudy {
  const study = createOperationsStudy()
  assertHasOperations(study.configuration)
  const configuration = operationsRepositoryConfigSchema.parse({
    ...study.configuration,
    operations: study.configuration.operations!.map((operation) =>
      operation.kind === 'text'
        ? { ...operation, typing: { everyMs: 100 } }
        : operation,
    ),
  })
  const [first, ...rest] = study.observations
  return {
    ...study,
    version: 32,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    observations: [{ ...first!, typedCharacters: 2 }, ...rest],
    operations: study.operations!.map((record) =>
      record.kind === 'text' ? { ...record, typedCharacters: 3 } : record,
    ),
  }
}

/** Narrows a study's configuration to version 3. */
function assertHasOperations(
  configuration: ConfiguredStudy['configuration'],
): asserts configuration is Extract<
  ConfiguredStudy['configuration'],
  { version: 3 }
> {
  if (configuration.version !== 3)
    throw new Error('The study has no operations.')
}
