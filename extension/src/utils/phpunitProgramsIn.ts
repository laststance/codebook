import { readdir } from 'node:fs/promises'
import { join, normalize, resolve } from 'node:path'

import type { PhpProject } from './findPhpProject'
import { isAtOrInsideFolder } from './isAtOrInsideFolder'
import { isFile } from './isFile'
import { isPhpunitProgram, readPhpunitCalls } from './readPhpunitCalls'

/** Where a project keeps a phar of PHPUnit that no script of its `composer.json` names. */
const PHAR_FOLDERS = ['tools', '.', 'bin']

/**
 * Lists the files of a folder by which its project can start PHPUnit, those its own commands call first.
 *
 * Why it exists: a project calls PHPUnit where Composer put it, by a script of its own, through Symfony's `simple-phpunit` or as a phar, and the first of them that is there is the one it uses.
 * Called by {@link findPhpProject}, to know whether a folder has any, and by {@link findPhpunit}, to try them.
 *
 * @param folder - The folder that holds `composer.json`, with what that file says.
 * @param repository - The repository's real folder, which no command may leave.
 * @returns The absolute paths of those that are there.
 * @example await phpunitProgramsIn({ path: '/repo', shown: '.', composer }, '/repo') // => ['/repo/vendor/bin/phpunit']
 */
export async function phpunitProgramsIn(
  { path: folder, composer: { bin, commands } }: PhpProject['home'],
  repository: string,
): Promise<string[]> {
  const phars = await Promise.all(
    PHAR_FOLDERS.map(async (place) =>
      (await readdir(join(folder, place)).catch(() => []))
        .filter(isPhpunitProgram)
        .sort()
        .map((name) => join(place, name)),
    ),
  )
  // Composer puts its own folder on the path, so a bare `phpunit` is the one there.
  const called = commands
    .flatMap(readPhpunitCalls)
    .filter(({ program }) => isPhpunitProgram(program))
    .map(({ program, folder: start }) =>
      program.includes('/') || program.endsWith('.phar')
        ? join(start, program)
        : join(bin, program),
    )
  const programs = new Set(
    [
      ...called,
      `${bin}/phpunit`,
      'bin/phpunit',
      'phpunit',
      `${bin}/simple-phpunit`,
      ...phars.flat(),
    ].map((path) => resolve(folder, normalize(path))),
  )
  const found: string[] = []
  for (const path of programs)
    if (isAtOrInsideFolder(repository, path) && (await isFile(path)))
      found.push(path)
  return found
}
