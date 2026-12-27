import { isSecretName } from './isSecretName'

/**
 * Says whether names that lead to a place or a value name a secret: one of them, or several together, as in `session.id`.
 * Called for the declared field ({@link carriesSchema}) and for each place of a request.
 * @param names - The names, the outermost first.
 * @returns `true` when what stands there is hidden everywhere else.
 * @example isSecretNamePath(['session', 'id']) // => true
 */
export function isSecretNamePath(names: readonly string[]): boolean {
  return names.some((_name, index) =>
    isSecretName(names.slice(0, index + 1).join('.')),
  )
}
