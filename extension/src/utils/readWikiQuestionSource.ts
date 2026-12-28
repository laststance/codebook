import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'

import { WIKI_SOURCE_LIMIT_BYTES } from '../constants'

import { indexedWikiSourceKindOf } from './indexedWikiSourceKindOf'
import { losslessTextOf } from './losslessTextOf'
import { readWikiRegularFile } from './readWikiRegularFile'
import { wikiSourceAt } from './wikiSourceAt'

/** What reading one indexed source for a question gave: its lines, or why it is left out (`changed` also tells the reader that the Wiki is older than the code, and `too-large` is named to them, since no update changes it). */
type WikiQuestionSourceRead =
  | { kind: 'ok'; lines: string[] }
  | { kind: 'changed' }
  | { kind: 'too-large' }
  | { kind: 'skip' }

/**
 * Reads one indexed source for a Wiki question, once and up to {@link WIKI_SOURCE_LIMIT_BYTES}, and checks it on the way: its real place, its kind there, its hash and that it is text.
 *
 * Why: the file's own path may be a link to an excluded or outside file, and only its bytes tell whether it is text.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every source of the manifest that is worth a look.
 *
 * @param projectRoot - Canonical opened repository.
 * @param source - The manifest's entry: project-relative path and SHA-256 at generation.
 * @returns
 * - `ok` with the lines of an unchanged source
 * - `changed` when the bytes are not those of the generation, or the file cannot be opened
 * - `too-large` for one above the limit, changed or not
 * - `skip` for a source that is excluded at its real place, no regular file or no text
 * @throws When the path does not resolve, or resolves outside the repository.
 * @example
 * ```ts
 * await readWikiQuestionSource('/repo', { path: 'scripts/check', sha256 }) // => { kind: 'ok', lines: ['#!/bin/bash', …] }
 * await readWikiQuestionSource('/repo', { path: 'docs/logo.pdf', sha256 }) // => { kind: 'skip' }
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
  if (!file) {
    if (!didOpen) return { kind: 'changed' }
    const found = await stat(place.filePath)
    const isTooLarge = found.isFile() && found.size > WIKI_SOURCE_LIMIT_BYTES
    return { kind: isTooLarge ? 'too-large' : 'skip' }
  }
  const sha256 = createHash('sha256').update(file.bytes).digest('hex')
  if (sha256 !== source.sha256.toLowerCase()) return { kind: 'changed' }
  const text = losslessTextOf(file.bytes)
  if (text === undefined) return { kind: 'skip' }
  return { kind: 'ok', lines: text.split(/\r?\n/) }
}
