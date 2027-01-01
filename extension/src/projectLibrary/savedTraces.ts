import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { z } from 'zod'

import {
  BOOK_FILE_LIMIT_BYTES,
  BOOK_LATER_FOLDER,
  HISTORY_HEADER_FILE,
  MOVED_PROJECT_CITATIONS_COMPARED,
  MOVED_PROJECT_FILES_READ,
  PROJECT_COMMIT_BOUND_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
} from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { repositoryHashSchema, repositoryPathSchema } from '../sourceSchemas'
import { readRegularFileWithinLimit } from '../utils/readRegularFileWithinLimit'
import { runOpenedFolderGit } from '../utils/runOpenedFolderGit'

import type { OpenedProject } from './openedProject'

/** What the saved files of a library say of the project they were made in. */
type SavedTraces = {
  /** The cited files: the path in the project and the SHA-256 of the text that ran. */
  citations: Map<string, Set<string>>
  /** The commits that stood there when a test, a server or a program ran. The build named in a recording's header is Codebook's own and tells nothing of the project. */
  revisions: Set<string>
}

/** A cited file, whatever else the format keeps beside it. A path that leads out of the project is no citation: nothing outside the opened folder is read. */
const citationSchema = z.object({
  path: repositoryPathSchema,
  hash: repositoryHashSchema,
})
/** The commit in the header of a replay without a page. */
const revisionSchema = z.object({
  repositoryRevision: z.object({
    revision: z.string().regex(/^[a-f0-9]{40,64}$/),
  }),
})

/** Lists the entries of a folder by their paths; none for a folder that is not there. */
async function pathsIn(folder: string): Promise<string[]> {
  return (await readdir(folder).catch(() => [])).map((name) =>
    join(folder, name),
  )
}

/** Gives the paths that were written last, so a library of hundreds of studies costs a few reads. */
async function newestOf(paths: readonly string[]): Promise<string[]> {
  const written = await Promise.all(
    paths.map(async (path) => ({
      path,
      atMs: await stat(path).then(
        ({ mtimeMs }) => mtimeMs,
        () => 0,
      ),
    })),
  )
  return written
    .sort((left, right) => right.atMs - left.atMs)
    .slice(0, MOVED_PROJECT_FILES_READ)
    .map(({ path }) => path)
}

/** Reads a saved file as text; `undefined` for one that is missing, too large or no file. */
async function textOf(path: string): Promise<string | undefined> {
  const bytes = await readRegularFileWithinLimit(
    path,
    BOOK_FILE_LIMIT_BYTES,
  ).catch(() => undefined)
  return bytes?.toString('utf8')
}

/** Finds the newest replays of a library that have no page: the folders of its tests, servers, scripts and programs. */
async function newestReplayFolders(directory: string): Promise<string[]> {
  const kinds = (await pathsIn(directory)).filter((path) =>
    /^(?!recordings\.|removed-histories\.)[a-z-]+\.v\d+$/.test(basename(path)),
  )
  return newestOf((await Promise.all(kinds.map(pathsIn))).flat())
}

/** Collects every cited file and every commit in a saved value, wherever its format keeps them. */
function collectTraces(value: unknown, traces: SavedTraces): void {
  if (typeof value !== 'object' || value === null) return
  const citation = citationSchema.safeParse(value).data
  if (citation) {
    const hashes = traces.citations.get(citation.path) ?? new Set()
    traces.citations.set(citation.path, hashes.add(citation.hash))
  }
  const revision =
    revisionSchema.safeParse(value).data?.repositoryRevision.revision
  if (revision) traces.revisions.add(revision)
  for (const part of Object.values(value)) collectTraces(part, traces)
}

/** Reads the traces of a library from its small files: the articles its browser studies cite, and the headers of its other replays. */
async function tracesOf(directory: string): Promise<SavedTraces> {
  const traces: SavedTraces = { citations: new Map(), revisions: new Set() }
  const articles = (
    await Promise.all([
      pathsIn(directory),
      pathsIn(join(directory, BOOK_LATER_FOLDER)),
    ])
  )
    .flat()
    .filter((path) => /\.book\.v\d+\.json$/.test(path))
  const headers = (await newestReplayFolders(directory)).map((folder) =>
    join(folder, HISTORY_HEADER_FILE),
  )
  for (const path of [...(await newestOf(articles)), ...headers]) {
    const text = await textOf(path)
    try {
      if (text !== undefined) collectTraces(JSON.parse(text), traces)
    } catch {
      // A file that is no JSON tells nothing; the others still may.
    }
  }
  return traces
}

/**
 * Says whether the opened folder holds the project a library was saved in, by what the library cites: a file with the very text that ran, or, once those files were changed, one of them beside the commit that stood there then.
 * Called by {@link findMovedProject} where the first commit does not tell: for the libraries of older versions, for a folder without a repository, and for a shallow clone.
 * @param directory - The library's folder.
 * @param project - The opened project.
 * @returns Whether it is likely the same project. A copy and a project of the same template are, too, so the learner decides.
 * @example await citesFilesOf('/storage/learning/29c2…', project) // => true for a project that came from another disk
 */
export async function citesFilesOf(
  directory: string,
  project: OpenedProject,
): Promise<boolean> {
  const { citations, revisions } = await tracesOf(directory)
  let isCitedFileHere = false
  for (const [path, hashes] of [...citations].slice(
    0,
    MOVED_PROJECT_CITATIONS_COMPARED,
  )) {
    const bytes = await readRegularFileWithinLimit(
      join(project.path, path),
      REPOSITORY_SOURCE_LIMIT_BYTES,
    ).catch(() => undefined)
    if (!bytes) continue
    if (hashes.has(sha256(bytes))) return true
    isCitedFileHere = true
  }
  return isCitedFileHere && (await hasCommitOf(project.path, revisions))
}

/** Asks the repository of a folder whether it has one of the commits. */
async function hasCommitOf(
  folder: string,
  revisions: ReadonlySet<string>,
): Promise<boolean> {
  if (!revisions.size) return false
  const known = await runOpenedFolderGit(
    folder,
    ['rev-list', '--no-walk', '--ignore-missing', ...revisions],
    { timeoutMs: PROJECT_COMMIT_BOUND_MS, maxBuffer: 65_536 },
  ).catch(() => '')
  return known.trim() !== ''
}
