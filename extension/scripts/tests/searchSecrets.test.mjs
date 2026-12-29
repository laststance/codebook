import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const SEARCH = fileURLToPath(
  new URL('../../../tools/qa-vm/guest/search-secrets.py', import.meta.url),
)
const onlyWithPython = { skip: process.platform === 'win32' }

const search = (...args) =>
  new Promise((resolve) => {
    execFile(
      'python3',
      ['-I', SEARCH, ...args],
      { timeout: 50_000 },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
    )
  })

/** Makes a repository with one setting and an empty storage folder. */
async function trialOf(context) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-search-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  const repository = join(folder, 'repository')
  const storage = join(folder, 'storage')
  await mkdir(repository)
  await mkdir(storage)
  await writeFile(join(repository, '.env'), 'SHOP=door / window\n')
  await writeFile(join(storage, 'study.json'), '{"title":"The door"}')
  return { repository, storage }
}

// Value: protects=the claim after a trial that no typed password stands in the saved files; fails_when=a word that was saved URL-encoded and compressed is missed, or its value is printed; no_claim=pictures
test(
  'a typed word is found URL-encoded in a compressed file, and is not printed',
  onlyWithPython,
  async (context) => {
    // Arrange
    const { repository, storage } = await trialOf(context)
    await writeFile(
      join(storage, 'request.gz'),
      gzipSync('name=Aiko&word=tea+%26+milk'),
    )

    // Act
    const found = await search(repository, storage, '--word', 'tea & milk')

    // Assert
    assert.equal(found.code, 1)
    assert.match(found.stdout, /HELD typed word 1 1 files/)
    assert.doesNotMatch(found.stdout, /milk/)
  },
)

// Value: protects=the same claim from a search that looked nowhere; fails_when=a folder that is not there passes as a clean one; no_claim=a wrong folder that exists
test(
  'a clean storage passes, and a folder that is not there does not',
  onlyWithPython,
  async (context) => {
    // Arrange
    const { repository, storage } = await trialOf(context)

    // Act
    const [clean, absent] = await Promise.all([
      search(repository, storage),
      search(repository, join(storage, 'agent')),
    ])

    // Assert
    assert.equal(clean.code, 0, clean.stderr)
    assert.equal(absent.code, 1)
  },
)

// Value: protects=a password with a number sign: it is looked for as a whole; fails_when=it is cut at the sign and passes as too short; no_claim=settings over several lines
test(
  'a quoted secret that holds a number sign is found',
  onlyWithPython,
  async (context) => {
    // Arrange
    const { repository, storage } = await trialOf(context)
    await writeFile(join(repository, '.env.local'), 'WORD="tea#milk#sugar" # x')
    await writeFile(join(storage, 'chat.txt'), 'it is tea#milk#sugar')

    // Act
    const found = await search(repository, storage)

    // Assert
    assert.equal(found.code, 1)
    assert.match(found.stdout, /HELD \.env\.local:WORD/)
  },
)

// Value: protects=a PHP project's test secrets, in whichever order its file writes them; fails_when=an entry with the value first is not looked for; no_claim=a file that is no XML
test(
  'a secret of phpunit.xml is found when its value stands before its name',
  onlyWithPython,
  async (context) => {
    // Arrange
    const { repository, storage } = await trialOf(context)
    await writeFile(
      join(repository, 'phpunit.xml'),
      '<phpunit><php><env value="お茶とミルク &amp; 砂糖" name="WORD"/></php></phpunit>',
    )
    await writeFile(
      join(storage, 'chat.json'),
      JSON.stringify({ text: 'お茶とミルク & 砂糖' }),
    )

    // Act
    const found = await search(repository, storage)

    // Assert
    assert.equal(found.code, 1)
    assert.match(found.stdout, /HELD phpunit\.xml:WORD/)
  },
)
