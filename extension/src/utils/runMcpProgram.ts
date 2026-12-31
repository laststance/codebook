import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { z } from 'zod'

const executeFile = promisify(execFile)

/** The fields of the error `execFile` throws when a command exits non-zero, was killed or never started. */
const execFailureSchema = z.object({
  code: z.number(),
  killed: z.literal(false).optional(),
  stdout: z.string().default(''),
})

/**
 * Runs one command of a chat's own program for its MCP entries, bounded in time, and tells a command that answered from one that did not.
 * Called by the entry of the Claude Code extension (`claude mcp add`) and by the entry of the Codex extension (`codex mcp add`, `get` and `remove`). What the program wrote to stderr is dropped here: for a configuration file it cannot read, Codex prints the line of the file, which can hold a credential.
 * @param program - The chat's program.
 * @param args - Its arguments.
 * @param options - The folder the command runs in, the longest it may run and its environment.
 * @returns The command's stdout, and `failed` for an exit code other than 0. The caller decides what a failure means: a program can exit 0 without having done anything.
 * @throws When the command never started, ran out of time or was ended by a signal; the error's own text can carry the program's output, so a caller words a sentence of its own.
 * @example await runMcpProgram('/ext/codex', ['mcp', 'remove', 'codebook'], { cwd: '/home/me', timeoutMs: 30_000, env: process.env }) // => { stdout: "Removed global MCP server 'codebook'.\n", failed: false }
 */
export async function runMcpProgram(
  program: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<{ stdout: string; failed: boolean }> {
  try {
    const { stdout } = await executeFile(program, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: options.env,
    })
    return { stdout, failed: false }
  } catch (error) {
    // A command that ran and exited non-zero still answered; one that never started (a code that is a word) or was killed did not.
    const answered = execFailureSchema.safeParse(error)
    if (!answered.success) throw error
    return { stdout: answered.data.stdout, failed: true }
  }
}
