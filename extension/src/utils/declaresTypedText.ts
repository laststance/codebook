import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { declaredOperationsOf } from './declaredOperationsOf'

/**
 * Says whether a run types a text key by key, which decides the format its study is saved in from the first checkpoint on.
 * Called by {@link studyFormatOfEvidence} and the readers of format 32.
 * @param configuration - The run's configuration, of any version.
 * @returns `true` when an operation of a version 3 configuration declares `typing`.
 * @example declaresTypedText({ version: 3, operations: [{ kind: 'text', …, typing: { everyMs: 120 } }], … }) // => true
 */
export function declaresTypedText(
  configuration: RetainedRepositoryConfiguration,
): boolean {
  return (
    configuration.version === 3 &&
    declaredOperationsOf(configuration).some(
      (operation) =>
        operation.kind === 'text' && operation.typing !== undefined,
    )
  )
}
