import { homedir } from 'node:os'

import {
  antigravityFileText,
  antigravityMemberText,
  antigravityServersMemberText,
  readAntigravityConfig,
  readAntigravityEntryRecord,
  type AntigravityConfigReading,
  type AntigravityEntrySpec,
} from '../antigravityMcpEntry'
import { ANTIGRAVITY_MCP_CONFIG_LABEL } from '../constants'

import { thrownMessage } from './thrownMessage'

/**
 * What Copy Entry does for one press.
 * - `text` is the text for the clipboard, with `notice` an information sentence that says the file changed since the notice and names what was copied and where it goes (`undefined` when the text is the one the notice prepared).
 * - `text` is `undefined` when nothing is copied, with `notice` the sentence that says why.
 */
export type EntryToCopy =
  | { text: string; notice: string | undefined }
  | { text: undefined; notice: string }

/** What Copy Entry says when the file holds a `codebook` server now: pasting the member again would write a second `codebook` key. */
const ENTRY_STANDS_SENTENCE = `Copy Entry copied nothing: ${ANTIGRAVITY_MCP_CONFIG_LABEL} holds a codebook server now. Choose Check Again to look at it.`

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
 * @param input.homeRoot - The home folder whose `.gemini/config/mcp_config.json` is read; the user's home when left out, a temporary one in tests.
 * @returns See {@link EntryToCopy}; nothing is copied when the config cannot be read (its refusal sentence) or when the file holds a `codebook` server now. Without Codebook's record of the entry (another window removed the setup meanwhile) the entry to look for is unknown, so the prepared text is copied as the notice showed it.
 * @example await readAntigravityEntryToCopy({ storageRoot: '/storage', preparedText: '{…}' }) // => { text: '"codebook": {…}', notice: '~/.gemini/config/mcp_config.json changed since this notice, so Copy Entry copied the "codebook" member: …' }
 */
export async function readAntigravityEntryToCopy(input: {
  storageRoot: string
  preparedText: string
  homeRoot?: string
}): Promise<EntryToCopy> {
  let spec: AntigravityEntrySpec
  let reading: AntigravityConfigReading
  try {
    const record = await readAntigravityEntryRecord(input.storageRoot)
    if (record === undefined)
      return { text: input.preparedText, notice: undefined }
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
  return {
    text,
    notice:
      text === input.preparedText
        ? undefined
        : describeChangedLayout(reading.layout),
  }
}
