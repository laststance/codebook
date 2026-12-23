import type { FileHandle } from 'node:fs/promises'

import {
  WIKI_FIRST_LINE_LIMIT_BYTES,
  WIKI_SOURCE_LIMIT_BYTES,
} from '../constants'

import { isScriptFirstLine } from './isScriptFirstLine'
import { losslessTextOf } from './losslessTextOf'
import { matchesWikiExclusion } from './matchesWikiExclusion'
import { openWithoutFollowing } from './openWithoutFollowing'
import { systemErrorCode } from './systemErrorCode'
import { wikiSourceAt } from './wikiSourceAt'
import { wikiSourceKindOf } from './wikiSourceKindOf'

/** Why a known extension names no source after all: the file is gone, or the path holds a folder, a pipe or a device (`ENOTREG`, the answer of {@link openWithoutFollowing} on Windows). */
const NO_SOURCE_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTREG'])

/** How much of a file one read asks for: most sources need one. */
const READ_CHUNK_BYTES = 65_536

/**
 * Tells whether an added file is source the Wiki would have to index, by its real place and its text.
 *
 * Why: the freshness check sees only paths, and a link out of the project, a link to a hidden or excluded file, a submodule folder named `llama.cpp`, a binary with a code extension or a `LICENSE` can never answer a question, so counting one would keep the Wiki outdated for good.
 * Called by {@link inspectDeepWikiFreshness} for each added path and by the reader's file watch for a changed file without an extension.
 *
 * @param projectRoot - Canonical opened folder.
 * @param path - Project-relative path that {@link isWikiSourceCandidate} let through.
 * @param excludedPaths - The manifest's exclusions, asked again for the place a link leads to.
 * @returns
 * - `true` for a text file with a known extension, and for a script without one
 * - `true` also for a file with a known extension that cannot be opened: it is there, and the check must not call the Wiki current
 * - `false` for everything else, a file that is gone included
 * @example
 * await isAddedWikiSource('/repo', 'hud/New.swift', [])     // => true
 * await isAddedWikiSource('/repo', 'scripts/new-check', []) // => true for a `#!` script
 * await isAddedWikiSource('/repo', 'LICENSE', [])           // => false
 */
export async function isAddedWikiSource(
  projectRoot: string,
  path: string,
  excludedPaths: readonly string[],
): Promise<boolean> {
  try {
    const place = await wikiSourceAt(projectRoot, path)
    if (!place || place.kind === 'excluded') return false
    if (
      excludedPaths.some((entry) => matchesWikiExclusion(place.realPath, entry))
    )
      return false
    const file = await openWithoutFollowing(place.filePath)
    try {
      if (!(await file.stat()).isFile()) return false
      // A database without an extension is written all day: its first bytes settle it, before the rest is read.
      if (place.kind === 'needs-first-line' && !(await beginsAsScript(file)))
        return false
      return (await sourceTextOf(file)) !== undefined
    } finally {
      await file.close()
    }
  } catch (error) {
    return (
      wikiSourceKindOf(path) === 'source' &&
      !NO_SOURCE_CODES.has(systemErrorCode(error))
    )
  }
}

/** Tells from a file's first {@link WIKI_FIRST_LINE_LIMIT_BYTES} bytes whether it can be a script. Called by {@link isAddedWikiSource}. @example await beginsAsScript(file) // => true for `#!/bin/bash` */
async function beginsAsScript(file: FileHandle): Promise<boolean> {
  const { buffer, bytesRead } = await file.read(
    Buffer.alloc(WIKI_FIRST_LINE_LIMIT_BYTES),
    0,
    WIKI_FIRST_LINE_LIMIT_BYTES,
    0,
  )
  const head = buffer.toString('utf8', 0, bytesRead)
  return !head.includes('\0') && isScriptFirstLine(head.split('\n', 1)[0] ?? '')
}

/**
 * Reads a file as text for {@link isAddedWikiSource}, as a question would ({@link losslessTextOf}). Of a file larger than {@link WIKI_SOURCE_LIMIT_BYTES} only that much is looked at, and the cut may fall inside a character.
 * @param file - The open regular file.
 * @returns The text, or `undefined` for a file that is none.
 * @example await sourceTextOf(file) // => 'import SwiftUI\n…'
 */
async function sourceTextOf(file: FileHandle): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let length = 0
  while (length < WIKI_SOURCE_LIMIT_BYTES) {
    // No byte behind the limit is looked at, as the publisher's `isText` does.
    const size = Math.min(READ_CHUNK_BYTES, WIKI_SOURCE_LIMIT_BYTES - length)
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(size),
      0,
      size,
      length,
    )
    if (bytesRead === 0) return losslessTextOf(Buffer.concat(chunks))
    chunks.push(buffer.subarray(0, bytesRead))
    length += bytesRead
  }
  return losslessTextOf(Buffer.concat(chunks), true)
}
