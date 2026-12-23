/**
 * Tells whether a file's first line marks a script: a `#!` line, or the `# shellcheck shell=` line that a sourced shell file carries in its place.
 * Why: a script without an extension (`scripts/dw`) cannot be told from a `LICENSE` by its path. The pattern never crosses a line end, a lone carriage return included, so a second line decides nothing; the bundled renderer holds the same one (`SCRIPT_FIRST_LINE`), which a test compares.
 * Called for a file {@link wikiSourceKindOf} leaves undecided: by the question path with the text it read, and by {@link isAddedWikiSource} for the freshness check.
 * @param firstLine - The file's first line; a carriage return at its end is allowed.
 * @returns `true` for a script.
 * @example
 * isScriptFirstLine('#!/bin/bash')               // => true
 * isScriptFirstLine('# shellcheck shell=bash')   // => true
 * isScriptFirstLine('MIT License')               // => false
 */
export function isScriptFirstLine(firstLine: string): boolean {
  return /^#!|^#[ \t]*shellcheck[ \t]+shell=/.test(firstLine)
}
