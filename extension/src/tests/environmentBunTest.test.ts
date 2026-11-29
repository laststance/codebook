import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { createEnvironmentWith } from './utils/nodeServerEnvironment'

// protects=the editor's environment gives codebook_status the bun-test readiness of the Bun its PATH lookup finds, with that Bun's release; fails_when=the environment offers no bunTestReadiness, asks no Bun, or reads a Bun 1.4.5 as not ready; no_claim=a real Bun on this machine, or how the service places bunTest in the status answer (bunTestStatus tests)
test('the editor environment reports a Bun 1.4.5 found on its PATH as ready for bun-test', async (context) => {
  // Arrange
  const asked: string[] = []
  const { environment } = await createEnvironmentWith(context, {
    gaps: [],
    bunProgram: async (program) => {
      asked.push(program)
      if (program !== 'bun')
        throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
      return `${JSON.stringify({ version: '1.4.5', executable: '/opt/homebrew/bin/bun' })}\n`
    },
  })

  // Act
  const readiness = await environment.bunTestReadiness?.()

  // Assert
  assert.deepEqual(readiness, { ready: true, missing: [], version: '1.4.5' })
  assert.deepEqual(asked, ['bun'])
})

// protects=one Bun check per editor window: a second codebook_status answer asks no Bun while the Bun found stays the same file; fails_when=the environment makes a new check for every call, so every status call starts Bun again; no_claim=how long the window's check lives across a window reload (a new environment)
test('the editor environment asks a usable Bun once across two status answers', async (context) => {
  // Arrange
  const asked: string[] = []
  let bunFile = ''
  const { environment, directory } = await createEnvironmentWith(context, {
    gaps: [],
    bunProgram: async (program) => {
      asked.push(program)
      return `${JSON.stringify({ version: '1.4.5', executable: bunFile })}\n`
    },
  })
  bunFile = join(directory, 'bun')
  await writeFile(bunFile, 'bun 1.4.5')
  await environment.bunTestReadiness?.()

  // Act
  const second = await environment.bunTestReadiness?.()

  // Assert
  assert.deepEqual(second, { ready: true, missing: [], version: '1.4.5' })
  assert.deepEqual(asked, ['bun'])
})
