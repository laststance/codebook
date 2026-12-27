import { isPhpDependencyPath } from './isPhpDependencyPath'

/** Where a calling function of a recorded PHP stop ran. */
type PhpCallerPlace =
  'project' | 'below vendor/' | 'below .phpunit/' | 'outside the project'

/**
 * Tells where a calling function of a recorded PHP stop ran, in the words the live Call Stack uses for it.
 *
 * Why it exists: the editor folds a row of frames that share an origin into one line, so the project's own calls stand out among those of the framework.
 * Called by {@link ReplayDebugAdapter} for each caller of a `php-test` replay.
 * @param path - The recorded path, relative to the project; absent for a file outside of it, of which only the name was recorded.
 * @returns `project` for the project's own code, else the origin.
 * @example phpCallerPlaceOf('vendor/phpunit/phpunit/src/Framework/TestCase.php') // => 'below vendor/'
 */
export function phpCallerPlaceOf(path: string | undefined): PhpCallerPlace {
  if (path === undefined) return 'outside the project'
  if (!isPhpDependencyPath(path)) return 'project'
  // The outer folder decides: Symfony's PHPUnit has a vendor folder of its own.
  return path
    .split('/')
    .find((segment) => /^(?:vendor|\.phpunit)$/.test(segment)) === '.phpunit'
    ? 'below .phpunit/'
    : 'below vendor/'
}
