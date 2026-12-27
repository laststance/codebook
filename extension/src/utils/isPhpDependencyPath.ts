/** The folders Composer and Symfony's `simple-phpunit` install packages into. */
const DEPENDENCY_FOLDERS: ReadonlySet<string> = new Set(['vendor', '.phpunit'])

/**
 * Says whether a file of a PHP project belongs to a package it installed, so its frames stand back behind the project's own.
 * Called by {@link phpFramesOf} for a live stack and by the replay for a recorded one.
 * @param path - The file, relative to the project.
 * @returns `true` below a folder named `vendor` or `.phpunit`, at any depth.
 * @example
 * isPhpDependencyPath('vendor/phpunit/phpunit/src/Framework/TestCase.php') // => true
 * isPhpDependencyPath('src/Vendor/Cart.php') // => false
 */
export function isPhpDependencyPath(path: string): boolean {
  return path
    .split('/')
    .slice(0, -1)
    .some((segment) => DEPENDENCY_FOLDERS.has(segment))
}
