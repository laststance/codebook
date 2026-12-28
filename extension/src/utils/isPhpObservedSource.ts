import type {
  ConfiguredObservation,
  PhpObservedSource,
} from '../configuredStudySchemas'

/**
 * Tells whether a pause stands in PHP, whose source has no module, no map and no script beside the declared file.
 * Called wherever a reader takes one of a module's fields from the source of a pause or of a saved observation.
 * @param source - The source of a runtime snapshot or of a saved observation.
 * @returns `true` for a source of a `laravel-dev` run's PHP, `false` for a module's.
 * @example isPhpObservedSource({ text, hash, line: 33, column: 1, language: 'php' }) // => true
 */
export function isPhpObservedSource(
  source: ConfiguredObservation['source'],
): source is PhpObservedSource {
  return 'language' in source
}
