/**
 * What a window load did with an editor's earlier setup: `refreshed` when it was brought to this installation, `none` when there was none or the window does not look, as in a remote window.
 * Made by {@link refreshSetupPieces} when the window loads, or by the editor's own setup where it does not look.
 * @example 'refreshed' // the launcher points at the updated extension's bridge
 */
export type SetupRefreshResult = 'none' | 'refreshed'

/** The three pieces an editor's setup brings to this installation at window load. */
interface SetupPieces {
  /** Points the launcher at this installation's bridge when a launcher stands; `true` when one stood. */
  refreshLauncher: () => Promise<boolean>
  /** Checks that the external Node recorded for the entry can still be started; throws the sentence for a Node that is gone. */
  verifyRecordedNode: () => Promise<void>
  /** Whether the skill's receipt says it is installed, and the check that updates an outdated skill or refuses an edited one; the check runs only while the skill is installed. */
  skill: {
    isInstalled: () => Promise<boolean>
    verify: () => Promise<unknown>
  }
}

/**
 * Brings an earlier setup of one editor to this installation after an extension update, with no program run: the launcher's pointer, the recorded Node, the skill.
 * Called at window load by the Claude Code refresh and the Antigravity refresh. Every piece is tried whatever the others did; the launcher comes first, so a failed skill record never leaves the entry pointing at a deleted bridge. A skill the learner removed with the removal command is never checked again.
 * @param pieces - See {@link SetupPieces}.
 * @returns `'none'` when neither a launcher nor an installed skill stood and no piece failed; `'refreshed'` after the pieces were checked and brought current.
 * @throws The first failure, once every piece was tried.
 * @example await refreshSetupPieces({ refreshLauncher, verifyRecordedNode, skill }) // => 'none' for a storage that never ran the setup
 */
export async function refreshSetupPieces(
  pieces: SetupPieces,
): Promise<SetupRefreshResult> {
  const failures: unknown[] = []
  const collect = (error: unknown): false => {
    failures.push(error)
    return false
  }
  const hadLauncher = await pieces.refreshLauncher().catch(collect)
  await pieces.verifyRecordedNode().catch(collect)
  const hadSkill = await pieces.skill
    .isInstalled()
    .then(async (isInstalled) => {
      if (isInstalled) await pieces.skill.verify()
      return isInstalled
    })
    .catch(collect)
  if (failures.length > 0) throw failures[0]
  return hadLauncher || hadSkill ? 'refreshed' : 'none'
}
