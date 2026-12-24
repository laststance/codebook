import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { readSwiftcArguments } from '../utils/readSwiftcArguments'

import {
  type SwiftRepository,
  swiftRepository,
} from './utils/swiftRepositoryFixture'

const repositories: SwiftRepository[] = []
afterEach(async () => {
  for (const repository of repositories.splice(0)) await repository.remove()
})

/** Reads one `swiftc` call made in the root of a fresh repository. */
async function read(...argv: string[]) {
  const repository = await swiftRepository()
  repositories.push(repository)
  const { root } = repository
  const plan = await readSwiftcArguments({ cwd: root, argv }, root)
  const relative = (text: string) => text.replace(root, '<repo>')
  return {
    ...plan,
    cwd: relative(plan.cwd),
    sources: plan.sources.map(relative),
    flags: plan.flags.map(relative),
  }
}

/** The reason and the argument a refused call is told. */
async function refusalOf(...argv: string[]) {
  const error: unknown = await read(...argv).then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  assert.ok(typeof error === 'object' && error !== null && 'details' in error)
  return error.details
}

// Protects from: the debug build differing from the project's build in language mode, module name or search folders.
test("the project's own flags are kept, with folders made absolute, and its output and debug flags are replaced", async () => {
  // Act
  const plan = await read(
    '-wmo',
    '-g',
    '-Onone',
    '-swift-version',
    '5',
    '-I',
    'Modules',
    '-DDEBUG',
    '-framework',
    'AppKit',
    '-Xlinker',
    '-rpath',
    '-Xlinker',
    '@executable_path',
    '-Xcc',
    '-DSHOP=1',
    'Sources/Price.swift',
    'Tests/main.swift',
    '-j8',
    '-o',
    '/tmp/x/price-tests',
  )

  // Assert
  assert.deepEqual(plan, {
    cwd: '<repo>',
    sources: ['<repo>/Sources/Price.swift', '<repo>/Tests/main.swift'],
    flags: [
      '-wmo',
      '-swift-version',
      '5',
      '-I',
      '<repo>/Modules',
      '-DDEBUG',
      '-framework',
      'AppKit',
      '-Xlinker',
      '-rpath',
      '-Xlinker',
      '@executable_path',
      '-Xcc',
      '-DSHOP=1',
    ],
    programName: 'price-tests',
    output: '/tmp/x/price-tests',
  })
})

// Protects from: wrong values shown as real ones, which an optimized program gives the debugger.
test('an optimized build is refused', async () => {
  for (const flag of ['-O', '-Osize', '-Ounchecked'])
    assert.deepEqual(await refusalOf(flag, 'Sources/Price.swift'), {
      reason: 'optimized',
      sideEffects: 'partial',
      argument: flag,
    })
})

// Protects from: a flag that writes files into the repository, or builds something else than a program for this Mac.
test('a flag Codebook does not know, a module output and another target are refused by name', async () => {
  assert.deepEqual(
    await refusalOf(
      '-emit-module-path',
      'x.swiftmodule',
      'Sources/Price.swift',
    ),
    {
      reason: 'unsupported-argument',
      sideEffects: 'partial',
      argument: '-emit-module-path',
    },
  )
  assert.deepEqual(await refusalOf('-Xlinker', '-map', 'Sources/Price.swift'), {
    reason: 'unsupported-argument',
    sideEffects: 'partial',
    argument: '-Xlinker -map',
  })
  assert.deepEqual(
    await refusalOf('-Xcc', '-serialize-diagnostics', 'Sources/Price.swift'),
    {
      reason: 'unsupported-argument',
      sideEffects: 'partial',
      argument: '-Xcc -serialize-diagnostics',
    },
  )
  assert.deepEqual(
    await refusalOf('-target', 'arm64-apple-ios18.0', 'Sources/Price.swift'),
    {
      reason: 'unsupported-argument',
      sideEffects: 'partial',
      argument: '-target arm64-apple-ios18.0',
    },
  )
})

// Protects from: a compile of a file the command generated and removed, or of one outside the opened project.
test('an input that is no file of the repository is refused', async () => {
  assert.deepEqual(await refusalOf('Sources/Price.swift', '/etc/hosts.swift'), {
    reason: 'input-outside-repository',
    sideEffects: 'partial',
    input: 'hosts.swift',
  })
})
