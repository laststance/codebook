import { isAnotherFolder, isSameProjectRoot } from './isSameProjectRoot'

/** Where a parameter of a Codebook editor link starts; only these names do, so an `&` or a `=` inside a file's name ends nothing. */
const LINK_PARAMETER_START = /(?:^|&)(root|path|line|sha256)=/g

/** A parameter that a Codebook editor link carries. */
type EditorLinkParameter = 'root' | 'path' | 'line' | 'sha256'

/**
 * Reads what a parameter of a Codebook editor link can mean.
 *
 * Why there is more than one answer: the editor hands the query over with its percent codes already read. A `+` there is a plus of the name (`+page.svelte`) or the space that a Wiki of an older Codebook wrote as `+`; only the project's files can tell. Read by `URLSearchParams` alone, every plus became a space, and no page file of a SvelteKit project opened.
 * Called by the URI handler of `activate` for a citation, and by {@link isLinkOfProject}.
 *
 * @param query - The query of the link, as the editor's URI handler received it.
 * @param name - The parameter.
 * @returns Its readings, the one as written first; none when the link does not carry it.
 * @example
 * editorLinkReadings('root=/repo&path=src/+page.svelte&line=3', 'path') // => ['src/+page.svelte', 'src/ page.svelte']
 * editorLinkReadings('root=/repo&path=src/a.ts', 'line') // => []
 */
export function editorLinkReadings(
  query: string,
  name: EditorLinkParameter,
): string[] {
  const starts = [...query.matchAll(LINK_PARAMETER_START)]
  const position = starts.findIndex(([, found]) => found === name)
  const start = starts[position]
  if (!start) return []
  const written = query.slice(
    start.index + start[0].length,
    starts[position + 1]?.index,
  )
  // A host that hands the query over unread leaves the percent codes in it; they are read here then.
  const unread = new URLSearchParams(query).get(name) ?? written
  return [...new Set([written, written.replaceAll('+', ' '), unread])]
}

/**
 * Tells whether a Codebook editor link belongs to the opened project.
 * Its root as written decides. A plus in it counts as the space of an older Codebook's link only while no folder stands at the root as written: `/work/a+b` and `/work/a b` may both be checkouts.
 * Called by the URI handler of `activate` for every link, so that a Wiki of another checkout changes nothing here.
 * @param query - The query of the link, as the editor's URI handler received it.
 * @param projectRoot - Canonical opened folder.
 * @returns Whether its `root` is that folder.
 * @example isLinkOfProject('root=/work/C++/app&line=1', '/work/C++/app') // => true
 */
export function isLinkOfProject(query: string, projectRoot: string): boolean {
  const [written, ...otherReadings] = editorLinkReadings(query, 'root')
  if (written === undefined) return false
  return (
    isSameProjectRoot(written, projectRoot) ||
    (!isAnotherFolder(written, projectRoot) &&
      otherReadings.some((root) => isSameProjectRoot(root, projectRoot)))
  )
}
