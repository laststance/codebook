import { StudyError } from '../errors'

import { verifyRustBinBinaryIdentity } from './buildRustBinBinary'
import { verifyRustBinaryIdentity } from './buildRustTestBinary'
import { isUnchangedFile } from './isUnchangedFile'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'

/**
 * Re-checks a compiled Rust test or binary executable's hash right before the debugger starts it and records the file identity that hash covered, so the launch gate can tell whether the debugger is given that same file ({@link LldbSessionGate}).
 *
 * Why it exists: the hash check alone leaves the time until `lldb-dap` opens the binary open to another build writing it. The identity is read before the hash and compared after it: an equal read means no write changed the file while it was hashed.
 * Called by {@link OwnedRustTestRun} and {@link OwnedRustBinRun} right before launching the debugger.
 *
 * @param executable - The binary's canonical path.
 * @param expectedSha256 - The SHA-256 recorded after the build.
 * @param profile - Owning Rust run profile (`'rust-test'` by default, or `'rust-bin'`) so refusals carry the profile's own failure code and wording.
 * @returns The identity of the checked binary.
 * @throws `RUST_TEST_FAILED` or `RUST_BIN_FAILED` (`reason: 'binary-changed'`) when the bytes differ, or when the identity could not be read or changed while the binary was hashed.
 * @example const identity = await verifyRustBinaryForLaunch('/repo/target/debug/deps/fallow_core-1a2b3c', built.executableSha256)
 */
export async function verifyRustBinaryForLaunch(
  executable: string,
  expectedSha256: string,
  profile: 'rust-test' | 'rust-bin' = 'rust-test',
): Promise<FileIdentity> {
  const identity = readFileIdentity(executable)
  if (profile === 'rust-bin')
    await verifyRustBinBinaryIdentity(executable, expectedSha256)
  else await verifyRustBinaryIdentity(executable, expectedSha256)
  if (!identity || !isUnchangedFile(executable, identity))
    throw new StudyError(
      profile === 'rust-bin' ? 'RUST_BIN_FAILED' : 'RUST_TEST_FAILED',
      profile === 'rust-bin'
        ? 'Compiled Rust binary changed while Codebook checked it; start a new run.'
        : 'Compiled Rust test binary changed while Codebook checked it; start a new run.',
      undefined,
      undefined,
      undefined,
      { reason: 'binary-changed' },
    )
  return identity
}
