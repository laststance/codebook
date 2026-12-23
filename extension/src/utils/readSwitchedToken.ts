import type { ConnectedInstance } from './bridgeInstanceCheck'
import { readBridgeDescriptor } from './readBridgeDescriptor'

/**
 * Looks for the bearer token a window's server switched to after a bridge connected, so a running chat goes on with it instead of failing every later request; called by {@link runCursorMcpBridge} when the server refused a request of a bridge that follows a token switch.
 * The window writes the new token into its descriptor before its server refuses the old one, so a descriptor that still names the refused token means the refusal has another cause.
 * @param descriptorPath - The private connection descriptor of the instance.
 * @param refused - The instance and endpoint the bridge connected to, and the token the server refused.
 * @param timeoutMs - The longest the read may take; unbounded when left out.
 * @returns
 * - The new token, when the same instance at the same endpoint names another one
 * - `undefined` when the descriptor is gone, unreadable, names another instance or endpoint, or still names the refused token
 * @example
 * await readSwitchedToken('/private/x.connection.json', { instanceId, url, token: 'old' }, 10_000) // => 'new' after a switch, else undefined
 */
export async function readSwitchedToken(
  descriptorPath: string,
  refused: ConnectedInstance & { token: string },
  timeoutMs?: number,
): Promise<string | undefined> {
  const current = await readBridgeDescriptor(
    descriptorPath,
    undefined,
    timeoutMs,
  ).catch(() => undefined)
  const isSameServer =
    current?.instanceId === refused.instanceId && current.url === refused.url
  return isSameServer && current.token !== refused.token
    ? current.token
    : undefined
}
