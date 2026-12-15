import { StudyError } from '../errors'

import { verifyRustBinaryIdentity } from './buildRustTestBinary'
import { isUnchangedFile } from './isUnchangedFile'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'

/**
 * Re-checks a compiled Rust test binary's hash right before the debugger starts it and records the file identity that hash covered, so the launch gate can tell whether the debugger is given that same file ({@link LldbSessionGate}).
 *
 * Why it exists: the hash check alone leaves the time until `lldb-dap` opens the binary open to another build writing it. The identity is read before the hash and compared after it: an equal read means no write changed the file while it was hashed.
 * Called by {@link OwnedRustTestRun} right before it launches the debugger, in place of a bare {@link verifyRustBinaryIdentity}.
 *
 * @param executable - The binary's canonical path.
 * @param expectedSha256 - The SHA-256 recorded after the build.
 * @returns The identity of the checked binary.
 * @throws `RUST_TEST_FAILED` (`reason: 'binary-changed'`) when the bytes differ ({@link verifyRustBinaryIdentity}), or when the identity could not be read or changed while the binary was hashed.
 * @example const identity = await verifyRustBinaryForLaunch('/repo/target/debug/deps/fallow_core-1a2b3c', built.executableSha256)
 */
export async function verifyRustBinaryForLaunch(
  executable: string,
  expectedSha256: string,
): Promise<FileIdentity> {
  const identity = readFileIdentity(executable)
  await verifyRustBinaryIdentity(executable, expectedSha256)
  if (!identity || !isUnchangedFile(executable, identity))
    throw new StudyError(
      'RUST_TEST_FAILED',
      'Compiled Rust test binary changed while Codebook checked it; start a new run.',
      undefined,
      undefined,
      undefined,
      { reason: 'binary-changed' },
    )
  return identity
}
