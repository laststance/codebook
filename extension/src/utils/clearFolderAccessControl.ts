import { resolve } from 'node:path'

import {
  ACCESS_CONTROL_QUERY_OPTIONS,
  carriesAccessControlEntries,
  type AccessControlFolder,
  type AccessControlInputs,
} from './carriesAccessControlEntries'
import { runBoundedQuery } from './runBoundedQuery'
import { thrownMessage } from './thrownMessage'

/**
 * Words the refusal of a folder whose macOS access control entries are still there after Codebook tried to remove them; called by {@link clearFolderAccessControl}.
 * @param folder - The folder the refusal names.
 * @param step - What went wrong, as the sentence's middle part words it.
 * @param cause - What the removal threw, when it threw.
 * @returns The error with one sentence that names the folder, the step and the way out.
 * @example removalRefusal({ subject: 'Agent folder', directory: '/storage/agent' }, '/bin/chmod -h -N left them in place')
 */
const removalRefusal = (
  folder: AccessControlFolder,
  step: string,
  cause?: unknown,
): Error =>
  new Error(
    `${folder.subject} keeps macOS access control entries that Codebook could not remove: ${folder.directory}. ${step}. Remove them with chmod -N on that folder in a terminal, then try again.`,
    { cause },
  )

/**
 * Removes the macOS access control entries of a private folder of Codebook, which its owner-only mode does not cover: an entry such as an inherited `everyone allow add_file,delete_child` still lets another account add, remove or replace files in a folder of mode 0o700, so it could replace a file after every identity check passed.
 * Called by {@link makePrivateAgentFolder} right after it limited the folder through its opened handle, for the agent folder and for the launcher's folder; off macOS it does nothing ({@link carriesAccessControlEntries} says why Linux and Windows need nothing).
 * Both programs go by the folder's path, so the path's own entry must be the limited folder right before the read, right before the removal and right after it (`assertFolderStands`); `chmod -h` changes a link that took the path itself, never the folder it leads to, and `ls -ld` reads a link itself. A removal is read back: entries that are still there refuse the folder, as a failed removal does.
 * @param folder - The folder ({@link AccessControlFolder}); its path is absolute, so it never reads as an option of `chmod`.
 * @param assertFolderStands - Throws when the path's own entry is no longer the limited folder.
 * @param inputs - The system and the runner ({@link AccessControlInputs}).
 * @returns `true` when the folder carried entries, which are gone now; `false` off macOS or for a folder that carried none.
 * @throws The refusal of {@link carriesAccessControlEntries} when the entries cannot be read; one sentence that names the folder and the removal when `/bin/chmod -h -N` fails or leaves entries in place; what `assertFolderStands` throws.
 * @example
 * await clearFolderAccessControl({ subject: 'Agent folder', directory: '/storage/agent' }, () => assertFolderEntryStands('/storage/agent', limited, wording))
 * // => true after it removed ` 0: group:everyone allow add_file`, false for a folder that carried none
 */
export async function clearFolderAccessControl(
  folder: AccessControlFolder,
  assertFolderStands: () => Promise<void>,
  inputs: AccessControlInputs = {},
): Promise<boolean> {
  if ((inputs.platform ?? process.platform) !== 'darwin') return false
  await assertFolderStands()
  if (!(await carriesAccessControlEntries([folder.directory], folder, inputs)))
    return false
  await assertFolderStands()
  try {
    // BSD `chmod -N` reads a `--` as a file, so none is given; the path is absolute.
    await (inputs.run ?? runBoundedQuery)(
      '/bin/chmod',
      ['-h', '-N', resolve(folder.directory)],
      ACCESS_CONTROL_QUERY_OPTIONS,
    )
  } catch (error) {
    throw removalRefusal(
      folder,
      `/bin/chmod -h -N failed: ${thrownMessage(error).replace(/\s+/g, ' ').trim()}`,
      error,
    )
  }
  await assertFolderStands()
  // Fail closed: a removal that answered well but left an entry leaves the folder open to another account.
  if (await carriesAccessControlEntries([folder.directory], folder, inputs))
    throw removalRefusal(folder, '/bin/chmod -h -N left them in place')
  return true
}
