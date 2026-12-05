import {
  CLAUDE_CONNECT_FAILED_SENTENCE,
  CLAUDE_WINDOW_UNKNOWN_SENTENCE,
  runClaudeMcpBridge,
} from './claudeMcpBridge'
import { CLAUDE_SETUP_CHECK_ENV } from './constants'
import { exitAfterBridgeRefusal } from './utils/exitAfterBridgeRefusal'
import { parentPidOf } from './utils/parentPidOf'

const agentDir = process.argv[2]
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
      if (hostPid === undefined) return CLAUDE_WINDOW_UNKNOWN_SENTENCE
      return runClaudeMcpBridge(
        agentDir,
        process.env.CLAUDE_PROJECT_DIR || process.cwd(),
        hostPid,
        {
          // Once the connected bridge's cleanup completed after stdin closed, end the process: a lookup that never settles must not keep it alive.
          onClosed: () => process.exit(process.exitCode ?? 0),
        },
      )
    })
    .then(
      (refusal) => {
        // A refusal ends the process; the connected path (no line) keeps serving.
        if (refusal !== undefined) exitAfterBridgeRefusal(refusal)
      },
      // The failure's own text can carry a credential, so the public recovery message stays fixed.
      () => exitAfterBridgeRefusal(CLAUDE_CONNECT_FAILED_SENTENCE),
    )
