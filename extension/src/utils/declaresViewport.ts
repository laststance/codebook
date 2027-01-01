/**
 * Tells whether a configuration declares the size of its page; an explicit `viewport: undefined` declares nothing.
 *
 * Why it exists: a study that holds the declaration is saved as format 36 ({@link VIEWPORT_STUDY_VERSION}), so that an older Codebook lists it as saved by a newer one instead of failing on its strict schema. Called by the study format rules and {@link validateConfiguredStudyEvidence}.
 * @param configuration - Any configuration; only its `viewport` key is read.
 * @returns `true` when `viewport` is present and not `undefined`.
 * @example declaresViewport({ viewport: { width: 390, height: 844 } }) // => true
 */
export function declaresViewport(configuration: object): boolean {
  return 'viewport' in configuration && configuration.viewport !== undefined
}
