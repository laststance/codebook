import { extname } from 'node:path'

/** The extensions of a Bash file. */
const shellExtensions: ReadonlySet<string> = new Set(['.sh', '.bash'])
/** A `#!` line that names Bash, or the `# shellcheck shell=bash` line a sourced file carries in its place. */
const BASH_FIRST_LINE =
  /^#!\s*\S*\/(?:env\s+(?:-S\s+)?)?bash(?:\s|$)|^#\s*shellcheck\s+shell=bash\b/

/**
 * Says from its path alone whether a file is Bash: `yes` by its extension, `unknown` for one without an extension, whose first line tells.
 * Called by {@link isShellSource} and by {@link BashBreakpoints}.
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
 * Called by {@link planBashScriptExecution} for each stop's file.
 *
 * @param path - A repository path.
 * @param text - The file's text.
 * @returns `true` for a Bash file.
 * @example isShellSource('scripts/check', '#!/usr/bin/env bash\n') // => true
 * @example isShellSource('LICENSE', 'MIT License\n') // => false
 */
export function isShellSource(path: string, text: string): boolean {
  const kind = shellKindOfPath(path)
  return kind === 'unknown' ? BASH_FIRST_LINE.test(text) : kind === 'yes'
}
