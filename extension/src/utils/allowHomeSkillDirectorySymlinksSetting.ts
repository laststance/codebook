import { ALLOW_HOME_SKILL_DIRECTORY_SYMLINKS_SETTING } from '../constants'

/** Minimal configuration inspection surface matching `vscode.WorkspaceConfiguration.inspect`. */
type InspectableSettingConfiguration = {
  inspect?: (section: string) => { globalValue?: unknown } | undefined
}

/**
 * Reads whether this machine's user settings opt managed skill operations into following verified user-owned ancestor directory symlinks strictly inside `$HOME`.
 *
 * Why it exists: dotfiles managers commonly symlink `~/.config`, `~/.cursor`, `~/.claude`, or `~/.gemini` inside `$HOME` (Issue #460), while workspace settings must never turn symlink following on and VS Code Settings Sync must not carry consent across machines.
 * Called by managed skill entry points in `extension.ts` before setup, reconnect, activation refresh, Wiki-only preparation, or removal.
 *
 * @param configuration - Codebook's configuration handle (`vscode.workspace.getConfiguration?.('codebook')`).
 * @returns
 * - `true`: when the user's machine-local `globalValue` is explicitly `true`
 * - `false`: when unavailable, unset, `false`, or configured only at workspace/folder scope
 * @example
 * ```ts
 * readAllowHomeSkillDirectorySymlinks({ inspect: () => ({ globalValue: true }) }) // => true
 * readAllowHomeSkillDirectorySymlinks(undefined) // => false
 * ```
 */
export function readAllowHomeSkillDirectorySymlinks(
  configuration: InspectableSettingConfiguration | undefined,
): boolean {
  // Only the machine-local user setting counts: workspace/folder overrides and absent host inspection fail closed to false.
  return (
    configuration?.inspect?.(ALLOW_HOME_SKILL_DIRECTORY_SYMLINKS_SETTING)
      ?.globalValue === true
  )
}
