import { homedir } from 'node:os'

import {
  antigravityEntryOneLine,
  antigravityFileText,
  antigravityMemberText,
  antigravityServersMemberText,
  readAntigravityConfig,
  readAntigravityEntryRecord,
  type AntigravityConfigReading,
  type AntigravityEntrySpec,
} from '../antigravityMcpEntry'
import { ANTIGRAVITY_MCP_CONFIG_LABEL } from '../constants'

import { SET_UP_AI_CHAT_COMMAND } from './startOverBy'
import { thrownMessage } from './thrownMessage'

/**
 * What Copy Entry does for one press.
 * - `text` is the text for the clipboard, with `notice` an information sentence that says the file changed since the notice and names what was copied and where it goes, and `message` the words the paste notice then carries for the layout that was copied (both `undefined` when the text is the one the notice prepared).
 * - `text` is `undefined` when nothing is copied, with `notice` the sentence that says why.
 */
export type EntryToCopy =
  | { text: string; notice: string | undefined; message?: string }
  | { text: undefined; notice: string }

/** What Copy Entry says when the file holds a `codebook` server now: pasting the member again would write a second `codebook` key. */
const ENTRY_STANDS_SENTENCE = `Copy Entry copied nothing: ${ANTIGRAVITY_MCP_CONFIG_LABEL} holds a codebook server now. Choose Check Again to look at it.`

/** What Copy Entry says when Codebook's record of the entry is gone (another window removed the setup): the file may hold servers added since, and the text prepared at the notice would erase them. */
const SETUP_REMOVED_SENTENCE = `Copy Entry copied nothing because Codebook's Antigravity setup was removed since this notice; run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What Copy Entry says when the editor holds edits of the file that are not saved: the text for the saved file would not fit the text the learner is editing. */
const UNSAVED_EDITS_SENTENCE = `Copy Entry copied nothing because ${ANTIGRAVITY_MCP_CONFIG_LABEL} has unsaved edits in the editor; save the file first, then press Copy Entry again.`

/**
 * Words what was copied and where it goes, for a file whose layout is not the one the notice named.
 * @param layout - Which paste the file needs now.
 * @returns The information sentence.
 * @example describeChangedLayout('servers') // => '~/.gemini/config/mcp_config.json changed since this notice, so Copy Entry copied the "codebook" member: add it inside mcpServers there, beside the servers the file holds now.'
 */
function describeChangedLayout(
  layout: AntigravityConfigReading['layout'],
): string {
  const lead = `${ANTIGRAVITY_MCP_CONFIG_LABEL} changed since this notice, so Copy Entry copied`
  if (layout === 'servers')
    return `${lead} the "codebook" member: add it inside mcpServers there, beside the servers the file holds now.`
  if (layout === 'other-settings')
    return `${lead} the "mcpServers" member: add it at the top level of the file, beside your other settings.`
  return `${lead} the whole file: put it in ${ANTIGRAVITY_MCP_CONFIG_LABEL}, which holds nothing now.`
}

/**
 * Words what the paste notice says once Copy Entry copied the text of a layout the notice did not describe: what to put where, and the next step, as the setup words them when it looks at the file.
 * @param layout - Which paste the file needs now.
 * @param spec - The entry Codebook asks for.
 * @returns The sentence, built with {@link antigravityEntryOneLine} as the setup builds its own.
 * @example describeWaitingAfterChange('servers', spec) // => 'To connect the Agent panel, add this member inside mcpServers in ~/.gemini/config/mcp_config.json, beside the servers the file holds now: "codebook": {…}. Copy Entry copies the member. Save the file, then choose Check Again.'
 */
function describeWaitingAfterChange(
  layout: AntigravityConfigReading['layout'],
  spec: AntigravityEntrySpec,
): string {
  const oneLine = antigravityEntryOneLine(spec, layout)
  const closing = 'Save the file, then choose Check Again.'
  if (layout === 'servers')
    return `To connect the Agent panel, add this member inside mcpServers in ${ANTIGRAVITY_MCP_CONFIG_LABEL}, beside the servers the file holds now: ${oneLine}. Copy Entry copies the member. ${closing}`
  if (layout === 'other-settings')
    return `To connect the Agent panel, add this member at the top level of ${ANTIGRAVITY_MCP_CONFIG_LABEL}, beside your other settings: ${oneLine}. Copy Entry copies the member. ${closing}`
  return `To connect the Agent panel, put this in ${ANTIGRAVITY_MCP_CONFIG_LABEL}, which holds nothing now: ${oneLine}. Copy Entry copies the whole file. ${closing}`
}

/**
 * Chooses the text a layout needs, as {@link describeWaiting} of the setup does when it looks at the file.
 * @param layout - Which paste the file needs.
 * @param spec - The entry Codebook asks for.
 * @returns The whole file for a missing or empty one, the `mcpServers` member for a file of other settings, else the `codebook` member.
 * @example textForLayout('empty', spec) // => '{\n  "mcpServers": {…'
 */
function textForLayout(
  layout: AntigravityConfigReading['layout'],
  spec: AntigravityEntrySpec,
): string {
  if (layout === 'servers') return antigravityMemberText(spec)
  if (layout === 'other-settings') return antigravityServersMemberText(spec)
  return antigravityFileText(spec)
}

/**
 * Decides what **Copy Entry** copies at the moment the learner presses it, from the file as it is then and not as it was when the notice was prepared.
 * Called by the paste route of the Antigravity setup on every Copy Entry press. Another window or tool can add a server to the learner's `mcp_config.json` while the notice stays open, and the whole file prepared for an empty config would erase it when pasted; so the config is read again, with the entry Codebook's record holds, and the text for its present layout is copied. The file is only read, never written.
 * @param input.storageRoot - Codebook's private storage, which holds the record of the entry.
 * @param input.preparedText - What the notice prepared when the setup looked at the file.
 * @param input.hasUnsavedEdits - Says whether the editor holds edits of the config that are not saved; this reads only the saved file.
 * @param input.homeRoot - The home folder whose `.gemini/config/mcp_config.json` is read; the user's home when left out, a temporary one in tests.
 * @returns See {@link EntryToCopy}; nothing is copied when the config cannot be read (its refusal sentence), when the file holds a `codebook` server now, when the editor holds unsaved edits of it, or without Codebook's record of the entry (another window removed the setup meanwhile): the entry to look for is unknown, and the text prepared for the file at the notice could erase servers added since.
 * @example await readAntigravityEntryToCopy({ storageRoot: '/storage', preparedText: '{…}', hasUnsavedEdits: () => false }) // => { text: '"codebook": {…}', notice: '~/.gemini/config/mcp_config.json changed since this notice, so Copy Entry copied the "codebook" member: …', message: 'To connect the Agent panel, add this member inside mcpServers in …' }
 */
export async function readAntigravityEntryToCopy(input: {
  storageRoot: string
  preparedText: string
  hasUnsavedEdits: () => boolean
  homeRoot?: string
}): Promise<EntryToCopy> {
  let spec: AntigravityEntrySpec
  let reading: AntigravityConfigReading
  try {
    const record = await readAntigravityEntryRecord(input.storageRoot)
    if (record === undefined)
      return { text: undefined, notice: SETUP_REMOVED_SENTENCE }
    // Before the file is read: the saved file may be what the unsaved edit is fixing.
    if (input.hasUnsavedEdits())
      return { text: undefined, notice: UNSAVED_EDITS_SENTENCE }
    spec = { command: record.command, args: record.args }
    // The second look of the setup names its refusals: the skill and the launcher are placed already.
    reading = await readAntigravityConfig(
      input.homeRoot ?? homedir(),
      spec,
      'setup-placed',
    )
  } catch (error) {
    return { text: undefined, notice: thrownMessage(error) }
  }
  if (reading.entry !== 'missing')
    return { text: undefined, notice: ENTRY_STANDS_SENTENCE }
  const text = textForLayout(reading.layout, spec)
  if (text === input.preparedText) return { text, notice: undefined }
  return {
    text,
    notice: describeChangedLayout(reading.layout),
    message: describeWaitingAfterChange(reading.layout, spec),
  }
}
