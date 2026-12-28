import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeViteServerRuntime } from '../utils/describeViteServerRuntime'
import { proveServerSourceMaps } from '../utils/proveServerSourceMaps'
import {
  viteServerCodeRefusal,
  viteServerPathRefusal,
} from '../viteServerRefusals'

/** Vite's own check, as the stand-in environments answer it. */
const isRunnable = (environment: unknown): boolean =>
  typeof environment === 'object' &&
  environment !== null &&
  'runner' in environment

// Protects from: the page's own environment, which Vite never runs, refusing every app, or a framework's second server environment being overlooked.
test('every environment but the page counts, and Vite says which of them it runs itself', () => {
  // Arrange
  const environments = {
    client: { config: { consumer: 'client' } },
    ssr: { config: { consumer: 'server' }, runner: {} },
    rsc: { config: { consumer: 'server' } },
  }
  // Act
  const runtime = describeViteServerRuntime(
    environments,
    ['vite:json', 'vite-plugin-cloudflare:dev'],
    isRunnable,
  )
  // Assert
  assert.deepEqual(runtime, {
    environments: [
      { name: 'ssr', inProcess: true },
      { name: 'rsc', inProcess: false },
    ],
    foreignRuntimes: ['the Cloudflare plugin'],
  })
})

// Protects from: a Vite too old to say where its server code runs being trusted, so the stop is armed and never pauses.
test('a server stop is refused when nothing proves where the server code runs', () => {
  // Arrange
  const inProcess = {
    environments: [{ name: 'ssr', inProcess: true }],
    foreignRuntimes: [],
  }
  const unknown = describeViteServerRuntime(
    { ssr: { config: { consumer: 'server' }, runner: {} } },
    [],
    undefined,
  )
  // Act
  const reasons = [inProcess, unknown, undefined].map(
    (runtime) => viteServerCodeRefusal(runtime)?.details?.reason,
  )
  // Assert
  assert.deepEqual(reasons, [
    undefined,
    'server-code-outside-vite',
    'server-code-outside-vite',
  ])
})

// Protects from: a server stop in an app on Vite 4 or 5 being armed although nothing can prove the line that ran, or being refused as code that runs elsewhere.
test('a server stop with a Vite that knows no environments is refused for its version', () => {
  // Arrange
  const olderVite = describeViteServerRuntime({}, ['vite:json'], undefined)
  // Act
  const refusal = viteServerCodeRefusal(olderVite)
  // Assert
  assert.equal(refusal?.code, 'VITE_UNSUPPORTED')
  assert.equal(refusal?.details?.reason, 'server-stop-vite-version')
  assert.match(refusal?.message ?? '', /older than 6/)
})

// Protects from: an app on Cloudflare's plugin being told only that it is not supported, with no name to look for.
test('server code in workerd is refused with the name of what runs it', () => {
  // Arrange
  const runtime = {
    environments: [{ name: 'worker', inProcess: false }],
    foreignRuntimes: ['the Cloudflare plugin'],
  }
  // Act
  const refusal = viteServerCodeRefusal(runtime)
  // Assert
  assert.equal(refusal?.code, 'VITE_UNSUPPORTED')
  assert.match(refusal.message, /the Cloudflare plugin runs it in workerd/)
})

// Protects from: an app in an ordinary folder losing its server stops, or a folder with another kind of white space being let through.
test('only white space in the path of a server stop refuses it', () => {
  // Arrange
  const paths = [
    '/work/shop/src/db.ts',
    '/work/プロジェクト/src/routes/(app)/[id]/+page.server.ts',
    '/work/My Shop/src/db.ts',
    '/work/shop\u00a0old/src/db.ts',
  ]
  // Act
  const reasons = paths.map(
    (path) => viteServerPathRefusal(path, 'src/db.ts')?.details?.reason,
  )
  // Assert
  assert.deepEqual(reasons, [
    undefined,
    undefined,
    'server-stop-path-with-space',
    'server-stop-path-with-space',
  ])
})

/**
 * Gives a server environment that writes a module's map as Vite does: into the shared result, at the first fetch, shifted by what that caller named.
 * @returns The environment and the comments it ends the module with.
 * @example const environment = viteEnvironment()
 */
function viteEnvironment() {
  const transformResult = {
    code: 'work()\nrest()',
    map: { mappings: 'AAAA;AACA' },
  }
  return {
    moduleGraph: { getModuleById: () => ({ transformResult }) },
    fetchModule: async (
      _url: string,
      _importer?: string,
      options: { startOffset?: number } = {},
    ): Promise<{ id: string; code: string }> => {
      if (!transformResult.code.includes('sourceMappingSource')) {
        const map = {
          version: 3,
          sources: ['a.ts'],
          mappings:
            ';'.repeat(options.startOffset ?? 0) + transformResult.map.mappings,
        }
        transformResult.code += `\n//# sourceURL=/repo/a.ts\n//# sourceMappingSource=vite-generated\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`
      }
      return { id: '/repo/a.ts', code: transformResult.code }
    },
  }
}

/** Reads the inline map of a module's code. @example mapOf(code).mappings // => ';;;AAAA' */
function mapOf(code: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(/base64,(\S+)/.exec(code)![1]!, 'base64').toString('utf8'),
  )
}

// Protects from: a plugin that reads a module first leaving a source map three lines off for the module runner, and that plugin getting another module than before.
test('the module runner gets the map with its own shift and the proof of it, whoever fetched the module first', async () => {
  // Arrange
  const environment = viteEnvironment()
  proveServerSourceMaps({ ssr: environment, client: {} })
  // Act
  const plugin = await environment.fetchModule('/a.ts', '/b.ts')
  const runner = await environment.fetchModule('/a.ts', undefined, {
    startOffset: 3,
  })
  // Assert
  assert.deepEqual(mapOf(plugin.code), {
    version: 3,
    sources: ['a.ts'],
    mappings: 'AAAA;AACA',
  })
  assert.deepEqual(mapOf(runner.code), {
    version: 3,
    sources: ['a.ts'],
    mappings: ';;;AAAA;AACA',
    x_codebook: { addedLines: 3, moduleLines: 1 },
  })
  assert.equal(
    runner.code.replace(/base64,\S+/, ''),
    plugin.code.replace(/base64,\S+/, ''),
  )
})

// Protects from: the proof standing beside a map of another version of the module, after an edit while it was fetched.
test('a module whose transform changed meanwhile stays without the proof', async () => {
  // Arrange
  const environment = viteEnvironment()
  const stale = {
    ...environment,
    moduleGraph: {
      getModuleById: () => ({
        transformResult: { code: 'other()', map: { mappings: 'AAAA' } },
      }),
    },
  }
  proveServerSourceMaps({ ssr: stale })
  // Act
  const { code } = await stale.fetchModule('/a.ts', undefined, {
    startOffset: 3,
  })
  // Assert
  assert.equal('x_codebook' in mapOf(code), false)
})
