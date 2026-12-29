import { posix } from 'node:path'

/** What Next calls the project's file that every matched request passes before its page: `proxy` since Next 16, `middleware` before. */
export type GuardName = 'proxy' | 'middleware'

/**
 * Names the project's proxy or middleware file: Next reads one file of that name beside the `app` or `pages` folder.
 *
 * Why it exists: a stop in this file belongs to the request it guards and to no page's code, whether or not the chat says so.
 * Called by {@link PageStops} for each stop that names a page, and by {@link kindOfPause} for the name of a pause.
 * @param modulePath - The file's path from the application's folder.
 * @param next - The extensions of the application's page files, which Next reads this file with too; the installed version, since before Next 16 a file named `proxy` is an ordinary one; and the folder that holds `app` or `pages`, where it is known: a file of that name beside it alone counts.
 * @returns `proxy` or `middleware`; `undefined` for every other file.
 * @example
 * guardNameOf('src/middleware.ts') // => 'middleware'
 * guardNameOf('lib/middleware.ts') // => undefined
 */
export function guardNameOf(
  modulePath: string,
  {
    pageExtensions = ['tsx', 'ts', 'jsx', 'js'],
    nextVersion,
    sourceFolder,
  }: {
    pageExtensions?: readonly string[]
    nextVersion?: string
    sourceFolder?: '' | 'src'
  } = {},
): GuardName | undefined {
  const { dir, base } = posix.parse(modulePath)
  const isBesidePages =
    sourceFolder === undefined
      ? dir === '' || dir === 'src'
      : dir === sourceFolder
  if (!isBesidePages) return undefined
  const name = (['proxy', 'middleware'] as const).find((candidate) =>
    pageExtensions.some((extension) => base === `${candidate}.${extension}`),
  )
  const isBeforeProxy =
    nextVersion !== undefined && Number.parseInt(nextVersion, 10) < 16
  return name === 'proxy' && isBeforeProxy ? undefined : name
}
