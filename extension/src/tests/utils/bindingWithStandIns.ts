import { resolve } from 'node:path'

import * as constants from '../../constants'
import type * as BindModule from '../../utils/bindOwnedNodeTestDebugSession'

import { loadModule } from './loadModule'

/**
 * Loads the real {@link BindModule.bindOwnedNodeTestDebugSession} with the bound of one attempt's wait for a proxy answer shortened, and stand-ins for the CDP connection and the inspector's identity read, so a test drives the binding's requests for js-debug's proxy without a real inspector.
 * Used by the binding's own tests and by the node-server editor harness's late proxy answers.
 * @param boundMs - The bound that stands for {@link constants.DEBUG_PROXY_ANSWER_TIMEOUT_MS}.
 * @returns The binding, the address of every connection it opened, in order, and those whose worker threads the debugger was told to leave alone; each connection's `close` does nothing, and the identity read names the owned process group as the process (`pid` and `processGroup` alike) and the working directory as its folder.
 * @example
 * const binding = await bindingWithStandIns(100)
 * await binding.bindOwnedNodeTestDebugSession(session, runId, '/repo', 4343, signal, () => undefined)
 * binding.connections // => ['ws://127.0.0.1:9229/proxy-1']
 */
export async function bindingWithStandIns(boundMs: number) {
  const connections: string[] = []
  const leftAlone: string[] = []
  const { bindOwnedNodeTestDebugSession } = await loadModule<typeof BindModule>(
    resolve(__dirname, '../../utils/bindOwnedNodeTestDebugSession.js'),
    {
      '../constants': { ...constants, DEBUG_PROXY_ANSWER_TIMEOUT_MS: boundMs },
      '../runtimeSupport/cdp': {
        Cdp: {
          connect: async (address: string) => {
            connections.push(address)
            return {
              close: (): void => undefined,
              leaveWorkerThreads: async (): Promise<void> => {
                leftAlone.push(address)
              },
            }
          },
        },
      },
      './verifyNodeTestInspectorOwnership': {
        verifyNodeTestInspectorOwnership: async (
          _inspector: unknown,
          workingDirectory: string,
          processGroup: number,
        ) => ({ pid: processGroup, processGroup, workspace: workingDirectory }),
      },
    },
  )
  return { bindOwnedNodeTestDebugSession, connections, leftAlone }
}
