import type { SkillDeploymentOptions } from './skillHost'

/** What an LLM Wiki request gives the skill step of its chat. */
export interface SkillStepInput {
  /** The install folder of Codebook, which holds the bundled skill. */
  extensionPath: string
  /** Codebook's private storage, which holds the skill's receipt and the lock of the chat's setup. */
  storageRoot: string
  /** The home folder; tests pass a temporary one. */
  homeRoot?: string
  /** The operating system; tests pass their own. */
  platform?: NodeJS.Platform
  /** Opt-in flag from `codebook.skill.allowHomeDirectorySymlinks`. */
  allowHomeDirectorySymlinks?: boolean
  /** Whether the request was stopped or ran out of time; asked before each write, so such a request places nothing. */
  isAborted: () => boolean
}

/** One command of the skill deployment for a chat. */
type SkillCommand = (
  extensionPath: string,
  storageRoot: string,
  homeRoot?: string,
  options?: SkillDeploymentOptions,
) => Promise<unknown>

/** What differs between the chats whose skill step this is. */
interface SkillStepOfChat {
  /** The chat, as the sentence of a stopped step names it. */
  chat: string
  /** What the learner reads on Windows, where the chat has no setup. */
  windowsSentence: string
  /** Runs a step under the lock of the chat's setup. */
  underLock: (
    storageRoot: string,
    step: () => Promise<unknown>,
  ) => Promise<unknown>
  /** Checks the placed skill and brings an outdated one to this installation. */
  verify: SkillCommand
  /** Installs the skill, or refuses with the sentence for one the learner owns or edited. */
  deploy: SkillCommand
}

/**
 * Readies one chat's managed skill for an LLM Wiki request and places nothing for a request that was stopped. Nothing else of the chat's setup runs, because the Wiki needs no runtime connection and no external Node.js.
 * Called by {@link ensureClaudeWikiSkill} and {@link ensureCodexWikiSkill}, in the step order of their setup.
 * @param input - See {@link SkillStepInput}.
 * @param step - See {@link SkillStepOfChat}.
 * @returns Once the skill of this installation (or of a newer window) stands.
 * @throws On Windows, for a request that was stopped, and what the lock and the deployment refuse.
 * @example await readyManagedSkill(input, { chat: 'Codex', windowsSentence, underLock: codexSetupLock, verify: verifyManagedCodexSkill, deploy: deployCodexSkill })
 */
export async function readyManagedSkill(
  input: SkillStepInput,
  step: SkillStepOfChat,
): Promise<void> {
  const refuseWhenAborted = (): void => {
    if (input.isAborted()) throw new Error(`${step.chat} skill step aborted.`)
  }
  const run = (command: SkillCommand): Promise<unknown> =>
    command(input.extensionPath, input.storageRoot, input.homeRoot, {
      allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks,
    })
  if ((input.platform ?? process.platform) === 'win32')
    throw new Error(step.windowsSentence)
  refuseWhenAborted()
  await step.underLock(input.storageRoot, async () => {
    // Asked again under the lock: the check itself brings an outdated skill to this version, and a request stopped while the lock waited changes nothing.
    refuseWhenAborted()
    await run(step.verify).catch(async (verifyError: unknown) => {
      if (input.isAborted()) throw verifyError
      // A missing or outdated skill is deployed; one the learner owns or edited refuses with the deployment's own sentence.
      await run(step.deploy)
    })
  })
}
