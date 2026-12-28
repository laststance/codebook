import { randomBytes } from 'node:crypto'

import { PhpRunSecrets } from './phpRunSecrets'
import { type CauseRoots, createRootHider } from './utils/sanitizeCause'

/** Random bytes by which the run's own PHP processes are known. */
const CONNECTION_TOKEN_BYTES = 16

/**
 * Makes the secrets of one run of PHP: the mask, which hides the window's private folders from the first sentence on, and the token by which the run's PHP processes prove themselves.
 * Called before a run says anything: by {@link OwnedPhpTestRun}, by a `laravel-dev` run and by the server of a saved session.
 * @param privateRoots - The window's private folders; none are hidden without them.
 * @returns The secrets, which know the token alone until the project's settings are read.
 * @example createPhpRunSecrets({ storage: [], home: '/Users/ada' }).mask.hide('/Users/ada/shop/.env') // => '~/shop/.env'
 */
export function createPhpRunSecrets(privateRoots?: CauseRoots): PhpRunSecrets {
  return new PhpRunSecrets(
    privateRoots ? createRootHider(privateRoots) : (text): string => text,
    randomBytes(CONNECTION_TOKEN_BYTES).toString('hex'),
  )
}
