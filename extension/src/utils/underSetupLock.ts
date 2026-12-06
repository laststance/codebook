import { StorageLockHeldError } from './storageLockHeldError'
import { withStorageLock } from './withStorageLock'

/**
 * Runs a whole setup or a whole removal of one editor under the one lock of its setup folder, so another window's setup or removal never changes the skill, the launcher or the entry's record between two steps of this one.
 * Called by the Claude Code setup and by the Antigravity setup. The steps inside take no lock of this folder again (a second hold of one lock waits for the first). Another window's hold is told as one sentence.
 * @param folder - The folder of the editor's setup in Codebook's private storage.
 * @param busySentence - What the learner reads while another window holds the lock.
 * @param operation - The setup's or the removal's steps.
 * @returns What the operation returned.
 * @throws `busySentence` as an error while another window holds the lock; what the operation throws.
 * @example await underSetupLock('/storage/antigravity-mcp', 'Another Codebook window is changing the setup.', () => removeUnderLock(input))
 */
export async function underSetupLock<Value>(
  folder: string,
  busySentence: string,
  operation: () => Promise<Value>,
): Promise<Value> {
  try {
    return await withStorageLock(folder, operation)
  } catch (error) {
    if (error instanceof StorageLockHeldError) throw new Error(busySentence)
    throw error
  }
}
