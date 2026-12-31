import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { CodexSetupInput } from '../../codexSetup'

import { createFakeCodex } from './fakeCodexProgram'
import { writeSkillReferences } from './writeSkillReferences'

/** The bundled skill of a version. @example skillText('1.0.1') // => '---\nname: codebook\n…' */
export const skillText = (version: string): string =>
  `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "${version}"\n---\n\nPublish with node {{CODEBOOK_PUBLISHER_PATH}}.\n`

/**
 * Makes what the setup of the Codex extension needs: a Codebook installation with its skill, the folders and the stand-in program of {@link createFakeCodex}, and the input for a computer with macOS on Apple silicon, whatever runs the test.
 * @param context - The test.
 * @returns The stand-in with `input`, and the paths of what the setup places.
 * @example const codex = await createCodexSetup(context); await setUpCodex(codex.input)
 */
export async function createCodexSetup(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const codex = await createFakeCodex(context)
  const extensionPath = join(codex.directory, 'codebook'),
    bundled = join(extensionPath, 'skills', 'codebook')
  await mkdir(bundled, { recursive: true })
  await writeFile(join(bundled, 'SKILL.md'), skillText('1.0.0'))
  await writeFile(join(bundled, 'publish-wiki.mjs'), 'console.log("p");\n')
  await writeSkillReferences(bundled)
  const input: CodexSetupInput = {
    extensionPath,
    storageRoot: codex.storageRoot,
    codexExtensionPath: codex.codexExtensionPath,
    codexHome: undefined,
    // A file that exists on every machine: the window load checks that it can still be started.
    resolveNode: async () => process.execPath,
    homeRoot: codex.homeRoot,
    platform: 'darwin',
    arch: 'arm64',
  }
  const pointerPath = join(codex.storageRoot, 'codex-mcp', 'current.json')
  return {
    ...codex,
    input,
    bundled,
    skillPath: join(
      codex.homeRoot,
      '.agents',
      'skills',
      'codebook',
      'SKILL.md',
    ),
    launcherPath: join(codex.storageRoot, 'codex-mcp', 'launcher.cjs'),
    /** The bridge file that the launcher starts. */
    pointer: async (): Promise<unknown> =>
      (JSON.parse(await readFile(pointerPath, 'utf8')) as { bridge: unknown })
        .bridge,
  }
}
