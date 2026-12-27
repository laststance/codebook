import { extname } from 'node:path'

import {
  BASH_SCRIPT_SOURCE_LIMIT_BYTES,
  REPOSITORY_SOURCE_LIMIT_BYTES,
} from '../constants'

/** The extensions of a shell file, as the repository help lists them. */
export const SHELL_SOURCE_EXTENSIONS = ['.sh', '.bash'] as const
const shellExtensions: ReadonlySet<string> = new Set(SHELL_SOURCE_EXTENSIONS)
/** A `#!` line that names Bash, or the `# shellcheck shell=bash` line a sourced file carries in its place. */
const BASH_FIRST_LINE =
  /^#!\s*\S*\/(?:env\s+(?:-S\s+)?)?bash(?:\s|$)|^#\s*shellcheck\s+shell=bash\b/

/**
 * Says from its path alone whether a file is Bash: `yes` by its extension, `unknown` for one without an extension, whose first line tells.
 * Called by {@link sourceExclusion}'s callers for the source catalog and by {@link isShellSource}.
 * @param path - A repository path.
 * @returns `no` for every other extension.
 * @example shellKindOfPath('scripts/check') // => 'unknown'
 */
export function shellKindOfPath(path: string): 'yes' | 'no' | 'unknown' {
  const extension = extname(path).toLowerCase()
  if (extension === '') return 'unknown'
  return shellExtensions.has(extension) ? 'yes' : 'no'
}

/**
 * Tells whether a file is Bash, by its extension or its first line.
 *
 * Why it exists: a repository's commands often have no extension (`scripts/check`), and a `LICENSE` has none either.
 * Called by {@link RepositorySourceService} for the source catalog and by {@link planBashScriptExecution} for each stop's file.
 *
 * @param path - A repository path.
 * @param text - The file's text, or its beginning.
 * @returns `true` for a Bash file.
 * @example isShellSource('scripts/check', '#!/usr/bin/env bash\n') // => true
 * @example isShellSource('LICENSE', 'MIT License\n') // => false
 */
export function isShellSource(path: string, text: string): boolean {
  const kind = shellKindOfPath(path)
  return kind === 'unknown' ? BASH_FIRST_LINE.test(text) : kind === 'yes'
}

/** The languages that keep many hundred kilobytes in one file, and of which nothing but the text is read: a command in Bash, and a PHP test class with all its cases (480 KB in Laravel). */
const LONG_SOURCE = /\.(?:sh|bash|php)$/i

/**
 * Gives the most bytes a cited file may have: more for Bash and PHP ({@link LONG_SOURCE}); every other language keeps the smaller bound, under which its bundles and maps are checked too.
 * Called wherever a cited source is read or verified: {@link RepositorySourceService}, {@link validateRepositoryBook}, {@link assertCitedSourceStops} and the reader's check of an unsaved document.
 * @param path - The source's path; among cited sources only a Bash file has no extension.
 * @returns The bound in bytes.
 * @example sourceLimitBytesOf('scripts/check') // => 1_048_576
 * @example sourceLimitBytesOf('tests/CartTest.php') // => 1_048_576
 */
export function sourceLimitBytesOf(path: string): number {
  return extname(path) === '' || LONG_SOURCE.test(path)
    ? BASH_SCRIPT_SOURCE_LIMIT_BYTES
    : REPOSITORY_SOURCE_LIMIT_BYTES
}

/** The most bytes of one cited source as the status, the source list and the repository help tell them to a chat: every language that {@link sourceLimitBytesOf} gives more than the ordinary bound has a name of its own here, so no answer forgets one. */
export const NAMED_SOURCE_LIMITS = {
  sourceBytes: REPOSITORY_SOURCE_LIMIT_BYTES,
  bashSourceBytes: sourceLimitBytesOf('run.sh'),
  phpSourceBytes: sourceLimitBytesOf('index.php'),
} as const
