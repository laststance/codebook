import { createHash } from 'node:crypto'

import { readVsixBytes } from './utils/readVsixBytes.mjs'
import { readVsixEntries } from './utils/readVsixEntries.mjs'
import { verifyPackageContent } from './utils/verifyPackageContent.mjs'

/**
 * Checks one VSIX and prints its verified identity; a refusal is printed and ends the process through its exit code.
 * Why not let the refusal reject at the top level: after the archive was read, an exit through Node's uncaught-rejection path sometimes never ends on Linux (measured in a container, Node 24: 13 to 16 hangs in 240 refusals at 8 in parallel, none when the script prints the error and sets the exit code itself). CI's package tests then ran into their 60-second limit.
 * @param argv - The command line's arguments: exactly one VSIX path.
 * @returns The exit code: 0 for a verified archive, 1 for a refusal or a usage error.
 * @example
 * process.exitCode = await checkPackage(['artifacts/packages/codebook.vsix'])
 */
async function checkPackage(argv) {
  try {
    const [path, ...extra] = argv
    if (!path || extra.length)
      throw new Error('Usage: pnpm package:check /path/to/codebook.vsix')
    const bytes = await readVsixBytes(path)
    const checked = await verifyPackageContent(await readVsixEntries(bytes))
    console.log(
      JSON.stringify(
        {
          ...checked,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          bytes: bytes.length,
        },
        null,
        2,
      ),
    )
    return 0
  } catch (error) {
    // The error as Node prints one: its name, message, stack and fields; a refusal's message is a fixed sentence and a path, never a file's text.
    console.error(error)
    return 1
  }
}

process.exitCode = await checkPackage(process.argv.slice(2))
