import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { rustBinConfigSchema } from '../rustBinConfigSchemas'
import { rustBinHelp } from '../rustBinHelp'
import { rustTestConfigSchema } from '../rustTestConfigSchemas'
import { rustTestHelp } from '../rustTestHelp'
import { answerBytesOf } from '../utils/foldToFit'
import { readHelpPage } from '../utils/readHelpPage'

/** Reads a file the extension package ships; tests run from `dist/tests`. */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

/** The help of each Rust profile, its declaration's fields and the new ones among them. */
const PROFILES = [
  {
    profile: 'rust-test',
    help: rustTestHelp,
    fields: Object.keys(rustTestConfigSchema.shape),
    added: ['cargoFolder', 'features', 'allFeatures', 'noDefaultFeatures'],
  },
  {
    profile: 'rust-bin',
    help: rustBinHelp,
    fields: Object.keys(rustBinConfigSchema.shape),
    added: [
      'cargoFolder',
      'features',
      'allFeatures',
      'noDefaultFeatures',
      'example',
    ],
  },
]

// protects=a chat that reads one page before a start learns that a vendored workspace, features and examples can be declared, and where; fails_when=the line leaves the first page, names a field the schema lacks, or pushes the page over what an editor shows at once
test('the first page of both Rust helps names the Cargo fields in one line and still fits one answer', async () => {
  for (const { profile, help, fields, added } of PROFILES) {
    // Act
    const uri = `codebook://help/${profile}`
    const page = (await readHelpPage(uri, async () => help())) as {
      rules: string[]
    }
    const lines = page.rules.filter((rule) => rule.includes(`${uri}/cargo`))
    const section = (await readHelpPage(`${uri}/cargo`, async () =>
      help(),
    )) as { cargo: object }

    // Assert
    assert.equal(lines.length, 1)
    assert.deepEqual(
      added.filter(
        (field) => !lines[0]?.includes(field) || !fields.includes(field),
      ),
      [],
    )
    assert.ok(
      answerBytesOf(page) <= 8_192,
      `${profile}: ${answerBytesOf(page)}`,
    )
    assert.equal(
      Buffer.byteLength(JSON.stringify(page, null, 2)) <= 8_192,
      true,
      profile,
    )
    assert.match(JSON.stringify(section.cargo), /buildState/)
  }
})

// protects=a learner reads how a vendored workspace, features and examples run, what a long first build shows and when it ends; fails_when=a later edit drops one of the sentences or states another limit
test('the README says how Cargo is called and what a long first build shows', async () => {
  // Arrange
  const readme = await readPackaged('README.md')

  // Act
  const missing = [
    '- **How your project calls Cargo (MCP API 1.66).** Cargo runs in the repository root.',
    'the chat declares its folder as `cargoFolder`. Cargo then runs in that folder, so its own `.cargo/config.toml` and `rust-toolchain.toml` apply',
    "are Cargo's `--features`, `--no-default-features` and `--all-features` for the tested package; `allFeatures` stands alone.",
    'A test file that belongs to another Cargo workspace of the repository is refused with the `cargoFolder` to declare.',
    'the status bar shows the same count, and the chat reads it as `rustTest.buildState`',
    "These lines are not the test's output: the chat's output tail and the replay leave them out.",
    'A build may take up to 20 minutes, and Codebook ends it earlier only when Cargo writes nothing for 5 minutes',
    'Stopping the run ends the build at once, with every process it started.',
    'a package inside the repository that the tested package depends on by path or through a `[patch]` in use, also when that package belongs to another Cargo workspace',
    'A file belongs to the package whose `Cargo.toml` is the nearest above it',
    'nothing is built (`cargo-folder-changed`), and a new run asks again',
    'Your sources, build scripts and the rest of the Cargo configuration are read as they stand at the build',
    'A binary or example whose `required-features` are off is refused before the dialog with the list to declare',
    'A stop in a package that Cargo reaches through a link to its folder is refused the same way, with the path of the link',
    'unless the package around it takes the file in with `#[path]`',
    'which executes nothing of the project',
    'a stop in one that was not compiled ends the run before the test starts (`breakpoint-unbound`)',
    "with Cargo's sentence and the list to declare",
    'Codebook compiles such a dependency, like every package with a stop, without optimization',
    '`example` runs an example of a package (`cargo run --example <name>`) instead of a binary; Codebook never chooses one by itself',
  ].filter((sentence) => !readme.includes(sentence))

  // Assert
  assert.deepEqual(missing, [])
})
