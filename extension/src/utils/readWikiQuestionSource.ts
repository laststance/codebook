import { createHash } from 'node:crypto'

import { WIKI_SOURCE_LIMIT_BYTES } from '../constants'

import { indexedWikiSourceKindOf } from './indexedWikiSourceKindOf'
import { isScriptFirstLine } from './isScriptFirstLine'
import { losslessTextOf } from './losslessTextOf'
import { readWikiRegularFile } from './readWikiRegularFile'
import { wikiSourceAt } from './wikiSourceAt'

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
 * - `changed` when the bytes are not those of the generation, or the file cannot be opened
 * - `skip` for a source that is excluded at its real place, larger than the limit, no regular file, no text, or without an extension and no script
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
  const place = await wikiSourceAt(
    projectRoot,
    source.path,
    indexedWikiSourceKindOf,
  )
  if (!place)
    throw new Error('The Wiki source resolves outside the opened project.')
  if (place.kind === 'excluded') return { kind: 'skip' }
  let didOpen = true
  const file = await readWikiRegularFile(
    place.filePath,
    undefined,
    WIKI_SOURCE_LIMIT_BYTES,
    () => {
      didOpen = false
    },
  )
  if (!file) return { kind: didOpen ? 'skip' : 'changed' }
  const sha256 = createHash('sha256').update(file.bytes).digest('hex')
  if (sha256 !== source.sha256.toLowerCase()) return { kind: 'changed' }
  const text = losslessTextOf(file.bytes)
  if (text === undefined) return { kind: 'skip' }
  const lines = text.split(/\r?\n/)
  if (place.kind === 'needs-first-line' && !isScriptFirstLine(lines[0] ?? ''))
    return { kind: 'skip' }
  return { kind: 'ok', lines }
}
