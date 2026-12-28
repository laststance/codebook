import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { prepareWikiStage } from '../../../skills/codebook/publish-wiki.mjs'

/** Writes files into a folder, with the folders they need. @example await writeFiles('/repo', { 'src/a.ts': 'export {}\n' }) */
export async function writeFiles(folder, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
}

/** Commits everything that stands in a project, with an identity of its own. @example commitAll('/repo') */
export function commitAll(root) {
  const git = (...command) =>
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...command],
      { cwd: root, stdio: 'pipe' },
    )
  git('init', '-q')
  git('add', '-A')
  git('commit', '-qm', 'files')
}

/**
 * Makes a project with the given files, for the tests of drafts.
 * @param context - The test, which removes the folder.
 * @param files - File text by relative path.
 * @param options.isInGit - Whether the files are committed; `true` when omitted.
 * @returns The project's folder and its Wiki folder, as the publisher takes them.
 * @example const project = await projectWith(context, { 'a.ts': 'export {}\n' })
 */
export async function projectWith(context, files, { isInGit = true } = {}) {
  const projectRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-draft-')),
  )
  context.after(() => rm(projectRoot, { recursive: true, force: true }))
  await writeFiles(projectRoot, files)
  if (isInGit) commitAll(projectRoot)
  return { projectRoot, outputDirectory: join(projectRoot, '.codebook/wiki') }
}

/**
 * Prepares a Wiki and writes a draft as a chat would.
 * @param project - What {@link projectWith} answered.
 * @param files - The draft's files; an object stands for JSON.
 * @returns The preparation's answer.
 * @example const { draft } = await draftWith(project, { 'wiki.json': { pages: […] }, 'index.html': '…' })
 */
export async function draftWith(project, files) {
  const prepared = await prepareWikiStage(project)
  await writeFiles(
    prepared.draft,
    Object.fromEntries(
      Object.entries(files).map(([path, value]) => [
        path,
        typeof value === 'string' ? value : JSON.stringify(value),
      ]),
    ),
  )
  return prepared
}

/** Dates every file of a folder into the past, as if its chat had stopped then. @example await restFor(scratch, 20) */
export async function restFor(folder, minutes) {
  const then = new Date(Date.now() - minutes * 60_000)
  for (const entry of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  }))
    await utimes(join(entry.parentPath, entry.name), then, then)
}
