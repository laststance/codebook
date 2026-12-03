import { runDevinMcpBridge } from './devinMcpBridge'
import { exitAfterBridgeRefusal } from './utils/exitAfterBridgeRefusal'

const agentDir = process.argv[2]
if (!agentDir)
  exitAfterBridgeRefusal(
    'Codebook Devin MCP bridge requires the agent folder of this Codebook installation.',
  )
else
  // Once the connected bridge's cleanup completed after stdin closed (or a removed setup ended it with exit code 1), end the process: a lookup that never settles must not keep it alive.
  void runDevinMcpBridge(agentDir, process.cwd(), process.env, {
    onClosed: () => process.exit(process.exitCode ?? 0),
  }).then(
    (refusal) => {
      // A refusal ends the process; the connected path (no line) keeps serving.
      if (refusal !== undefined) exitAfterBridgeRefusal(refusal)
    },
    // Descriptor parse errors may contain credentials, so keep the public recovery message fixed.
    () =>
      exitAfterBridgeRefusal(
        'Codebook Devin MCP bridge could not connect. Run Codebook: Set Up AI Chat in this Devin Desktop window.',
      ),
  )
