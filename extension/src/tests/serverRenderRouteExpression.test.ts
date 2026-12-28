import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { SERVER_RENDER_ROUTE_EXPRESSION } from '../constants'

/** The store of Next 15 and later, and the one of Next 13 and 14, by the module that exports it. */
const CURRENT = 'next/dist/server/app-render/work-async-storage.external.js'
const EARLIER =
  'next/dist/client/components/static-generation-async-storage.external.js'

/**
 * Evaluates the expression as the debugger does on a paused frame, with only the given modules installed.
 * @example routeWith({ [CURRENT]: { workAsyncStorage: { getStore: () => ({ route: '/' }) } } }) // => '/'
 */
function routeWith(modules: Readonly<Record<string, unknown>>): unknown {
  return runInNewContext(SERVER_RENDER_ROUTE_EXPRESSION, {
    require: (id: string) => {
      if (id in modules) return modules[id]
      throw new Error(`Cannot find module '${id}'`)
    },
  })
}

test('the route of a render is read from the store of the installed Next, as the URL pattern of its page', () => {
  // Arrange
  const current = (route: string | undefined) => ({
    [CURRENT]: { workAsyncStorage: { getStore: () => ({ route }) } },
  })
  const earlier = (pagePath: string) => ({
    [EARLIER]: {
      staticGenerationAsyncStorage: { getStore: () => ({ pagePath }) },
    },
  })
  // Act
  const routes = [
    routeWith(current('/plants/[id]')),
    routeWith(earlier('/page')),
    routeWith(earlier('/(shop)/plants/[id]/page')),
    routeWith(earlier('/plants/@detail/[...rest]/page')),
  ]
  // Assert
  assert.deepEqual(routes, [
    '/plants/[id]',
    '/',
    '/plants/[id]',
    '/plants/[...rest]',
  ])
})

test('outside a render the store names no route', () => {
  // Arrange
  const idle = { getStore: () => undefined }
  // Act
  const routes = [
    routeWith({ [CURRENT]: { workAsyncStorage: idle } }),
    routeWith({ [EARLIER]: { staticGenerationAsyncStorage: idle } }),
  ]
  // Assert
  assert.deepEqual(routes, [undefined, undefined])
})
