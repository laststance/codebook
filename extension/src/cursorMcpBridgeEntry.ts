import { VSCODE_BRIDGE_ARGUMENT } from './constants'
import { runCursorMcpBridge } from './cursorMcpBridge'
import { exitAfterBridgeRefusal } from './utils/exitAfterBridgeRefusal'
import { runVsCodeMcpBridge } from './vscodeMcpBridge'

const descriptorPath = process.argv[2]
if (!descriptorPath)
  throw new Error(
    'Codebook Cursor MCP bridge requires the current private connection descriptor.',
  )
// VS Code's definition says so in its last argument; Cursor's registration passes none.
if (process.argv[3] === VSCODE_BRIDGE_ARGUMENT)
  // Once the connected bridge's cleanup completed after stdin closed, end the process: a file read that never settles must not keep it alive.
  void runVsCodeMcpBridge(descriptorPath, () =>
    process.exit(process.exitCode ?? 0),
  ).then((refusal) => {
    // A refusal ends the process; the connected path (no line) keeps serving.
    if (refusal !== undefined) exitAfterBridgeRefusal(refusal)
  })
else
  void runCursorMcpBridge(descriptorPath).catch(() => {
    // Descriptor parse errors may contain credentials, so keep the public recovery message fixed.
    console.error(
      'Codebook Cursor MCP bridge could not connect. Run Codebook: Set Up AI Chat in this Cursor window.',
    )
    process.exitCode = 1
  })
