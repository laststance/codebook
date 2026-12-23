import { join } from 'node:path'

import { VSCODE_BRIDGE_ARGUMENT } from '../constants'

/** How VS Code starts the stdio bridge of one window's Codebook server; every field is safe to write to a file others can read. */
interface VsCodeBridgeLaunch {
  command: string
  args: string[]
  env: { ELECTRON_RUN_AS_NODE: '1' }
}

/**
 * Says how VS Code starts the bridge to this window's Codebook server: this installation's bridge, run by the editor's own Node.js, with the path of the window's private descriptor.
 * It must be complete and hold no credential. The Copilot harness forwards a definition as it is and never asks the provider's resolver, and VS Code writes it to `agentPlugins/…/.mcp.json` in its user data folder with mode 0644, up to eight revisions of it (VS Code 1.151.1, `agentHostMcpServerSupport.ts` and `agentPluginManager.ts`). A new server instance has a new descriptor path, so the definition changes with it and VS Code connects an open chat again at its next message.
 * Called by the MCP provider that {@link activate} registers in VS Code.
 * @param extensionPath - The install folder of Codebook, which holds `dist/cursorMcpBridge.js`.
 * @param descriptorPath - The private connection descriptor of the window's running server.
 * @returns The command, its arguments and its environment.
 * @example
 * vscodeBridgeLaunch('/ext/codebook', '/storage/agent/1111….connection.json').args
 * // => ['/ext/codebook/dist/cursorMcpBridge.js', '/storage/agent/1111….connection.json', 'vscode']
 */
export function vscodeBridgeLaunch(
  extensionPath: string,
  descriptorPath: string,
): VsCodeBridgeLaunch {
  return {
    command: process.execPath,
    args: [
      join(extensionPath, 'dist/cursorMcpBridge.js'),
      descriptorPath,
      VSCODE_BRIDGE_ARGUMENT,
    ],
    // The editor's executable runs a script as Node.js only with this variable.
    env: { ELECTRON_RUN_AS_NODE: '1' },
  }
}
