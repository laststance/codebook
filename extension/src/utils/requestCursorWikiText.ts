import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type * as vscode from 'vscode'

import {
  WIKI_CURSOR_PROMPT_LIMIT_BYTES,
  WIKI_CURSOR_QUESTION_ENGINE_CONFIG,
  WIKI_CURSOR_QUESTION_ENVIRONMENT,
  WIKI_CURSOR_QUESTION_PERMISSIONS,
  WIKI_CURSOR_REQUEST_TIMEOUT_MS,
  WIKI_CURSOR_TERMINATION_GRACE_MS,
} from '../constants'

import { createCursorStreamReader } from './cursorStreamText'
import { resolveCursorAgentExecutable } from './resolveCursorAgentExecutable'

/** Stops an owned Cursor Agent CLI process group when a Wiki request fails or is cancelled. @param child - Owned CLI process group. @example terminateCursorAgentProcess(child) // => sends SIGTERM to the owned group */
export function terminateCursorAgentProcess(
  child: ChildProcessWithoutNullStreams,
): void {
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGTERM')
      return
    } catch {
      /* The process may have exited already. */
    }
  }
  child.kill('SIGTERM')
}

/** Drops what the Cursor Agent CLI prints beside its answer, which may hold private source text or paths, and the error of writing to an agent that ended, which its exit status reports. Called for each agent a Wiki question or a Wiki update starts. @param child - The started CLI. @example ignoreCursorAgentDiagnostics(child) */
export function ignoreCursorAgentDiagnostics(
  child: ChildProcessWithoutNullStreams,
): void {
  child.stderr.on('data', () => {})
  child.stdin.on('error', () => {})
}

/**
 * Writes the two project-level permission files that deny the Cursor CLI every tool into a Wiki question's temporary workspace.
 *
 * Runs in {@link requestCursorWikiText} before the agent spawns, so the agent never starts with access to anything but the excerpt Codebook sends. Two files, because the CLI built on Grok Build keeps web search, subagents and the learner's MCP servers open unless its own file closes them.
 *
 * @param workspace - The question's fresh temporary workspace, also the agent's working directory.
 * @returns Resolves once `.cursor/cli.json` holds {@link WIKI_CURSOR_QUESTION_PERMISSIONS} and `.grok/config.toml` holds {@link WIKI_CURSOR_QUESTION_ENGINE_CONFIG}.
 * @throws A learner-facing Error (the write failure kept as its `cause`) when either file cannot be written; no agent has started then.
 * @example
 * await denyEveryCursorTool('/tmp/codebook-wiki-question-abc') // => writes .cursor/cli.json and .grok/config.toml in that folder
 */
async function denyEveryCursorTool(workspace: string): Promise<void> {
  try {
    await mkdir(join(workspace, '.cursor'), { recursive: true })
    await writeFile(
      join(workspace, '.cursor', 'cli.json'),
      JSON.stringify(WIKI_CURSOR_QUESTION_PERMISSIONS),
    )
    await mkdir(join(workspace, '.grok'), { recursive: true })
    await writeFile(
      join(workspace, '.grok', 'config.toml'),
      WIKI_CURSOR_QUESTION_ENGINE_CONFIG,
    )
  } catch (cause) {
    // Without the deny rules the agent could read other checkouts, so never start it.
    throw new Error(
      'Codebook could not restrict the Cursor Agent for this Wiki question, so it did not start. Ask again or use editor chat.',
      { cause },
    )
  }
}

/** Requests a source-excerpt answer from Cursor Agent when its editor model API is unavailable. Called by the Wiki question flow; a cancellation seen at any point before the process spawns (including during the permissions write and the executable lookup) starts no agent. @param prompt - Verified bounded excerpt prompt; never placed in process arguments. @param cancellationToken - Ends the request when the question is stopped. @param onText - Takes the whole text so far, each time more of it came. @returns Raw model text for {@link answerDeepWikiQuestionWithPrompt} to check. @example await requestCursorWikiText('Question: ...', token, (text) => show(text)) // => 'Five rows [[S1:21]].' */
export async function requestCursorWikiText(
  prompt: string,
  cancellationToken?: Pick<
    vscode.CancellationToken,
    'isCancellationRequested' | 'onCancellationRequested'
  >,
  onText: (text: string) => void = () => {},
): Promise<string> {
  if (Buffer.byteLength(prompt, 'utf8') > WIKI_CURSOR_PROMPT_LIMIT_BYTES)
    throw new Error(
      'The Wiki source excerpt is too large for a Cursor question. Ask a narrower question.',
    )
  if (cancellationToken?.isCancellationRequested)
    throw new Error('The Wiki question was cancelled.')
  const temporaryWorkspace = await mkdtemp(
    join(tmpdir(), 'codebook-wiki-question-'),
  )
  try {
    await denyEveryCursorTool(temporaryWorkspace)
    const executable = await resolveCursorAgentExecutable()
    // A cancellation that landed during the config write or executable lookup has no listener yet, so stop before any agent starts
    if (cancellationToken?.isCancellationRequested)
      throw new Error('The Wiki question was cancelled.')
    const stream = createCursorStreamReader(onText)
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        executable,
        [
          '--print',
          '--mode',
          'ask',
          '--trust',
          '--sandbox',
          'enabled',
          '--output-format',
          'stream-json',
          '--stream-partial-output',
          '--workspace',
          temporaryWorkspace,
        ],
        {
          cwd: temporaryWorkspace,
          detached: process.platform !== 'win32',
          env: { ...process.env, ...WIKI_CURSOR_QUESTION_ENVIRONMENT },
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )
      let failure: Error | undefined
      let killTimer: NodeJS.Timeout | undefined
      /** Ends the agent: with the error the question fails with, or without one when its answer is full. */
      const stop = (error?: Error): void => {
        if (killTimer) return
        failure = error
        terminateCursorAgentProcess(child)
        killTimer = setTimeout(() => {
          if (child.pid && process.platform !== 'win32') {
            try {
              process.kill(-child.pid, 'SIGKILL')
              return
            } catch {
              /* The group may have exited already. */
            }
          }
          child.kill('SIGKILL')
        }, WIKI_CURSOR_TERMINATION_GRACE_MS)
      }
      const timeout = setTimeout(
        () =>
          stop(
            new Error(
              'Cursor Agent timed out answering the Wiki question. Retry or use editor chat.',
            ),
          ),
        WIKI_CURSOR_REQUEST_TIMEOUT_MS,
      )
      const cancellation = cancellationToken?.onCancellationRequested(() =>
        stop(new Error('The Wiki question was cancelled.')),
      )
      child.stdout.on('data', (bytes: Buffer) => {
        // What the agent still writes while it is being stopped is not read.
        if (killTimer) return
        try {
          stream.push(bytes)
          if (stream.isFull()) stop()
        } catch (error) {
          stop(error instanceof Error ? error : new Error(String(error)))
        }
      })
      ignoreCursorAgentDiagnostics(child)
      child.on('error', (error) => {
        failure =
          'code' in error && error.code === 'ENOENT'
            ? new Error(
                'Cursor Agent CLI is not installed. Install and sign in, or ask in editor chat.',
              )
            : new Error(
                'Cursor Agent could not start the Wiki question. Check its installation and retry.',
              )
      })
      child.on('close', (code) => {
        clearTimeout(timeout)
        if (killTimer) clearTimeout(killTimer)
        cancellation?.dispose()
        if (failure) {
          reject(failure)
          return
        }
        // An agent whose answer is full was stopped by Codebook.
        if (code !== 0 && !stream.isFull()) {
          reject(
            new Error(
              'Cursor Agent could not answer this Wiki question. Check its sign-in and retry.',
            ),
          )
          return
        }
        resolve()
      })
      child.stdin.end(prompt)
    })
    return stream.end()
  } finally {
    await rm(temporaryWorkspace, { recursive: true, force: true })
  }
}
