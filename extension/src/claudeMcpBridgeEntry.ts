import {
  ANTIGRAVITY_BRIDGE_WORDS,
  CLAUDE_BRIDGE_WORDS,
  CLAUDE_TERMINAL_BRIDGE_WORDS,
  runClaudeMcpBridge,
} from './claudeMcpBridge'
import {
  ANTIGRAVITY_BRIDGE_ARGUMENT,
  CLAUDE_ENTRYPOINT_ENV,
  CLAUDE_SETUP_CHECK_ENV,
  CLAUDE_TERMINAL_ENTRYPOINT,
} from './constants'
import { exitAfterBridgeRefusal } from './utils/exitAfterBridgeRefusal'
import { parentPidOf } from './utils/parentPidOf'

const agentDir = process.argv[2]
// The entry Antigravity's setup hands out passes `antigravity` as its second argument; the Claude Code entry passes none. The window's folder is the process's own working folder there (Issue 412 experiment E1), and Claude Code's project variable must not name another window's folder.
const isAntigravity = process.argv[3] === ANTIGRAVITY_BRIDGE_ARGUMENT
// Every `claude` in a terminal starts the user-scope entry too, and no window owns such a session. The bridge still looks for the window first: only its refusal is worded for the terminal.
const claudeWords =
  process.env[CLAUDE_ENTRYPOINT_ENV] === CLAUDE_TERMINAL_ENTRYPOINT
    ? CLAUDE_TERMINAL_BRIDGE_WORDS
    : CLAUDE_BRIDGE_WORDS
const words = isAntigravity ? ANTIGRAVITY_BRIDGE_WORDS : claudeWords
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
  // The bridge's parent is the `claude` process of the session and its parent is the window's extension host, the pid of that window's descriptor.
  void parentPidOf(process.ppid)
    .then((hostPid) => {
      if (hostPid === undefined) return words.windowUnknown
      return runClaudeMcpBridge(
        agentDir,
        (!isAntigravity && process.env.CLAUDE_PROJECT_DIR) || process.cwd(),
        hostPid,
        {
          // Once the connected bridge's cleanup completed after stdin closed, end the process: a lookup that never settles must not keep it alive.
          onClosed: () => process.exit(process.exitCode ?? 0),
        },
        words,
      )
    })
    .then(
      (refusal) => {
        // A refusal ends the process; the connected path (no line) keeps serving.
        if (refusal !== undefined) exitAfterBridgeRefusal(refusal)
      },
      // The failure's own text can carry a credential, so the public recovery message stays fixed.
      () => exitAfterBridgeRefusal(words.connectFailed),
    )
