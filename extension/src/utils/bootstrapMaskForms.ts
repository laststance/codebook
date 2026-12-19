import { realpathSync } from 'node:fs'
import { relative } from 'node:path'
import { pathToFileURL } from 'node:url'

import { expandLearnerSecretForms } from './expandLearnerSecretForms'

/** Adds `/private/var` <-> `/var` and `/private/tmp` <-> `/tmp` macOS symlink aliases for one path. */
function macOsSymlinkAliases(filePath: string): string[] {
  const aliases = [filePath]
  if (filePath.startsWith('/private/tmp/'))
    aliases.push(filePath.slice('/private'.length))
  else if (filePath.startsWith('/tmp/')) aliases.push(`/private${filePath}`)
  if (filePath.startsWith('/private/var/'))
    aliases.push(filePath.slice('/private'.length))
  else if (filePath.startsWith('/var/')) aliases.push(`/private${filePath}`)
  return aliases
}

/** Lowercases percent-escape sequences (`%E6` -> `%e6`) in a URL/path string so lowercase encodings are also masked. */
function lowercasePercentEscapes(value: string): string {
  return value.replace(/%[0-9A-F]{2}/g, (match) => match.toLowerCase())
}

/** Bare private-root placeholders that must never be added as secret mask values. */
const BARE_ROOT_PLACEHOLDERS = new Set([
  '<workspace>',
  '~',
  '<path>',
  '<storage>',
])

/** Resolves raw and `realpathSync` macOS alias variants for one bootstrap path. */
function collectBootstrapBasePaths(bootstrapPath: string): Set<string> {
  const basePaths = new Set<string>(macOsSymlinkAliases(bootstrapPath))
  try {
    for (const alias of macOsSymlinkAliases(realpathSync(bootstrapPath)))
      basePaths.add(alias)
  } catch {
    // Non-existent synthetic path in unit tests keeps its literal path and URL spellings.
  }
  return basePaths
}

/** Appends root-hidden variants (such as `~/.vscode/...`) to `addForm` while excluding bare placeholders. */
function addRootHiddenForms(
  rawForms: ReadonlySet<string>,
  hideRoots: (text: string) => string,
  addForm: (value: string) => void,
): void {
  for (const candidate of [...rawForms]) {
    const hidden = hideRoots(candidate)
    if (
      hidden !== candidate &&
      hidden.length > 0 &&
      !BARE_ROOT_PLACEHOLDERS.has(hidden)
    )
      addForm(hidden)
  }
}

/**
 * Expands an extension bootstrap file path into every surface spelling Bun or stack formatters can emit: raw path, `realpathSync` target, macOS `/private/{tmp,var}` aliases, `file://` URL and `.pathname` (upper and lower percent-escapes), relative paths from `workspace` and `packageRoot`, optional root-hidden forms (`~/.vscode/...`), and JSON/URL/HTML escaped forms.
 * Called by `launchNodeServer` (streaming `fixedValues`) and `OwnedNodeScriptRun` (synchronous fixed-value masking) so bootstrap paths never leak across output, captures, views, events, or errors without turning on 1-second CLI-arg buffering when `args` is empty.
 *
 * @param bootstrapPath - Absolute path to Codebook's bootstrap file.
 * @param workspace - Repository root path.
 * @param packageRoot - Optional package folder path.
 * @param hideRoots - Optional root-hiding transform applied before structured text masking so root-hidden bootstrap paths (`~/...`) are masked too.
 * @returns Deduplicated non-empty mask strings.
 * @example
 * ```ts
 * bootstrapMaskForms('/ext/dist/bunScriptBootstrap.mjs', '/repo', '/repo/app')
 * ```
 */
export function bootstrapMaskForms(
  bootstrapPath: string,
  workspace: string,
  packageRoot?: string,
  hideRoots?: (text: string) => string,
): string[] {
  const basePaths = collectBootstrapBasePaths(bootstrapPath)
  const rawForms = new Set<string>()
  const addForm = (value: string): void => {
    if (value.length === 0) return
    rawForms.add(value)
    const lower = lowercasePercentEscapes(value)
    if (lower !== value) rawForms.add(lower)
  }
  const anchors = [workspace, ...(packageRoot ? [packageRoot] : [])]
  for (const candidate of basePaths) {
    addForm(candidate)
    const url = pathToFileURL(candidate)
    addForm(url.href)
    addForm(url.pathname)
    for (const anchor of anchors) {
      const rel = relative(anchor, candidate)
      if (rel.length > 0 && rel !== '.') addForm(rel)
    }
  }
  if (hideRoots) addRootHiddenForms(rawForms, hideRoots, addForm)
  return [...expandLearnerSecretForms(rawForms, true)]
}
