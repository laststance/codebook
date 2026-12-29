import {
  configuredDefinitionSchema,
  type ConfiguredDefinition,
} from '../configuredStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { assertConfiguredDescriptor } from '../utils/assertConfiguredDescriptor'

/**
 * Reads the definition of a run and refuses one that is not what the learner accepted.
 *
 * Why it exists: a run starts from data that was prepared earlier, so its shape, the place of every stop in its citation and the hash of its configuration are looked at once more before anything starts.
 * Called by the constructor of {@link ConfiguredBrowserRun}.
 * @param definition - The definition as it was handed over.
 * @returns The same definition, parsed.
 * @throws When the shape is wrong, a stop stands outside its citation, or the configuration changed after it was accepted.
 * @example checkedDefinitionOf(options.definition).configuration.adapter // => 'next-dev-webpack'
 */
export function checkedDefinitionOf(
  definition: ConfiguredDefinition,
): ConfiguredDefinition {
  const checked = configuredDefinitionSchema.parse(definition)
  assertConfiguredDescriptor(checked.configuration, checked.descriptor)
  if (
    sha256(JSON.stringify(checked.configuration)) !== checked.configurationHash
  )
    throw new Error('Configured intent hash changed')
  return checked
}
