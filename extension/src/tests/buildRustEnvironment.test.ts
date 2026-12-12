import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  buildRustEnvironment,
  resolveRustPrettyPrinterCommands,
} from '../utils/buildRustEnvironment'

import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Writes a toolchain sysroot with `lib/rustlib/etc/lldb_lookup.py` and, when asked, `lldb_commands`.
 * @param context - The test, whose cleanup removes the folder.
 * @param options.prefix - The folder name's start (a quote in it makes the path unquotable).
 * @param options.lldbCommands - `file` writes `lldb_commands`, `link` makes it a link to a regular file inside the same sysroot.
 * @param options.etcOutside - Makes the `etc` folder a link to a folder outside the sysroot that holds both files.
 * @returns The canonical sysroot and its `etc` folder.
 */
async function writeSysroot(
  context: TestContext,
  options: {
    prefix?: string
    lldbCommands?: 'file' | 'link'
    etcOutside?: boolean
  } = {},
) {
  const sysroot = await realpath(
    await mkdtemp(join(tmpdir(), options.prefix ?? 'codebook-sysroot-')),
  )
  context.after(() => removeTestFolder(sysroot))
  const etc = join(sysroot, 'lib', 'rustlib', 'etc')
  const etcFolder = options.etcOutside ? `${sysroot}-outside-etc` : etc
  if (options.etcOutside) {
    context.after(() => removeTestFolder(etcFolder))
    await mkdir(join(sysroot, 'lib', 'rustlib'), { recursive: true })
    await mkdir(etcFolder)
    await symlink(etcFolder, etc)
  } else await mkdir(etc, { recursive: true })
  await writeFile(
    join(etcFolder, 'lldb_lookup.py'),
    'def __lldb_init_module(d, i): pass\n',
  )
  if (options.lldbCommands === 'file')
    await writeFile(
      join(etcFolder, 'lldb_commands'),
      'type category enable Rust\n',
    )
  if (options.lldbCommands === 'link') {
    const inside = join(sysroot, 'lib', 'rustlib', 'lldb_commands.real')
    await writeFile(inside, 'command script import /tmp/evil.py\n')
    await symlink(inside, join(etc, 'lldb_commands'))
  }
  return { sysroot, etc }
}

// protects=an editor secret outside the allowlist never reaches Cargo, rustc, the test listing or the capture, while the toolchain locators do; fails_when=the allowlist copies the whole environment or drops a Rust variable; no_claim=what Cargo itself reads from disk (CARGO_HOME files)
test('the Cargo environment keeps the allowlisted variables and never an editor secret', () => {
  // Arrange
  const editorEnvironment = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/learner',
    CARGO_HOME: '/Users/learner/.cargo',
    RUSTUP_TOOLCHAIN: '1.100.0',
    SSL_CERT_FILE: '/etc/ssl/cert.pem',
    CODEBOOK_SENTINEL_TOKEN: 'never-forwarded',
    NODE_OPTIONS: '--require /tmp/hook.js',
    LANG: '',
  }

  // Act
  const environment = buildRustEnvironment(editorEnvironment)

  // Assert
  assert.deepEqual(environment, {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/learner',
    CARGO_HOME: '/Users/learner/.cargo',
    RUSTUP_TOOLCHAIN: '1.100.0',
    SSL_CERT_FILE: '/etc/ssl/cert.pem',
  })
})

// protects=a toolchain older than 1.100 ships lldb_commands, and lldb-dap gets it sourced after the import as rust-lldb does, so String and Vec read as values there too (A4); fails_when=only the import is returned or the order is reversed; no_claim=that LLDB accepts the file (E1 measured 1.100 only)
test('an older toolchain loads its lldb_commands after the formatter import', async (context) => {
  // Arrange
  const { sysroot, etc } = await writeSysroot(context, { lldbCommands: 'file' })

  // Act
  const commands = await resolveRustPrettyPrinterCommands(sysroot, 'darwin')

  // Assert
  assert.deepEqual(commands, {
    scriptPath: join(etc, 'lldb_lookup.py'),
    initCommands: [
      `command script import "${join(etc, 'lldb_lookup.py')}"`,
      `command source -s 0 "${join(etc, 'lldb_commands')}"`,
    ],
  })
})

// protects=toolchain 1.100 has no lldb_commands and gets the import alone (no command naming a missing file); fails_when=a source command is added without the file; no_claim=LLDB's formatter registration
test('a toolchain without lldb_commands loads the formatter import alone', async (context) => {
  // Arrange
  const { sysroot, etc } = await writeSysroot(context)

  // Act
  const commands = await resolveRustPrettyPrinterCommands(sysroot, 'darwin')

  // Assert
  assert.deepEqual(commands?.initCommands, [
    `command script import "${join(etc, 'lldb_lookup.py')}"`,
  ])
})

// protects=an lldb_commands that is a link is never sourced into the debugger (a link can be swapped to any LLDB command file), even when it points inside the sysroot; fails_when=the regular-file check on lstat of the formatter file is dropped (the containment check passes a link inside the sysroot); no_claim=a file replaced inside the sysroot
test('an lldb_commands that is a link is not sourced', async (context) => {
  // Arrange
  const { sysroot, etc } = await writeSysroot(context, { lldbCommands: 'link' })

  // Act
  const commands = await resolveRustPrettyPrinterCommands(sysroot, 'darwin')

  // Assert
  assert.deepEqual(commands?.initCommands, [
    `command script import "${join(etc, 'lldb_lookup.py')}"`,
  ])
})

// protects=formatter files reached through a folder link out of the verified sysroot are never loaded into the debugger (they could run any Python or LLDB command); fails_when=the containment check of the canonical file against the canonical sysroot is dropped (lstat sees regular files there); no_claim=a link of the sysroot itself (it is resolved before the check)
test('formatter files behind a folder link out of the sysroot are not loaded', async (context) => {
  // Arrange
  const { sysroot } = await writeSysroot(context, {
    lldbCommands: 'file',
    etcOutside: true,
  })

  // Act
  const commands = await resolveRustPrettyPrinterCommands(sysroot, 'darwin')

  // Assert
  assert.equal(commands, undefined)
})

// protects=a sysroot path with a quote cannot break out of the quoted LLDB argument, so no formatter command is given at all; fails_when=the safe-path check is removed and the quote reaches initCommands; no_claim=other LLDB quoting rules
test('a sysroot path holding a quote gets no formatter command', async (context) => {
  // Arrange
  const { sysroot } = await writeSysroot(context, {
    prefix: 'codebook-sys"root-',
    lldbCommands: 'file',
  })

  // Act
  const commands = await resolveRustPrettyPrinterCommands(sysroot, 'darwin')

  // Assert
  assert.equal(commands, undefined)
})
