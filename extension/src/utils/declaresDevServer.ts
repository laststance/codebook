/**
 * Tells whether a configuration declares `devServer`; an explicit `devServer: undefined` declares nothing.
 *
 * Why it exists: a study that holds the declaration is saved as format 29 ({@link DEV_SERVER_STUDY_VERSION}), so that an older Codebook lists it as saved by a newer one instead of failing on its strict schema. Called by the study format rules and {@link validateConfiguredStudyEvidence}.
 * @param configuration - Any configuration; only its `devServer` key is read.
 * @returns `true` when `devServer` is present and not `undefined`.
 * @example
 * declaresDevServer({ devServer: { env: { HTTPS: '0' } } }) // => true
 * declaresDevServer({}) // => false
 */
export function declaresDevServer(configuration: object): boolean {
  return 'devServer' in configuration && configuration.devServer !== undefined
}
