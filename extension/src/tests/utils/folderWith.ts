import { mkdtempSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { removeTestFolder } from './removeTestFolder'

/** A folder with the given files, removed by `dispose`. */
export async function folderWith(files: Record<string, string>): Promise<{
  folder: string
  at(name: string): string
  dispose(): Promise<void>
}> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'codebook-bash-')))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true })
    await writeFile(join(folder, name), text, { mode: 0o755 })
  }
  return {
    folder,
    at: (name) => join(folder, name),
    dispose: (): Promise<void> => removeTestFolder(folder),
  }
}
