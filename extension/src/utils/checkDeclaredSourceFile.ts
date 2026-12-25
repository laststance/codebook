import { readFile } from 'node:fs/promises'

import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'

import type { CheckedRustStop } from './planRustTestExecution'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'

/** Builds the profile's own refusal of a declared file, before anything of the repository ran. */
export type SourceRefusal = (
  message: string,
  details: Record<string, unknown>,
) => StudyError

/**
 * Verifies that a declared file resolves inside the repository and, where the declaration has its hash, still holds the bytes the article cites.
 * Called by {@link planRustTestExecution}, {@link planSwiftTestExecution} and {@link checkDeclaredStops} for the test file, the command and every stop's file.
 * @param workspaceRoot - The canonical repository root.
 * @param declared - The declared path and its SHA-256; a command has none, since `codebook_source` reads no script without an extension.
 * @param label - How the refusal names the file (`Stop 0 source`).
 * @param refuse - Builds the profile's refusal.
 * @returns The declared path, the real one and the hash.
 * @throws What `refuse` builds for a file that is missing, outside the repository or unreadable; `SOURCE_CHANGED` for other bytes.
 * @example await checkDeclaredSourceFile('/repo', { path: 'src/lib.rs', hash }, 'Test file', refuse) // => { declaredPath: 'src/lib.rs', realPath: '/repo/src/lib.rs', hash }
 */
export async function checkDeclaredSourceFile(
  workspaceRoot: string,
  declared: { path: string; hash?: string },
  label: string,
  refuse: SourceRefusal,
): Promise<{ declaredPath: string; realPath: string; hash: string }> {
  const declaredPath = declared.path
  const realPath = await resolveOwnedRepositoryFile(workspaceRoot, declaredPath)
  if (!realPath)
    throw refuse(
      `${label} "${declaredPath}" does not resolve inside the opened repository.`,
      { path: declaredPath },
    )
  const bytes = await readFile(realPath).catch(() => undefined)
  if (!bytes)
    throw refuse(`${label} "${declaredPath}" could not be read.`, {
      path: declaredPath,
    })
  const actualHash = sha256(bytes)
  if (declared.hash !== undefined && actualHash !== declared.hash)
    throw new StudyError(
      'SOURCE_CHANGED',
      `${label} "${declaredPath}" has SHA-256 ${actualHash}, not declared ${declared.hash}.`,
      undefined,
      undefined,
      undefined,
      { path: declaredPath },
    )
  return { declaredPath, realPath, hash: actualHash }
}

/**
 * Refuses a declaration with two stops on one line of one file, judged by canonical path, so two spellings of a file meet the same check: a line binds one breakpoint, so the second stop would take the first one's pause and leave it listed as never reached.
 * Called by {@link planRustTestExecution} and {@link checkDeclaredStops} once every stop's real path is known, before anything runs.
 * @param stops - The checked stops, in declared order.
 * @param refuse - Builds the profile's refusal.
 * @throws What `refuse` builds, naming both stops by index and their line.
 * @example assertOneStopPerLine([stopAt('src/lib.rs', 18, 0), stopAt('src/lib.rs', 18, 1)], refuse) // throws 'Stops 0 and 1 both pause at line 18 of "src/lib.rs". A line holds one stop: …'
 */
export function assertOneStopPerLine(
  stops: readonly CheckedRustStop[],
  refuse: SourceRefusal,
): void {
  const firstStopByLine = new Map<string, CheckedRustStop>()
  for (const stop of stops) {
    const lineKey = `${stop.line}:${stop.realPath}`
    const earlier = firstStopByLine.get(lineKey)
    if (earlier)
      throw refuse(
        `Stops ${earlier.index} and ${stop.index} both pause at line ${stop.line} of "${stop.declaredPath}". A line holds one stop: declare the line once and put the inspections of both stops in that stop. Nothing was built or run.`,
        { path: stop.declaredPath, line: stop.line },
      )
    firstStopByLine.set(lineKey, stop)
  }
}
