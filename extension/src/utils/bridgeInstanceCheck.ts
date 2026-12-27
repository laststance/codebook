import { CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS } from '../constants'
import type { InstanceId } from '../domainTypes'

import { connectionSchema } from './connectionSchema'
import { currentStorageOwner } from './currentStorageOwner'
import { isRecordedOwnerConfirmedAlive } from './isRecordedOwnerConfirmedAlive'
import { readDescriptorText } from './readDescriptorText'
import { recordedOwnerSchema, type RecordedOwner } from './readRecordedOwner'
import { settledWithin } from './settledWithin'
import { withoutBootTime } from './withoutBootTime'

/** The instance a bridge connected to: the id and the endpoint url of the descriptor it connected with. */
export interface ConnectedInstance {
  instanceId: InstanceId
  url: string
}

/** What one read of the window's descriptor says: the instance and endpoint it names and the extension host that wrote it, all parsed from the same bytes. */
export interface DescriptorSnapshot extends ConnectedInstance {
  /** The process the descriptor records as its writer; `undefined` when it records none. */
  owner: RecordedOwner | undefined
}

/** What {@link createBridgeInstanceCheck} reads and judges the window's descriptor with; a test names its own to hold a read or to answer it by hand. */
export interface InstanceCheckReaders {
  /** Reads the descriptor at the path once and parses it once; rejects when the file is gone, unreadable or no valid descriptor. */
  readSnapshot: (descriptorPath: string) => Promise<DescriptorSnapshot>
  /** Says whether the writer a snapshot records is positively a process that runs on this machine now. */
  isOwnerAlive: (owner: RecordedOwner) => Promise<boolean>
}

/**
 * Reads the window's descriptor with the same checks of file, owner and size as the bridge's own connection ({@link readDescriptorText}: no link followed, a private regular file within the size cap) and parses its connection fields and its writer from the one text; called by the bridge's readers for every check.
 * @param descriptorPath - The private connection descriptor of the instance.
 * @returns The instance id, the endpoint url and the writer the descriptor names.
 * @throws When the file cannot be read or is no valid descriptor.
 * @example
 * await readDescriptorSnapshot('/private/x.connection.json') // => { instanceId, url, owner: { pid: 4242, hostname: 'workstation', … } }
 */
async function readDescriptorSnapshot(
  descriptorPath: string,
): Promise<DescriptorSnapshot> {
  const parsed: unknown = JSON.parse(await readDescriptorText(descriptorPath))
  const { instanceId, url } = connectionSchema.parse(parsed)
  const owner = recordedOwnerSchema.safeParse(parsed)
  return { instanceId, url, owner: owner.success ? owner.data : undefined }
}

/** The readers the bridge uses: one read of the descriptor without a time limit of its own (each caller of the check bounds its own wait), and the positive judgement of its writer on this machine ({@link isRecordedOwnerConfirmedAlive}), judged without a boot time as a descriptor that outlives a clock correction is ({@link withoutBootTime}). */
const BRIDGE_READERS: InstanceCheckReaders = {
  readSnapshot: readDescriptorSnapshot,
  isOwnerAlive: async (owner) =>
    isRecordedOwnerConfirmedAlive(
      owner,
      withoutBootTime(await currentStorageOwner()),
    ),
}

/**
 * Makes the check a bridge runs before it sends anything with its bearer token: whether the window's descriptor still names the instance the bridge connected to, at the same endpoint, and the extension host that wrote it is confirmed to run; called once by {@link runCursorMcpBridge} for an editor that passes `lostWindow` words, and run before every forwarded request and inside every HTTP request its transports send (requests, notifications, the event stream, a session's release).
 * After the window's agent server stops, the bridge keeps the url and the bearer token it connected with, and another local program may have taken that port: whatever the bridge sent would go there. The descriptor of a stopped instance is gone, and a restarted one is written again with its own instance id and port; a descriptor that a crashed extension host left behind names the old endpoint and a process that no longer exists.
 * Each check judges one read: the instance id, the endpoint and the writer come from the same bytes, so a file that vanishes or changes between two looks cannot pass one look and fail the other unseen. Only a writer that is positively found running counts; one that cannot be judged here counts as gone.
 * Every check is answered by a read that began after it was asked, and at most one read runs per check: a check that arrives while a read runs waits for that read to settle and takes the one read that starts then, shared by every check that arrived meanwhile. A read that did not finish within a caller's wait keeps running (it cannot be cancelled), so it keeps holding the one place, and each new check answers `false` after its own wait until that read settles; file-system work never piles up behind a descriptor that stopped answering.
 * @param descriptorPath - The private connection descriptor of the instance the bridge selected at its start.
 * @param connected - The instance id and endpoint url of the descriptor the bridge connected with.
 * @param readers - How the descriptor is read and its writer judged; the bridge's own unless a test names its own.
 * @returns A check taking the longest wait this caller allows ({@link CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS} when left out), that resolves `true` when one read of the descriptor names that instance at that endpoint and a writer confirmed to run, and `false` when the descriptor is gone, cannot be read, names another instance or endpoint, records no writer or one that is not confirmed to run, or the read did not finish in the wait: nothing was sent, so the request did not run. It never rejects.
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
  // The read that runs, and the one that follows it, which every check that arrived while that read ran shares.
  let running: Promise<boolean> | undefined
  let following: Promise<boolean> | undefined
  // Judges one read; any failure to read or judge it means the descriptor no longer vouches for the endpoint.
  const readOnce = async (): Promise<boolean> => {
    try {
      const { instanceId, url, owner } =
        await readers.readSnapshot(descriptorPath)
      if (
        instanceId !== connected.instanceId ||
        url !== connected.url ||
        owner === undefined
      )
        return false
      return await readers.isOwnerAlive(owner)
    } catch {
      return false
    }
  }
  const startRead = (): Promise<boolean> =>
    (running = readOnce().finally(() => {
      running = undefined
    }))
  // A read that began before a check may have looked before the window went away, so a check never takes it: it takes the read that starts once that one settled.
  const readAfterThisCheck = (): Promise<boolean> => {
    if (following) return following
    if (!running) return startRead()
    return (following = running.then(() => {
      following = undefined
      return startRead()
    }))
  }
  return async (waitMs = CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS) => {
    const reading = readAfterThisCheck()
    // A wait that ends first answers `false`; a read that runs on keeps its place until it settles.
    return (await settledWithin(reading, waitMs)) && (await reading)
  }
}
