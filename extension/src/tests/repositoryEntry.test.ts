import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { repositoryEntryPathSchema } from '../repositoryConfigSchemas'
import { Cdp } from '../runtimeSupport/cdp'
import { prepareRepositoryInputs } from '../utils/prepareRepositoryInputs'
import { resolveNextClientManifest } from '../utils/resolveNextClientManifest'

for (const path of ['/login', '/invoices/42/edit?tab=details', '/'])
  test(`same-origin entry ${path} is accepted`, () => {
    assert.equal(repositoryEntryPathSchema.parse(path), path)
  })
for (const path of [
  'https://elsewhere.invalid',
  '//elsewhere.invalid',
  '/\\elsewhere.invalid',
  '/a/../b',
  '/%2e%2e/b',
  '/a%2fb',
  '/a%5cb',
  '/a#fragment',
  '/a\nb',
  '/a%0ab',
  '/a%00b',
  '/a%7fb',
])
  test(`entry ${JSON.stringify(path)} cannot escape its declared local route`, () => {
    assert.equal(repositoryEntryPathSchema.safeParse(path).success, false)
  })

test('non-root route discovery selects the compiled page instead of assuming the root manifest', () => {
  // Arrange
  const routes = { '/page': 'app/page.js', '/login/page': 'app/login/page.js' }
  // Act / Assert
  assert.deepEqual(
    resolveNextClientManifest(routes, '/login?callbackUrl=%2Fdashboard'),
    {
      key: '/login/page',
      path: '.next/dev/server/app/login/page_client-reference-manifest.js',
    },
  )
})

test('route groups and dynamic parameters resolve through their actual generated manifest paths', () => {
  // Arrange
  const routes = {
    '/(accounts)/users/[id]/page': 'app/(accounts)/users/[id]/page.js',
    '/docs/[...slug]/page': 'app/docs/[...slug]/page.js',
    '/help/[[...slug]]/page': 'app/help/[[...slug]]/page.js',
  }
  // Act / Assert
  assert.equal(
    resolveNextClientManifest(routes, '/users/42').key,
    '/(accounts)/users/[id]/page',
  )
  assert.equal(
    resolveNextClientManifest(routes, '/docs/getting/started').key,
    '/docs/[...slug]/page',
  )
  assert.equal(
    resolveNextClientManifest(routes, '/help').key,
    '/help/[[...slug]]/page',
  )
  assert.throws(() => resolveNextClientManifest(routes, '/docs'), /no unique/)
})

test('ambiguous or escaped generated route paths never select an arbitrary source manifest', () => {
  // Arrange / Act / Assert
  assert.throws(
    () =>
      resolveNextClientManifest(
        {
          '/(a)/login/page': 'app/(a)/login/page.js',
          '/(b)/login/page': 'app/(b)/login/page.js',
        },
        '/login',
      ),
    /no unique/,
  )
  assert.throws(
    () =>
      resolveNextClientManifest(
        { '/login/page': 'app/../../elsewhere/page.js' },
        '/login',
      ),
    /no unique/,
  )
  assert.equal(
    resolveNextClientManifest(
      {
        '/users/[id]/page': 'app/users/[id]/page.js',
        '/users/new/page': 'app/users/new/page.js',
      },
      '/users/new',
    ).key,
    '/users/new/page',
  )
})

// Value: protects=an App run takes the page Next serves when two App routes match, the static first segment winning; fails_when=the pair is refused as no unique page or /[x]/b is taken; why_new=Cycle 0066 task 17 (this test pinned the old additive score's tie as no unique page, but Next serves /a/[y], so the expectation changed with task 19's segment precedence); seam=none; no_claim=a real App dev server
test('the App route matcher takes /a/[y] over /[x]/b for /a/b, the page Next serves', () => {
  // Arrange
  const routes = {
    '/a/[y]/page': 'app/a/[y]/page.js',
    '/[x]/b/page': 'app/[x]/b/page.js',
  }
  // Act
  const page = resolveNextClientManifest(routes, '/a/b')
  // Assert
  assert.deepEqual(page, {
    key: '/a/[y]/page',
    path: '.next/dev/server/app/a/[y]/page_client-reference-manifest.js',
  })
})

// Value: protects=an App catch-all with a static first segment wins over a dynamic first segment followed by a static one, as Next serves it; fails_when=the additive score picks /[x]/b because it counts more static segments; why_new=Cycle 0066 task 19 (resolveNextClientManifest's additive score differed from Next's segment precedence); seam=none; no_claim=a real App dev server
test('the App route matcher takes /a/[...r] over /[x]/b for /a/b, deciding at the first differing segment', () => {
  // Arrange
  const routes = {
    '/a/[...r]/page': 'app/a/[...r]/page.js',
    '/[x]/b/page': 'app/[x]/b/page.js',
  }
  // Act
  const page = resolveNextClientManifest(routes, '/a/b')
  // Assert
  assert.equal(page.key, '/a/[...r]/page')
})

// Value: protects=two App routes of equal precedence, a pair Next refuses, are refused instead of one being picked; fails_when=the matcher picks the page, as the additive score did, or the optional catch-all; why_new=Cycle 0066 task 19 (a pair Next refuses is refused under segment precedence); seam=none; no_claim=none
test('the App route matcher refuses a page beside an optional catch-all that also matches its path, as Next does', () => {
  // Arrange
  const routes = {
    '/help/page': 'app/help/page.js',
    '/help/[[...slug]]/page': 'app/help/[[...slug]]/page.js',
  }
  // Act / Assert
  assert.throws(() => resolveNextClientManifest(routes, '/help'), {
    message:
      'Selected route has no unique compiled Next page. Check its path and redirects.',
  })
})

/** Runs the emitted fixed DOM functions against retained node identities through the real CDP transport. @example const controls = inputHarness(); await controls.prepare() */
function inputHarness() {
  let active: Input | undefined,
    selected: Input | undefined,
    replacements = false,
    pageOrigin = 'http://127.0.0.1:4000',
    obscured = false,
    duplicates = false,
    disconnected = false
  const commands: string[] = [],
    released: string[] = []
  class Input {
    type = 'email'
    value = ''
    disabled = false
    readOnly = false
    isConnected = true
    getBoundingClientRect() {
      return { x: 0, y: 0, width: 100, height: 30 }
    }
    contains() {
      return false
    }
    closest(): null {
      return null
    }
    focus(): void {
      active = this
    }
    select(): void {}
  }
  const original = new Input(),
    replacement = new Input()
  selected = original
  const environment = {
    innerWidth: 1280,
    innerHeight: 720,
    HTMLInputElement: Input,
    HTMLTextAreaElement: class {},
    location: {
      get origin() {
        return pageOrigin
      },
    },
    document: {
      querySelectorAll: () =>
        duplicates ? [selected, replacement] : [selected],
      get activeElement() {
        return active
      },
      elementFromPoint: () => (obscured ? replacement : selected),
    },
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    }),
  }
  class Socket extends EventTarget {
    send(value: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      const message: {
        id: number
        method: string
        params: {
          expression?: string
          functionDeclaration?: string
          arguments?: { value: unknown }[]
          text?: string
          objectId?: string
        }
      } = JSON.parse(String(value))
      commands.push(message.method)
      let result: unknown
      if (message.method === 'Runtime.evaluate') {
        const node = runInNewContext(message.params.expression!, environment)
        result = {
          result:
            node === original
              ? { type: 'object', subtype: 'node', objectId: 'owned-node' }
              : { type: 'undefined' },
        }
      } else if (message.method === 'Runtime.callFunctionOn') {
        const value = runInNewContext(
          `(${message.params.functionDeclaration}).call(element, input)`,
          {
            ...environment,
            element: original,
            input: message.params.arguments![0]!.value,
          },
        )
        result = { result: { type: 'object', value } }
      } else if (message.method === 'Input.insertText') {
        if (disconnected) {
          this.close()
          return
        }
        original.value = message.params.text!
        if (replacements) {
          selected = replacement
          replacement.value = message.params.text!
          active = replacement
        }
        result = {}
      } else if (message.method === 'Runtime.releaseObject') {
        released.push(message.params.objectId!)
        result = {}
      } else throw new Error(`Unexpected command ${message.method}`)
      this.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({ id: message.id, result }),
        }),
      )
    }
    close(): void {
      this.dispatchEvent(new Event('close'))
    }
  }
  const cdp = new Cdp(new Socket(), () => {})
  return {
    commands,
    released,
    original,
    close: (): void => cdp.close(),
    replaceOnInsert: (): void => {
      replacements = true
    },
    foreign: (): void => {
      pageOrigin = 'http://foreign.invalid'
    },
    pageAt: (origin: string): void => {
      pageOrigin = origin
    },
    obscure: (): void => {
      obscured = true
    },
    duplicate: (): void => {
      duplicates = true
    },
    disconnectOnInsert: (): void => {
      disconnected = true
    },
    prepare: (assertCurrent = (): void => {}): Promise<void> =>
      prepareRepositoryInputs(
        cdp,
        [{ selector: '#email', text: 'invalid@example.invalid' }],
        ['http://localhost:4000', 'http://127.0.0.1:4000', 'http://[::1]:4000'],
        assertCurrent,
      ),
  }
}

test('input preparation inserts text once and releases its exact retained node', async () => {
  // Arrange
  const input = inputHarness()
  // Act
  await input.prepare()
  input.close()
  // Assert
  assert.equal(input.original.value, 'invalid@example.invalid')
  assert.deepEqual(input.released, ['owned-node'])
  assert.deepEqual(input.commands, [
    'Runtime.evaluate',
    'Runtime.callFunctionOn',
    'Input.insertText',
    'Runtime.callFunctionOn',
    'Runtime.releaseObject',
  ])
})

for (const failure of ['foreign', 'obscure', 'duplicate'] as const)
  test(`${failure} input ownership prevents text dispatch`, async () => {
    // Arrange
    const input = inputHarness()
    input[failure]()
    // Act / Assert
    await assert.rejects(input.prepare())
    input.close()
    assert.equal(input.commands.includes('Input.insertText'), false)
  })

test('a replaced control cannot inherit the original node identity even with matching text', async () => {
  // Arrange
  const input = inputHarness()
  input.replaceOnInsert()
  // Act / Assert
  await assert.rejects(input.prepare(), /unique-text-control-required/)
  input.close()
  assert.equal(
    input.commands.filter((command) => command === 'Input.insertText').length,
    1,
  )
  assert.deepEqual(input.released, ['owned-node'])
})

test('a disconnected input has no automatic retry or fabricated successful preparation', async () => {
  // Arrange
  const input = inputHarness()
  input.disconnectOnInsert()
  // Act / Assert
  await assert.rejects(input.prepare(), /disconnected/)
  input.close()
  assert.equal(
    input.commands.filter((command) => command === 'Input.insertText').length,
    1,
  )
})

test('cancellation before target acquisition sends no browser operation', async () => {
  // Arrange
  const input = inputHarness()
  // Act / Assert
  await assert.rejects(
    input.prepare(() => {
      throw new Error('Cancelled')
    }),
    /Cancelled/,
  )
  input.close()
  assert.deepEqual(input.commands, [])
})

// Value: protects=input preparation accepts the page on any loopback name of the owned port and refuses another port (D65, F426); fails_when=the in-page origin check compares one exact host; why_new=the browser now opens localhost while the server reports 127.0.0.1; seam=the emitted page functions run against a fake location; no_claim=a real page
for (const pageOrigin of ['http://localhost:4000', 'http://[::1]:4000'])
  test(`input preparation types into a page at ${pageOrigin}`, async () => {
    // Arrange
    const input = inputHarness()
    input.pageAt(pageOrigin)

    // Act
    await input.prepare()
    input.close()

    // Assert
    assert.equal(input.original.value, 'invalid@example.invalid')
  })

test('input preparation refuses a page on another port of the same host', async () => {
  // Arrange
  const input = inputHarness()
  input.pageAt('http://localhost:4001')

  // Act / Assert
  await assert.rejects(input.prepare())
  input.close()
  assert.equal(input.commands.includes('Input.insertText'), false)
})
