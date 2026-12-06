import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { isCommandStartable } from '../utils/isCommandStartable'

import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }

// Value: protects=the window-load check of a recorded Node: an executable regular file, also one reached through a link, is startable, and a missing file, a link to nothing and a file this account may not execute are not; fails_when=a gone or non-executable program is reported startable, so no warning shows for a server that cannot start, or a working Node is reported gone; no_claim=that the program is a Node (the entry's own version check ran earlier)
test(
  'a command is startable only while an executable regular file stands at it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'codebook-startable-'))
    context.after(() => removeTestFolder(directory))
    const executable = join(directory, 'node')
    const notExecutable = join(directory, 'node-not-executable')
    await writeFile(executable, '#!/bin/sh\n')
    await chmod(executable, 0o755)
    await writeFile(notExecutable, '#!/bin/sh\n')
    await chmod(notExecutable, 0o644)
    await symlink(executable, join(directory, 'link-to-node'))
    await symlink(join(directory, 'gone'), join(directory, 'dangling-link'))
    // Act
    const answers = {
      executable: await isCommandStartable(executable),
      link: await isCommandStartable(join(directory, 'link-to-node')),
      notExecutable: await isCommandStartable(notExecutable),
      missing: await isCommandStartable(join(directory, 'missing')),
      dangling: await isCommandStartable(join(directory, 'dangling-link')),
    }
    // Assert
    assert.deepEqual(answers, {
      executable: true,
      link: true,
      notExecutable: false,
      missing: false,
      dangling: false,
    })
  },
)

// Value: protects=a recorded command path that became a folder (an upgrade left a folder where the program was): it is not startable, although a folder passes the execute check because it can be entered, so the window-load check still warns; fails_when=a folder is reported startable and the learner gets no warning for a server that cannot start; no_claim=other kinds of files such as a pipe
test(
  'a folder at the command path is not startable',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const directory = await mkdtemp(join(tmpdir(), 'codebook-startable-'))
    context.after(() => removeTestFolder(directory))
    const folder = join(directory, 'node')
    await mkdir(folder)
    // Act
    const startable = await isCommandStartable(folder)
    // Assert
    assert.equal(startable, false)
  },
)
