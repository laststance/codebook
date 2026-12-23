/**
 * Tells whether a file's first line marks a script: a `#!` line, or the `# shellcheck shell=` line that a sourced shell file carries in its place.
 * Why: a script without an extension (`scripts/dw`) cannot be told from a `LICENSE` by its path.
 * Called for a file {@link wikiSourceKindOf} leaves undecided: by the question path with the text it read, and by {@link isAddedWikiSource} for the freshness check.
 * @param firstLine - The file's first line; a carriage return at its end is allowed.
 * @returns `true` for a script.
 * @example
 * isScriptFirstLine('#!/bin/bash')               // => true
 * isScriptFirstLine('# shellcheck shell=bash')   // => true
 * isScriptFirstLine('MIT License')               // => false
 */
export function isScriptFirstLine(firstLine: string): boolean {
  return /^#!|^#\s*shellcheck\s+shell=/.test(firstLine)
}
