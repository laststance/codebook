import assert from 'node:assert/strict'
import { rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { resolveDeclaredSwiftCommand } from '../utils/resolveDeclaredSwiftCommand'

import { swiftRepository } from './utils/swiftRepositoryFixture'

// Protects from: a linked script that looks for the project's files in the folder of its target, and from another script started than the one the learner agreed to.
test(
  'a linked command starts by the name the project uses, and not at all once the link leads elsewhere',
  { skip: process.platform === 'win32' ? 'needs symbolic links' : false },
  async (context) => {
    // Arrange
    const repository = await swiftRepository()
    context.after(() => repository.remove())
    await repository.write('vendor/run-tests', '#!/bin/bash\n', 0o755)
    await repository.write('vendor/other', '#!/bin/bash\n', 0o755)
    const link = join(repository.root, 'scripts/linked-tests')
    await symlink(join(repository.root, 'vendor/run-tests'), link)
    const plan = {
      workspace: repository.root,
      command: {
        declaredPath: 'scripts/linked-tests',
        realPath: join(repository.root, 'vendor/run-tests'),
      },
    }
    const refusal = {
      code: 'SWIFT_TEST_BUILD_FAILED',
      details: {
        reason: 'source-changed',
        sideEffects: 'none',
        path: 'scripts/linked-tests',
      },
    }

    // Act
    const started = await resolveDeclaredSwiftCommand(plan)
    await rm(link)
    const withoutLink = resolveDeclaredSwiftCommand(plan)

    // Assert
    assert.equal(started, link)
    await assert.rejects(withoutLink, refusal)
    await symlink(join(repository.root, 'vendor/other'), link)
    await assert.rejects(resolveDeclaredSwiftCommand(plan), refusal)
  },
)
