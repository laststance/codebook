import {
  ANTIGRAVITY_BRIDGE_WORDS,
  CLAUDE_BRIDGE_WORDS,
  CLAUDE_TERMINAL_BRIDGE_WORDS,
  CODEX_BRIDGE_WORDS,
  CODEX_OUTSIDE_BRIDGE_WORDS,
  runClaudeMcpBridge,
  type BridgeWords,
} from './claudeMcpBridge'
import {
  ANTIGRAVITY_BRIDGE_ARGUMENT,
  CLAUDE_ENTRYPOINT_ENV,
  CLAUDE_SETUP_CHECK_ENV,
  CLAUDE_TERMINAL_ENTRYPOINT,
  CODEX_BRIDGE_ARGUMENT,
  CODEX_BRIDGE_SELECT_TIMEOUT_MS,
  CODEX_EXTENSION_ID,
  CODEX_OUTSIDE_SELECT_TIMEOUT_MS,
} from './constants'
import { exitAfterBridgeRefusal } from './utils/exitAfterBridgeRefusal'
import { parentPidOf } from './utils/parentPidOf'
import { programPathOf } from './utils/programPathOf'
import { serveWithoutWindow } from './utils/serveWithoutWindow'

const agentDir = process.argv[2]
// The entries of Antigravity and of Codex pass their name as the second argument; the Claude Code entry passes none. The window's folder is the process's own working folder there (Issue 412 experiment E1, Issue 559 task 1), and Claude Code's project variable must not name another window's folder.
const isAntigravity = process.argv[3] === ANTIGRAVITY_BRIDGE_ARGUMENT
const isCodex = process.argv[3] === CODEX_BRIDGE_ARGUMENT

/** What a start says to its chat, and how long it looks for its window; the bridge's own time when left out. */
interface BridgeStart {
  words: BridgeWords
  timeoutMs?: number
}

/**
 * Tells what kind of session of Codex started the bridge: Codex gives its servers no word about that, but the Codex extension runs the program of its own folder.
 * @returns The words and the time for a chat of the extension, or those for the Codex CLI, the ChatGPT desktop app and any other program.
 * @example await codexStart() // => { words: CODEX_BRIDGE_WORDS, timeoutMs: 8_000 } below ~/.vscode/extensions/openai.chatgpt-26.1218.102019-darwin-arm64/bin/macos-aarch64/codex
 */
async function codexStart(): Promise<BridgeStart> {
  const program = await programPathOf(process.ppid)
  return program?.includes(`/${CODEX_EXTENSION_ID}-`)
    ? { words: CODEX_BRIDGE_WORDS, timeoutMs: CODEX_BRIDGE_SELECT_TIMEOUT_MS }
    : {
        words: CODEX_OUTSIDE_BRIDGE_WORDS,
        timeoutMs: CODEX_OUTSIDE_SELECT_TIMEOUT_MS,
      }
}

/**
 * Picks the words of the chat that started the bridge.
 * Every `claude` in a terminal starts the user-scope entry too, and no window owns such a session. The bridge still looks for the window first: only its refusal is worded for the terminal.
 * @returns See {@link BridgeStart}.
 * @example (await startOf()).words === ANTIGRAVITY_BRIDGE_WORDS // => true for an entry with the argument `antigravity`
 */
async function startOf(): Promise<BridgeStart> {
  if (isCodex) return codexStart()
  if (isAntigravity) return { words: ANTIGRAVITY_BRIDGE_WORDS }
  return process.env[CLAUDE_ENTRYPOINT_ENV] === CLAUDE_TERMINAL_ENTRYPOINT
    ? { words: CLAUDE_TERMINAL_BRIDGE_WORDS }
    : { words: CLAUDE_BRIDGE_WORDS }
}

/**
 * Connects the chat to its window. The bridge's parent is the chat's process (`claude`, `agy`, `codex`) and that one's parent is the window's extension host, the pid of that window's descriptor.
 * @param descriptorFolder - The agent folder of the entry's first argument.
 * @returns The sentence of a refusal; `undefined` once the bridge serves.
 * @example await serve('/storage/agent') // => undefined
 */
async function serve(descriptorFolder: string): Promise<string | undefined> {
  // Both ask the process listing, and Codex sends the chat's first message without tools that are not there after about a second: they run at the same time.
  const [{ words, timeoutMs }, hostPid] = await Promise.all([
    startOf(),
    parentPidOf(process.ppid),
  ])
  try {
    if (hostPid === undefined) return words.windowUnknown
    const claudeProjectDir =
      isAntigravity || isCodex ? undefined : process.env.CLAUDE_PROJECT_DIR
    return await runClaudeMcpBridge(
      descriptorFolder,
      claudeProjectDir || process.cwd(),
      hostPid,
      {
        timeoutMs,
        // Once the connected bridge's cleanup completed after stdin closed, end the process: a lookup that never settles must not keep it alive.
        onClosed: () => process.exit(process.exitCode ?? 0),
      },
      words,
    )
  } catch {
    // The failure's own text can carry a credential, so the public recovery message stays fixed.
    return words.connectFailed
  }
}

/** Tells the chat a refusal where it reads one: Codex hides why a server did not start, so its chat gets a server that says it; the other chats show what the process wrote to stderr before it ended. @example refuse(words.connectFailed) */
function refuse(sentence: string): void {
  if (isCodex) void serveWithoutWindow(sentence).then(() => process.exit(0))
  else exitAfterBridgeRefusal(sentence)
}

// A health check of a `claude mcp` command that Codebook's setup ran starts this entry, not a chat session: end at once instead of waiting for a window. Any value counts, the empty one too, as in the launcher.
if (process.env[CLAUDE_SETUP_CHECK_ENV] !== undefined)
  exitAfterBridgeRefusal(
    'Codebook Claude Code bridge: this start is Codebook checking its own setup, not a chat session.',
  )
else if (!agentDir)
  exitAfterBridgeRefusal(
    'Codebook Claude Code bridge requires the agent folder of this Codebook installation.',
  )
else
  void serve(agentDir).then((refusal) => {
    // The connected path (no line) keeps serving.
    if (refusal !== undefined) refuse(refusal)
  })
