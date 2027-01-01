import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { readGuardedRequest } from '../configuredBrowserRun/guardRequest'
import {
  guardHitVerdictOf,
  type GuardedRequest,
} from '../utils/guardHitVerdictOf'
import { guardNameOf } from '../utils/guardNameOf'
import type { PageStopHitVerdict } from '../utils/pageStopHitVerdictOf'

const ORIGIN = 'http://localhost:3000'
const isOrders = (address: string): boolean =>
  new URL(address, ORIGIN).pathname === '/orders'

const VISIT = { kind: 'document', address: `${ORIGIN}/orders?tab=new` } as const
const FOLLOWED = { kind: 'flight', address: `${ORIGIN}/orders` } as const
const FETCHED = { address: `${ORIGIN}/orders`, isPrefetch: false }
const AHEAD = { address: `${ORIGIN}/orders`, isPrefetch: true }

for (const { says, hit, verdict } of [
  {
    says: 'the visit of the declared page, whatever else asked for that address',
    hit: {
      served: {
        address: `${ORIGIN}/orders?tab=new`,
        isPrefetch: false,
        destination: 'document',
        cookies: '',
      },
      requests: [VISIT],
      beside: [FETCHED, AHEAD],
    },
    verdict: {
      action: 'pause',
      address: `${ORIGIN}/orders?tab=new`,
      basis: 'navigation',
    },
  },
  {
    says: 'the visit of another page',
    hit: {
      served: { address: `${ORIGIN}/help`, isPrefetch: false, cookies: '' },
      requests: [VISIT],
      beside: [],
    },
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'a prefetch of the declared page',
    hit: {
      served: { address: `${ORIGIN}/orders`, isPrefetch: true, cookies: '' },
      requests: [FOLLOWED],
      beside: [AHEAD],
    },
    verdict: { action: 'resume', reason: 'no-visit' },
  },
  {
    says: 'an image at the address of the page',
    hit: {
      served: {
        address: `${ORIGIN}/orders`,
        destination: 'image',
        cookies: '',
      },
      requests: [VISIT],
      beside: [],
    },
    verdict: { action: 'resume', reason: 'no-visit' },
  },
  {
    says: 'a request for the page that the browser never reported',
    hit: {
      served: {
        address: `${ORIGIN}/orders`,
        destination: 'empty',
        cookies: '',
      },
      requests: [],
      beside: [],
    },
    verdict: { action: 'resume', reason: 'no-visit' },
  },
  {
    says: 'the page that Next fetches for itself after an action, known by the server alone',
    hit: {
      served: {
        address: `${ORIGIN}/orders`,
        destination: 'empty',
        cookies: '',
      },
      requests: [{ kind: 'action', address: `${ORIGIN}/sign-in` }],
      beside: [],
    },
    verdict: { action: 'pause', address: `${ORIGIN}/orders`, basis: 'route' },
  },
  {
    says: 'the page after an action, or a request that the page made beside it',
    hit: {
      served: {
        address: `${ORIGIN}/orders`,
        destination: 'empty',
        cookies: '',
      },
      requests: [{ kind: 'action', address: `${ORIGIN}/settings` }],
      beside: [FETCHED],
    },
    verdict: {
      action: 'pause',
      address: `${ORIGIN}/orders`,
      basis: 'unconfirmed',
    },
  },
  {
    says: 'a followed link while the page was fetched ahead, told apart by its headers',
    hit: {
      served: {
        address: `${ORIGIN}/orders`,
        isPrefetch: false,
        destination: 'empty',
        cookies: '',
      },
      requests: [FOLLOWED],
      beside: [AHEAD],
    },
    verdict: {
      action: 'pause',
      address: `${ORIGIN}/orders`,
      basis: 'navigation',
    },
  },
  {
    says: 'a visit or a prefetch, which nobody can tell apart behind an await',
    hit: {
      served: {
        address: `${ORIGIN}/orders`,
        destination: 'empty',
        cookies: '',
      },
      requests: [FOLLOWED],
      beside: [AHEAD],
    },
    verdict: {
      action: 'pause',
      address: `${ORIGIN}/orders`,
      basis: 'unconfirmed',
    },
  },
  {
    says: 'the one document of the visit, behind an await in Next 14',
    hit: {
      served: { destination: 'document', cookies: '' },
      requests: [VISIT],
      beside: [],
    },
    verdict: {
      action: 'pause',
      address: `${ORIGIN}/orders?tab=new`,
      basis: 'navigation',
    },
  },
  {
    says: 'some fetch, behind an await in Next 14',
    hit: {
      served: { destination: 'empty', cookies: '' },
      requests: [FOLLOWED],
      beside: [],
    },
    verdict: {
      action: 'pause',
      address: `${ORIGIN}/orders`,
      basis: 'unconfirmed',
    },
  },
  {
    says: 'an unnamed request while another page alone was asked for',
    hit: {
      served: { cookies: '' },
      requests: [{ kind: 'flight', address: `${ORIGIN}/help` }],
      beside: [],
    },
    verdict: { action: 'resume', reason: 'unnamed-request' },
  },
  {
    says: 'an image behind an await in Next 14, while the page is asked for',
    hit: {
      served: { destination: 'image', cookies: '' },
      requests: [FOLLOWED],
      beside: [],
    },
    verdict: { action: 'resume', reason: 'no-visit' },
  },
  {
    says: 'the document of another page, which Next 14 does not name',
    hit: {
      served: { destination: 'document', cookies: '' },
      requests: [FOLLOWED, { kind: 'document', address: `${ORIGIN}/sign-in` }],
      beside: [],
    },
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'a request that Next names nowhere, whose cookies nobody knows',
    hit: { served: {}, requests: [VISIT], beside: [] },
    verdict: { action: 'resume', reason: 'unread-request' },
  },
] satisfies {
  says: string
  hit: Parameters<typeof guardHitVerdictOf>[0]
  verdict: PageStopHitVerdict
}[])
  // Value: protects=a pause in the proxy is the learner's visit and no other request of the page, and what nobody can tell is said to be unknown; fails_when=the row's evidence is ignored or taken for another
  test(`a pause in the proxy that serves ${says}`, () => {
    // Act
    const answer = guardHitVerdictOf(hit, isOrders)

    // Assert
    assert.deepEqual(answer, verdict)
  })

for (const { path, next, name } of [
  { path: 'proxy.ts', next: undefined, name: 'proxy' },
  { path: 'src/proxy.ts', next: { nextVersion: '16.4.3' }, name: 'proxy' },
  { path: 'src/proxy.ts', next: { nextVersion: '15.5.9' }, name: undefined },
  { path: 'src/middleware.js', next: undefined, name: 'middleware' },
  {
    path: 'middleware.page.ts',
    next: { pageExtensions: ['page.ts'] },
    name: 'middleware',
  },
  { path: 'lib/middleware.ts', next: undefined, name: undefined },
  {
    path: 'src/middleware.ts',
    next: { sourceFolder: '' as const },
    name: undefined,
  },
  { path: 'proxy.config.ts', next: undefined, name: undefined },
])
  // Value: protects=a stop in the project's own proxy file is known as such without a word of the chat; fails_when=another file of that name counts, one of a Next version that knows none, or a project's own page extension does not
  test(`${path} ${next ? `with ${JSON.stringify(next)} ` : ''}is ${name ? `the project's ${name}` : 'an ordinary file'}`, () => {
    // Act / Assert
    assert.equal(guardNameOf(path, next), name)
  })

/** Runs an expression where the paused frame would, with the names in its reach. */
const evaluatedWith = (
  expression: string,
  names: Record<string, unknown>,
): unknown => runInNewContext(expression, names)

/** A channel whose frames hold the given names; a name out of reach throws as in the runtime. */
function serverWith(frames: Record<string, Record<string, unknown>>): {
  cdp: Parameters<typeof readGuardedRequest>[0]
  asked: { callFrameId: string; isPassive: boolean }[]
} {
  const asked: { callFrameId: string; isPassive: boolean }[] = []
  return {
    asked,
    cdp: {
      requestQuietly: async (
        _method: string,
        request: {
          callFrameId: string
          expression: string
          throwOnSideEffect: boolean
        },
      ) => {
        asked.push({
          callFrameId: request.callFrameId,
          isPassive: request.throwOnSideEffect,
        })
        return {
          result: {
            value: evaluatedWith(
              request.expression,
              frames[request.callFrameId] ?? {},
            ),
          },
        }
      },
    } as unknown as Parameters<typeof readGuardedRequest>[0],
  }
}

/** A pause whose frames stand in the named scripts. */
const pausedIn = (
  ...scripts: [callFrameId: string, scriptId: string][]
): Parameters<typeof readGuardedRequest>[1] =>
  ({
    callFrames: scripts.map(([callFrameId, scriptId]) => ({
      callFrameId,
      url: '',
      location: { scriptId, lineNumber: 0 },
    })),
  }) as unknown as Parameters<typeof readGuardedRequest>[1]

const SCRIPT_URLS = new Map([
  ['guard', 'webpack-internal:///(middleware)/./proxy.ts'],
  ['helper', 'webpack-internal:///(middleware)/./lib/guard.ts'],
  ['chunk', 'file:///shop/.next/dev/server/chunks/_1p._.js'],
  ['edge-chunk', 'file:///shop/.next/server/edge/chunks/_1p._.js'],
  [
    'adapter',
    'webpack-internal:///(middleware)/./node_modules/next/dist/esm/server/web/adapter.js',
  ],
])
const scriptUrlOf = (scriptId: string): string | undefined =>
  SCRIPT_URLS.get(scriptId)

// Value: protects=the request is read from Next's own function, and a function of the project with a parameter of the same name is never asked; fails_when=the nearest `params` is taken, or the read may run code of the page
test('before the first await, the request is read from the function of Next that called the proxy', async () => {
  // Arrange
  const { cdp, asked } = serverWith({
    own: {},
    helper: { params: { request: { url: 'http://localhost:3000/wrong' } } },
    adapter: {
      params: {
        handler: () => undefined,
        request: {
          url: 'http://localhost:3000/orders?tab=new',
          headers: { rsc: '1', 'sec-fetch-dest': 'empty', cookie: 'sid=1' },
        },
      },
    },
  })

  // Act
  const request = await readGuardedRequest(
    cdp,
    pausedIn(['own', 'guard'], ['helper', 'helper'], ['adapter', 'adapter']),
    scriptUrlOf,
  )

  // Assert
  assert.deepEqual(request, {
    address: 'http://localhost:3000/orders?tab=new',
    isPrefetch: false,
    isOwnRequest: false,
    destination: 'empty',
    cookies: 'sid=1',
  })
  assert.deepEqual(asked, [{ callFrameId: 'adapter', isPassive: true }])
})

for (const { runtime, script } of [
  { runtime: 'Node.js', script: 'chunk' },
  { runtime: 'Edge', script: 'edge-chunk' },
])
  // Value: protects=a proxy that Turbopack put into one script with Next's own code: functions of the project with `params` of their own are not taken for Next's, so the cookies are the visitor's, and a prefetch is no visit; fails_when=the nearest `params` is taken, by its request or by its handler alone, the script's address decides alone, or the scripts of one of the two runtimes are not known
  test(`in a script of the ${runtime} runtime that holds the project’s code and Next’s, the request is read from the one function that Next calls the proxy with`, async () => {
    // Arrange
    const { cdp } = serverWith({
      own: {},
      handlerOfItsOwn: {
        params: {
          handler: () => undefined,
          request: {
            url: 'http://localhost:3000/wrong',
            headers: new Headers(),
          },
        },
      },
      requestOfItsOwn: {
        params: {
          request: { url: 'http://localhost:3000/wrong', headers: {} },
        },
      },
      adapter: {
        params: {
          handler: () => undefined,
          request: {
            url: 'http://localhost:3000/orders',
            headers: { purpose: 'prefetch', 'user-agent': 'node (Codebook)' },
          },
        },
      },
    })

    // Act
    const request = await readGuardedRequest(
      cdp,
      pausedIn(
        ['own', script],
        ['handlerOfItsOwn', script],
        ['requestOfItsOwn', script],
        ['adapter', script],
      ),
      scriptUrlOf,
    )

    // Assert
    assert.deepEqual(plain(request), {
      address: 'http://localhost:3000/orders',
      isPrefetch: true,
      isOwnRequest: true,
      cookies: '',
    })
  })

/** Turbopack's Edge runtime as the inspector shows it: the function that takes new modules, its scopes, and in one of them the list of the loaded ones. */
function edgeRuntimeWith(
  listName: string,
  modules: unknown,
): Parameters<typeof readGuardedRequest>[0] {
  const closure = {
    name: '0',
    value: { description: 'Closure', objectId: 'closure' },
  }
  const properties: Record<string, unknown> = {
    push: {
      result: [],
      internalProperties: [{ name: '[[Scopes]]', value: { objectId: 'all' } }],
    },
    all: {
      result: [
        { name: '1', value: { description: 'Global', objectId: 'global' } },
        closure,
      ],
    },
    closure: {
      result: [
        { name: 'instantiateModule', value: { objectId: 'function' } },
        { name: listName, value: { objectId: 'list' } },
      ],
    },
  }
  return {
    requestQuietly: async (
      method: string,
      request: Record<string, string>,
    ): Promise<unknown> => {
      if (method === 'Runtime.getProperties')
        return properties[request['objectId']!]
      if (method === 'Runtime.callFunctionOn' && request['objectId'] === 'list')
        return {
          result: {
            value: runInNewContext(
              `(${request['functionDeclaration']}).call(modules)`,
              { modules },
            ),
          },
        }
      return request['expression']?.includes('TURBOPACK')
        ? { result: { objectId: 'push' } }
        : { result: {} }
    },
  } as unknown as Parameters<typeof readGuardedRequest>[0]
}

for (const { says, listName, listOf } of [
  {
    says: 'a map, from Next 16.5 on',
    listName: 'moduleCache',
    listOf: (modules: Record<string, unknown>) =>
      new Map(Object.entries(modules)),
  },
  {
    says: 'an object, before',
    listName: 'devModuleCache',
    listOf: (modules: Record<string, unknown>) => modules,
  },
])
  // Value: protects=a stop behind an await in middleware.ts on the Edge runtime of Turbopack, which has no way to Next's store by name; fails_when=its request stays unknown, so that the line goes on; no_claim=the names inside the runtime (measured with Next 15.5.9 to 16.6 canary)
  test(`on Turbopack’s Edge runtime the store is found among the loaded modules, which are ${says}`, async () => {
    // Arrange
    const cdp = edgeRuntimeWith(
      listName,
      listOf({
        '[project]/lib/session.ts [middleware-edge] (ecmascript)': {
          exports: { maySee: () => true },
        },
        '[project]/node_modules/next/dist/esm/server/app-render/work-unit-async-storage-instance.js [middleware-edge] (ecmascript)':
          {
            namespaceObject: {
              workUnitAsyncStorageInstance: storeOf({ url: address, headers }),
            },
          },
      }),
    )

    // Act
    const answer = await readGuardedRequest(
      cdp,
      pausedIn(['own', 'guard']),
      scriptUrlOf,
    )

    // Assert
    assert.deepEqual(plain(answer), {
      isOwnRequest: false,
      address: 'http://localhost/orders?tab=new',
      destination: 'document',
      cookies: 'sid=1; theme=dark',
    })
  })

/** A value of another realm as one of this. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

/** Next's store of a request, as each version keeps it. */
const storeOf = (store: unknown): { getStore(): unknown } => ({
  getStore: () => store,
})
const headers = new Map([
  ['sec-fetch-dest', 'document'],
  ['cookie', 'sid=1; theme=dark'],
])
const address = { pathname: '/orders', search: '?tab=new' }

for (const { says, names, request } of [
  {
    says: 'on the Node.js runtime',
    names: {
      require: Object.assign(
        () => {
          throw new Error('Nothing is loaded for the question.')
        },
        {
          resolve: (name: string) => `/app/node_modules/${name}`,
          cache: {
            '/app/node_modules/next/dist/server/app-render/work-unit-async-storage.external.js':
              {
                exports: {
                  workUnitAsyncStorage: storeOf({ url: address, headers }),
                },
              },
          },
        },
      ),
    },
    request: {
      address: 'http://localhost/orders?tab=new',
      destination: 'document',
      isOwnRequest: false,
      cookies: 'sid=1; theme=dark',
    },
  },
  {
    says: 'in a script of Turbopack that has no `require` of its own',
    names: {
      process: {
        mainModule: {
          require: (name: string) =>
            name ===
            'next/dist/server/app-render/work-unit-async-storage.external.js'
              ? { workUnitAsyncStorage: storeOf({ url: address, headers }) }
              : undefined,
        },
      },
    },
    request: {
      address: 'http://localhost/orders?tab=new',
      destination: 'document',
      isOwnRequest: false,
      cookies: 'sid=1; theme=dark',
    },
  },
  {
    says: 'on the Edge runtime, out of the modules that are loaded',
    names: {
      __webpack_require__: {
        c: {
          '(middleware)/./lib/session.ts': { exports: {} },
          '(middleware)/./node_modules/next/dist/esm/server/app-render/work-unit-async-storage.external.js':
            {
              exports: {
                workUnitAsyncStorage: storeOf({ url: address, headers }),
              },
            },
        },
      },
    },
    request: {
      address: 'http://localhost/orders?tab=new',
      destination: 'document',
      isOwnRequest: false,
      cookies: 'sid=1; theme=dark',
    },
  },
  {
    says: 'in Next 14, which keeps no address there',
    names: {
      __webpack_require__: {
        c: {
          '(middleware)/./node_modules/next/dist/esm/client/components/request-async-storage.external.js':
            { exports: { requestAsyncStorage: storeOf({ headers }) } },
        },
      },
    },
    request: {
      isOwnRequest: false,
      destination: 'document',
      cookies: 'sid=1; theme=dark',
    },
  },
  { says: 'where no store is in reach', names: {}, request: {} },
] satisfies {
  says: string
  names: Record<string, unknown>
  request: GuardedRequest
}[])
  // Value: protects=a stop behind an await, or in a file the proxy imports, still knows its request; fails_when=the store of that runtime is not found, or a missing one ends the run
  test(`behind an await, Next's own store tells the request ${says}`, async () => {
    // Arrange
    const { cdp } = serverWith({ own: names })

    // Act
    const answer = await readGuardedRequest(
      cdp,
      pausedIn(['own', 'guard']),
      scriptUrlOf,
    )

    // Assert
    assert.deepEqual(answer, request)
  })

for (const { says, asked, verdict } of [
  {
    says: 'is the visit of the record that the browser asked for',
    asked: { kind: 'flight', address: `${ORIGIN}/orders/18?_rsc=1` },
    verdict: {
      action: 'pause',
      address: 'https://app.example.test/orders/18/',
      basis: 'navigation',
    },
  },
  {
    says: 'is no visit when the browser asked for another record',
    asked: { kind: 'flight', address: `${ORIGIN}/orders/17` },
    verdict: { action: 'resume', reason: 'no-visit' },
  },
  {
    says: "is Next's own request after an action",
    asked: { kind: 'action', address: `${ORIGIN}/orders/17` },
    verdict: {
      action: 'pause',
      address: 'https://app.example.test/orders/18/',
      basis: 'route',
    },
  },
] as const)
  // Value: protects=a stop of /orders/[id] tells only the record that was asked for as observed; fails_when=any request of the pattern vouches for every record of it; hosted finding of pull request 552
  test(`a pause for one record of a pattern ${says}`, () => {
    // Act
    const answer = guardHitVerdictOf(
      {
        served: {
          address: 'https://app.example.test/orders/18/',
          isPrefetch: false,
          cookies: '',
        },
        requests: [asked],
        beside: [],
      },
      (address) => new URL(address).pathname.startsWith('/orders/'),
    )

    // Assert
    assert.deepEqual(answer, verdict)
  })
