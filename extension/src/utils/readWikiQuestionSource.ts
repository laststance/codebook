import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { WIKI_SOURCE_LIMIT_BYTES } from '../constants'

import { isInsideFolder } from './isInsideFolder'
import { isScriptFirstLine } from './isScriptFirstLine'
import { losslessTextOf } from './losslessTextOf'
import { readWikiRegularFile } from './readWikiRegularFile'
import { wikiSourceKindOf } from './wikiSourceKindOf'

/** What reading one indexed source for a question gave: its lines, or why it is left out (`changed` also tells the reader that the Wiki is older than the code). */
type WikiQuestionSourceRead =
  { kind: 'ok'; lines: string[] } | { kind: 'changed' } | { kind: 'skip' }

/**
 * Reads one indexed source for a Wiki question, once and up to {@link WIKI_SOURCE_LIMIT_BYTES}, and checks it on the way: its real place, its kind there, its hash and that it is text.
 *
 * Why: the file's own path may be a link to an excluded or outside file, and a script without an extension shows only in its first line what it is.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every source of the manifest that is worth a look.
 *
 * @param projectRoot - Canonical opened repository.
 * @param source - The manifest's entry: project-relative path and SHA-256 at generation.
 * @returns
 * - `ok` with the lines of an unchanged source
 * - `changed` when the bytes are not those of the generation
 * - `skip` for a source that is excluded at its real place, too large, no regular file, no text, or without an extension and no script
 * @throws When the path does not resolve, or resolves outside the repository.
 * @example
 * ```ts
 * await readWikiQuestionSource('/repo', { path: 'scripts/dw', sha256 }) // => { kind: 'ok', lines: ['#!/bin/bash', …] }
 * await readWikiQuestionSource('/repo', { path: 'LICENSE', sha256 })    // => { kind: 'skip' }
 * ```
 */
export async function readWikiQuestionSource(
  projectRoot: string,
  source: { path: string; sha256: string },
): Promise<WikiQuestionSourceRead> {
  const filePath = await realpath(join(projectRoot, source.path))
  if (!isInsideFolder(projectRoot, filePath))
    throw new Error('The Wiki source resolves outside the opened project.')
  const kind = wikiSourceKindOf(
    relative(projectRoot, filePath).split(sep).join('/'),
  )
  if (kind === 'excluded') return { kind: 'skip' }
  const file = await readWikiRegularFile(
    filePath,
    undefined,
    WIKI_SOURCE_LIMIT_BYTES,
  )
  if (!file) return { kind: 'skip' }
  const sha256 = createHash('sha256').update(file.bytes).digest('hex')
  if (sha256 !== source.sha256.toLowerCase()) return { kind: 'changed' }
  const text = losslessTextOf(file.bytes)
  if (text === undefined) return { kind: 'skip' }
  const lines = text.split(/\r?\n/)
  if (kind === 'needs-first-line' && !isScriptFirstLine(lines[0] ?? ''))
    return { kind: 'skip' }
  return { kind: 'ok', lines }
}
