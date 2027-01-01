import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import type { RuntimeControl } from '../runtime'
import { pageMetricsOf } from '../runtimeSupport/utils/pageMetricsOf'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { apiServerRunHarness } from './utils/apiServerRunHarness'
import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

const OPEN_MENU: RepositoryOperation = {
  kind: 'click',
  title: 'Open the menu',
  selector: '#menu',
}
/** The size of the page of a run that declares none. */
const DEFAULT_SIZE = { width: 1280, height: 800 }

/** Copies a value out of the run module's realm. @example plain(harness.pageSizesOfLoads) */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** Builds the control that the service gives a run. @example controlOf(context).signal */
function controlOf(context: TestContext): RuntimeControl {
  const abort = new AbortController()
  context.after(() => abort.abort())
  return {
    signal: abort.signal,
    deadlineAt: Date.now() + 300_000,
    preparationDeadlineAt: Date.now() + 300_000,
    runId: 'service-run-3',
  }
}

for (const { name, options, loads, size = DEFAULT_SIZE } of [
  { name: 'a Next application', options: {}, loads: 1 },
  { name: 'a Vite application', options: { adapter: 'vite-dev' }, loads: 1 },
  {
    name: 'an Expo application in the browser',
    options: { adapter: 'expo-web-dev' },
    loads: 1,
  },
  {
    name: 'an application behind a reverse proxy',
    options: {
      serverOrigin: 'http://127.0.0.1:4310',
      reverseProxy: {
        declaration: {
          origin: 'https://app.example.test:3443',
          upstreamPort: 4310,
        },
      },
    },
    loads: 1,
  },
  {
    name: 'an application behind a saved sign-in, whose page is loaded once more before the run',
    options: {
      entryPath: '/reception/bookings',
      savedSession: { admission: 'saved' },
      entryAnswer: { status: 307, location: '/login' },
    },
    loads: 2,
  },
  {
    name: 'a run that declares the size of a phone behind a saved sign-in',
    options: {
      viewport: { width: 390, height: 844 },
      entryPath: '/reception/bookings',
      savedSession: { admission: 'saved' },
      entryAnswer: { status: 307, location: '/login' },
    },
    loads: 2,
    size: { width: 390, height: 844 },
  },
] satisfies {
  name: string
  options: Parameters<typeof configuredRuntimeHarness>[3]
  loads: number
  size?: { width: number; height: number }
}[]) {
  // Value: protects=an application that chooses its layout once, as it starts, chooses the one for the run's page; fails_when=a page of the run loads before it has its size, or only a run with the view open gives it one (this harness opens none); seam=the harness's page channel; no_claim=what Chrome does with the size (the real-Chrome test below)
  test(`every page of ${name} loads at the size of the run`, async (context) => {
    // Arrange
    const harness = await configuredRuntimeHarness(
      context,
      controlOf(context),
      [],
      {
        ...options,
        operations: {
          operations: [OPEN_MENU],
          stopOperations: [1],
          ...('savedSession' in options && { signInPaths: ['/login'] }),
        },
      },
    )
    // Act
    await harness.run.prepare()
    // Assert
    assert.deepEqual(
      plain(harness.pageSizesOfLoads),
      Array.from({ length: loads }, () => size),
    )
  })
}

// Value: protects=the same for a page whose own API server runs beside it; fails_when=such a page loads before it has its size; seam=the harness's page channel and API server; no_claim=what Chrome does with the size
test('the page of an application with its own API server loads at the size of the run', async (context) => {
  // Arrange
  const harness = await apiServerRunHarness(context, { adapter: 'vite-dev' })
  // Act
  await harness.run.prepare()
  // Assert
  assert.deepEqual(plain(harness.pageSizesOfLoads), [DEFAULT_SIZE])
})

// Value: protects=the layout that an application chooses in its first script, by the window, a media query or the screen; fails_when=the page finds Chrome's own window or its 800 pixel screen there; seam=none, an installed Chrome; no_claim=js-debug's channel to it (tools/drive)
test('real Chrome: the first script of an application finds the size that the run gave its page', async (context) => {
  // Arrange
  const page = await openRealChromePage(
    context,
    `<!doctype html><script>
      document.title = [innerWidth, innerHeight, screen.width, screen.height,
        matchMedia('(min-width: 1024px)').matches,
        matchMedia('(min-device-width: 1024px)').matches].join()
    </script>`,
  )
  if (!page) return
  const { cdp, origin } = page
  const titleAt = async (width: number, height: number): Promise<string> => {
    await cdp.request(
      'Emulation.setDeviceMetricsOverride',
      pageMetricsOf({ width, height }),
    )
    const path = `/${width}`
    await cdp.request('Page.navigate', { url: `${origin}${path}` })
    const read = async (): Promise<string> => {
      const { result } = await cdp.request('Runtime.evaluate', {
        expression: `location.pathname === '${path}' ? document.title : ''`,
      })
      return String(result.value)
    }
    await waitUntil(async () => (await read()) !== '', 'the page')
    return read()
  }
  // Act
  const titles = [await titleAt(1280, 800), await titleAt(390, 844)]
  // Assert
  assert.deepEqual(titles, [
    '1280,800,1280,800,true,true',
    '390,844,390,844,false,false',
  ])
})
