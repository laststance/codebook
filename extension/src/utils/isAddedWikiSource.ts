import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'

import {
  WIKI_FIRST_LINE_LIMIT_BYTES,
  WIKI_SOURCE_LIMIT_BYTES,
} from '../constants'

import { foldersWithVendor } from './foldersWithVendor'
import { generatedMarkLineOf } from './generatedMarkLineOf'
import { isFile } from './isFile'
import { isScriptFirstLine } from './isScriptFirstLine'
import { losslessTextOf } from './losslessTextOf'
import { matchesWikiExclusion } from './matchesWikiExclusion'
import { openWithoutFollowing } from './openWithoutFollowing'
import { systemErrorCode } from './systemErrorCode'
import { wikiSourceAt } from './wikiSourceAt'
import { wikiSourceKindOf, type WikiSourceKind } from './wikiSourceKindOf'

/** Why an extension of the Wiki's source names no source after all: the file is gone, or the path holds a folder, a pipe or a device (`ENOTREG`, the answer of {@link openWithoutFollowing} on Windows). */
const NO_SOURCE_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTREG'])

/** How much of a file one read asks for: most sources need one. */
const READ_CHUNK_BYTES = 65_536

/**
 * Tells whether an added file is source the Wiki would have to index, by its real place and its text.
 *
 * Why: the freshness check sees only paths, and a link out of the project, a link to a hidden or excluded file, a submodule folder named `llama.cpp`, a binary with a code extension, a package that Composer installed, a file that says it was generated or a `LICENSE` is no source the Wiki lacks, so counting one would keep the Wiki outdated for good.
 * Called by {@link inspectDeepWikiFreshness} for each added path and by the reader's file watch for a changed file without an extension.
 *
 * @param projectRoot - Canonical opened folder.
 * @param path - Project-relative path that {@link isWikiSourceCandidate} let through.
 * @param excludedPaths - The manifest's exclusions, asked again for the place a link leads to.
 * @param sourceExtensions - The extensions of this Wiki's source ({@link wikiSourceExtensionsOf}).
 * @returns
 * - `true` for a text file with one of these extensions, and for a script without one
 * - `true` also for a file with one of these extensions that cannot be opened: it is there, and the check must not call the Wiki current
 * - `false` for everything else, a file that is gone included
 * @example
 * await isAddedWikiSource('/repo', 'app/Door.swift', [], extensions)    // => true
 * await isAddedWikiSource('/repo', 'scripts/new-check', [], extensions) // => true for a `#!` script
 * await isAddedWikiSource('/repo', 'LICENSE', [], extensions)           // => false
 */
export async function isAddedWikiSource(
  projectRoot: string,
  path: string,
  excludedPaths: readonly string[],
  sourceExtensions: ReadonlySet<string>,
): Promise<boolean> {
  const kindOf = (sourcePath: string): WikiSourceKind =>
    wikiSourceKindOf(sourcePath, sourceExtensions)
  try {
    const place = await wikiSourceAt(projectRoot, path, kindOf)
    if (!place || place.kind === 'excluded') return false
    if (
      excludedPaths.some((entry) => matchesWikiExclusion(place.realPath, entry))
    )
      return false
    if (await isComposerPackage(projectRoot, place.realPath)) return false
    const file = await openWithoutFollowing(place.filePath)
    try {
      if (!(await file.stat()).isFile()) return false
      // A database without an extension is written all day: its first bytes settle it, before the rest is read.
      if (place.kind === 'needs-first-line' && !(await beginsAsScript(file)))
        return false
      const text = await sourceTextOf(file)
      return text !== undefined && generatedMarkLineOf(text) === undefined
    } finally {
      await file.close()
    }
  } catch (error) {
    return (
      kindOf(path) === 'source' && !NO_SOURCE_CODES.has(systemErrorCode(error))
    )
  }
}

/** Tells whether a file lies in the `vendor` folder beside a `composer.json`. Called by {@link isAddedWikiSource}. @example await isComposerPackage('/repo', 'vendor/acme/Door.php') // => true beside /repo/composer.json */
async function isComposerPackage(
  projectRoot: string,
  path: string,
): Promise<boolean> {
  for (const folder of foldersWithVendor(path))
    if (await isFile(join(projectRoot, folder, 'composer.json'))) return true
  return false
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
