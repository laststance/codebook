import { CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS } from '../constants'

import { isDescriptorOwnerGone } from './evidenceInUseElsewhere'
import { readBridgeDescriptor } from './readBridgeDescriptor'
import { settledWithin } from './settledWithin'

/** The instance a bridge connected to: the id and the endpoint url of the descriptor it connected with. */
export interface ConnectedInstance {
  instanceId: string
  url: string
}

/** What {@link createBridgeInstanceCheck} reads the window's descriptor with; a test names its own to hold a read or to answer it by hand. */
export interface InstanceCheckReaders {
  /** Reads the descriptor at the path and gives the instance id and the endpoint it names; rejects when the file is gone, unreadable or no valid descriptor. */
  readDescriptor: (descriptorPath: string) => Promise<ConnectedInstance>
  /** Says whether the process that wrote the descriptor at the path no longer exists (or ran under an earlier boot). */
  isOwnerGone: (descriptorPath: string) => Promise<boolean>
}

/** The readers the bridge uses: the same checks of file, owner, size and loopback endpoint as its own connection ({@link readBridgeDescriptor}), without a time limit of their own (each caller of the check bounds its own wait), and the judgement of a crashed window's descriptor ({@link isDescriptorOwnerGone}). */
const BRIDGE_READERS: InstanceCheckReaders = {
  readDescriptor: (descriptorPath) => readBridgeDescriptor(descriptorPath),
  isOwnerGone: (descriptorPath) => isDescriptorOwnerGone(descriptorPath),
}

/**
 * Makes the check a bridge runs before it sends anything with its bearer token: whether the window's descriptor still names the instance the bridge connected to, at the same endpoint, and the extension host that wrote it still runs; called once by {@link runCursorMcpBridge} for an editor that passes `lostWindow` words, and run before every request it forwards, before it opens a new session and before it releases one.
 * After the window's agent server stops, the bridge keeps the url and the bearer token it connected with, and another local program may have taken that port: whatever the bridge sent would go there. The descriptor of a stopped instance is gone, and a restarted one is written again with its own instance id and port; a descriptor that a crashed extension host left behind names the old endpoint and a process that no longer exists.
 * At most one read of the descriptor is outstanding per check: while one runs, every new check waits for that same read. A read that did not finish within a caller's wait keeps running (it cannot be cancelled), so it keeps holding the one place, and each new check answers `false` after its own wait until that read settles; file-system work never piles up behind a descriptor that stopped answering.
 * @param descriptorPath - The private connection descriptor of the instance the bridge selected at its start.
 * @param connected - The instance id and endpoint url of the descriptor the bridge connected with.
 * @param readers - How the descriptor is read; the bridge's own unless a test names its own.
 * @returns A check taking the longest wait this caller allows ({@link CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS} when left out), that resolves `true` when the descriptor names that instance at that endpoint and its extension host runs, and `false` when the descriptor is gone, cannot be read, names another instance or endpoint, names a process that no longer exists, or the read did not finish in the wait: nothing was sent, so the request did not run. It never rejects.
 * @example
 * const instanceStands = createBridgeInstanceCheck('/private/x.connection.json', { instanceId, url })
 * await instanceStands()      // => false once the file was removed
 * await instanceStands(1_000) // => false when the read took longer than a second
 */
export function createBridgeInstanceCheck(
  descriptorPath: string,
  connected: ConnectedInstance,
  readers: InstanceCheckReaders = BRIDGE_READERS,
): (waitMs?: number) => Promise<boolean> {
  let outstanding: Promise<boolean> | undefined
  // Reads the descriptor once; any failure to read or judge it means the descriptor no longer vouches for the endpoint.
  const readOnce = async (): Promise<boolean> => {
    try {
      const current = await readers.readDescriptor(descriptorPath)
      if (
        current.instanceId !== connected.instanceId ||
        current.url !== connected.url
      )
        return false
      return !(await readers.isOwnerGone(descriptorPath))
    } catch {
      return false
    }
  }
  return async (waitMs = CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS) => {
    // A read that is outstanding is joined, never a second one started.
    const reading = (outstanding ??= readOnce().finally(() => {
      outstanding = undefined
    }))
    // A wait that ends first answers `false`; the read stays the outstanding one until it settles.
    return (await settledWithin(reading, waitMs)) && (await reading)
  }
}
