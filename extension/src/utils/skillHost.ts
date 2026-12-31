import { AsyncLocalStorage } from 'node:async_hooks'

/** The editors whose user skill folder Codebook deploys the bundled skill into ({@link runForSkillHost}). */
export type SkillHost = 'cursor' | 'devin' | 'claude' | 'antigravity' | 'codex'

/** What differs between the hosts for the skill deployment: where the skill lives, what is created above it, where its receipts live, and how the sentences name the host. */
type SkillHostDefinition = {
  /** Folders below the home folder that are created when missing, the upper one first; the last is the folder that holds the skill folder. */
  foldersAbove: readonly (readonly string[])[]
  /** The skill folder below the home folder. */
  skillFolder: readonly string[]
  /** The folder in Codebook's private storage that holds the receipt and the records. */
  receiptFolderName: string
  /** The host as every sentence names it. */
  label: string
  /** The removal command's title, which refusals name as the one to run again. */
  removalCommand: string
  /** The other chat of the same editor for which Codebook places a skill, whose folder can be this one through a link of the learner's. */
  neighbour?: SkillHost
}

/** The one table of host differences; Cursor's values are the ones the skill deployment always had. */
const SKILL_HOSTS: Record<SkillHost, SkillHostDefinition> = {
  cursor: {
    foldersAbove: [['.cursor'], ['.cursor', 'skills']],
    skillFolder: ['.cursor', 'skills', 'codebook'],
    receiptFolderName: 'cursor-skill',
    label: 'Cursor',
    removalCommand: 'Codebook: Remove Managed Cursor Skill',
  },
  devin: {
    foldersAbove: [
      ['.config'],
      ['.config', 'devin'],
      ['.config', 'devin', 'skills'],
    ],
    skillFolder: ['.config', 'devin', 'skills', 'codebook'],
    receiptFolderName: 'devin-skill',
    label: 'Devin Desktop',
    removalCommand: 'Codebook: Remove Devin Desktop Setup',
  },
  // The Claude Code extension reads Claude Code's personal skills, which every Claude Code session of the user shares (the CLI included): the first install that places the skill owns it.
  claude: {
    foldersAbove: [['.claude'], ['.claude', 'skills']],
    skillFolder: ['.claude', 'skills', 'codebook'],
    receiptFolderName: 'claude-skill',
    label: 'Claude Code',
    removalCommand: 'Codebook: Remove Managed Claude Code Setup',
    neighbour: 'codex',
  },
  // Antigravity's Agent panel reads `~/.gemini/config/skills`, shared by its App, CLI and IDE; the older `~/.gemini/antigravity/skills` gave no `/codebook` entry in IDE 2.10.0 (Issue 412, experiment E1).
  antigravity: {
    foldersAbove: [
      ['.gemini'],
      ['.gemini', 'config'],
      ['.gemini', 'config', 'skills'],
    ],
    skillFolder: ['.gemini', 'config', 'skills', 'codebook'],
    receiptFolderName: 'antigravity-skill',
    label: 'Antigravity',
    removalCommand: 'Codebook: Remove Antigravity Setup',
  },
  // Codex reads the open skill folder of the home folder, which other agents read too, whatever `CODEX_HOME` says (`ext/skills/src/host_roots.rs`); `$CODEX_HOME/skills` stays the learner's own.
  codex: {
    foldersAbove: [['.agents'], ['.agents', 'skills']],
    skillFolder: ['.agents', 'skills', 'codebook'],
    receiptFolderName: 'codex-skill',
    label: 'Codex',
    removalCommand: 'Codebook: Remove Managed Codex Setup',
    neighbour: 'claude',
  },
}

/** Names a host as every sentence about its managed skill does; for callers outside {@link runForSkillHost}. @example skillHostLabel('devin') // => 'Devin Desktop' */
export const skillHostLabel = (host: SkillHost): string =>
  SKILL_HOSTS[host].label

/** Optional per-call policy flags for managed skill operations ({@link runForSkillHost}). */
export type SkillDeploymentOptions = {
  /** When `true` on macOS/Linux, permits verified user-owned ancestor directory symlinks strictly inside `$HOME` above the managed `codebook` skill folder; defaults to `false`. */
  allowHomeDirectorySymlinks?: boolean
}

type SkillRunContext = {
  host: SkillHost
  allowHomeDirectorySymlinks: boolean
}

const hostOfRun = new AsyncLocalStorage<SkillRunContext>()

/**
 * Runs one skill command for a host, so every path, receipt folder, sentence and ancestor-symlink policy below it reads that call's context; called by the entries of the skill deployment ({@link deployCursorSkill}, {@link deployDevinSkill} and their siblings).
 * @param host - The editor the command is for.
 * @param run - The command's work.
 * @param options - Optional per-call policy flags; defaults to `allowHomeDirectorySymlinks: false`.
 * @returns What `run` returned.
 * @example await runForSkillHost('devin', () => deploySkill('/ext', '/private', '/home', 'setup'), { allowHomeDirectorySymlinks: true })
 */
export function runForSkillHost<Result>(
  host: SkillHost,
  run: () => Promise<Result>,
  options?: SkillDeploymentOptions,
): Promise<Result> {
  return hostOfRun.run(
    {
      host,
      allowHomeDirectorySymlinks: options?.allowHomeDirectorySymlinks === true,
    },
    run,
  )
}

/**
 * Reads the table row of the host the running command is for; Cursor outside {@link runForSkillHost}, so Cursor's callers need no change.
 * @returns The row.
 * @example currentSkillHost().label // => 'Cursor'
 */
export function currentSkillHost(): SkillHostDefinition {
  return SKILL_HOSTS[hostOfRun.getStore()?.host ?? 'cursor']
}

/**
 * Tells whether the active managed skill call opted into following verified user-owned ancestor directory symlinks strictly inside `$HOME`.
 * @returns `true` only inside a {@link runForSkillHost} call passed `{ allowHomeDirectorySymlinks: true }`; `false` otherwise.
 * @example allowHomeSkillDirectorySymlinks() // => false by default
 */
export function allowHomeSkillDirectorySymlinks(): boolean {
  return hostOfRun.getStore()?.allowHomeDirectorySymlinks === true
}
