import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter } from 'node:path'
import type { TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { LivewireClassCopies } from '../../livewireClassCopies'
import type {
  PhpRequestDebugTarget,
  PhpServerOutcome,
} from '../../phpDebugTypes'
import { PhpRequestDebugServer } from '../../phpRequestDebugServer'
import { PhpRunSecrets } from '../../phpRunSecrets'
import { PhpValueReader } from '../../phpValueReader'
import { buildPhpEnvironment } from '../../utils/buildPhpEnvironment'
import type { PhpInstallation } from '../../utils/readPhpInstallation'

import { type DapClient, dapClientOf } from './dapClientOf'
import { folderWith } from './folderWith'
import { PAUSE_FOR_POST } from './phpRequestHarness'
import { untilTrue } from './untilTrue'

/** The mark that Codebook's browser puts on the page's requests in these tests. */
export const OWN_STAMP = 'codebook-request-5f0c9a52-0c1d-4c5e-9d57-3f6c1f3f8f11'
const TOKEN = 'c0de'.repeat(8)
/** As many as a run starts. */
const WORKERS = 4

/** An application behind a real `php -S` whose debugger is a {@link PhpRequestDebugServer}. */
export type PhpWebServer = {
  server: PhpRequestDebugServer
  dap: DapClient
  outcomes: PhpServerOutcome[]
  /** The hits that were judged, by their mark. */
  judged: string[]
  /** What PHP and the application wrote, as the editor shows it. */
  output(): string
  /** The file of the application. */
  at(name: string): string
  /** Whether something accepts at its port. */
  accepts(): Promise<boolean>
  /** Sends a request; one of the page unless `isOwn` is false. */
  ask(
    path: string,
    options?: {
      method?: string
      isOwn?: boolean
      headers?: Record<string, string>
      body?: string
    },
  ): Promise<{ status: number; text: string }>
  /** Waits for a pause and gives the frame PHP stands in, as `Order.php:7`. */
  pausedAt(count: number): Promise<string>
  goOn(): Promise<void>
}

/**
 * Serves a small application by PHP's own web server under a real Xdebug, with one declared stop.
 * @param context - Its end ends PHP and removes the files.
 * @param options.php - This machine's PHP ({@link phpWithXdebug}).
 * @param options.files - The application; `router.php` gets every request.
 * @param options.stop - The file and line of the declared stop.
 * @param options.settings - Settings of PHP beside those of a run.
 * @example const { ask, pausedAt } = await servePhp(context, { php, files, stop: { file: 'Order.php', line: 7 } })
 */
export async function servePhp(
  context: TestContext,
  options: {
    php: PhpInstallation
    files: Record<string, string>
    stop: { file: string; line: number }
    settings?: string[]
    judgeHit?: PhpRequestDebugTarget['judgeHit']
  },
): Promise<PhpWebServer> {
  const { php, stop, settings = [] } = options
  const application = await folderWith(options.files)
  context.after(() => application.dispose())
  const settingsFolder = application.at('settings of the run')
  mkdirSync(settingsFolder)
  const secrets = new PhpRunSecrets((text) => text, TOKEN)
  await secrets.read({
    root: application.folder,
    packageRoot: application.folder,
    settings: [],
  })
  const outcomes: PhpServerOutcome[] = []
  const judged: string[] = []
  const realPath = application.at(stop.file)
  const server = new PhpRequestDebugServer({
    php: php.php,
    connectionToken: TOKEN,
    async writeSettings(port) {
      writeFileSync(
        `${settingsFolder}/codebook.ini`,
        [
          ...(php.xdebug.isLoaded
            ? []
            : [`zend_extension="${php.xdebug.file}"`]),
          'xdebug.mode=debug',
          'xdebug.start_with_request=yes',
          'xdebug.client_host=127.0.0.1',
          `xdebug.client_port=${port}`,
          'xdebug.log_level=0',
          'xdebug.control_socket=off',
          'opcache.jit=disable',
          'opcache.jit_buffer_size=0',
          'opcache.enable=0',
          'display_errors=0',
          'log_errors=1',
          ...settings,
          '',
        ].join('\n'),
      )
      return [php.scanPath, settingsFolder].filter(Boolean).join(delimiter)
    },
    onStarted: () => undefined,
    shownName: 'Laravel',
    projectRoot: application.folder,
    copies: new LivewireClassCopies(application.folder),
    stops: [{ index: 0, realPath, line: stop.line }],
    hasChanged: () => false,
    createReader: (evaluator) =>
      new PhpValueReader(evaluator, { mask: secrets.mask }),
    mask: secrets.mask,
    isOfPage: (stamp) => stamp === OWN_STAMP,
    async judgeHit(hit) {
      judged.push(hit.stamp)
      return (await options.judgeHit?.(hit)) ?? PAUSE_FOR_POST
    },
    onHitDropped: () => undefined,
    onSecrets: (values) => secrets.add(values),
    onFollowed: () => undefined,
    onOutcome: (outcome) => outcomes.push(outcome),
  })
  const dap = dapClientOf(server)
  const output = (): string =>
    dap
      .bodiesOf<DebugProtocol.OutputEvent['body']>('output')
      .map((body) => body.output)
      .join('')
  context.after(async () => {
    server.signalTree('SIGKILL')
    await untilTrue(() => server.isTreeGone(), 'the end of PHP')
  })
  await dap.request('initialize')
  await dap.request('launch', {
    // PHP takes a free port and names it.
    args: ['-S', '127.0.0.1:0', application.at('router.php')],
    cwd: application.folder,
    env: {
      ...buildPhpEnvironment(process.env),
      PHP_CLI_SERVER_WORKERS: String(WORKERS),
    },
  })
  await dap.request('setBreakpoints', {
    source: { path: realPath },
    breakpoints: [{ line: stop.line }],
  })
  await dap.request('configurationDone')
  const [, origin = ''] = await untilTrue(
    () => /Server \((http:[^)]+)\) started/.exec(output()),
    'PHP’s web server',
  )
  // PHP and each worker say so in a line of their own, which can come between two parts of a later line.
  await untilTrue(
    () => output().split(') started').length > WORKERS + 1,
    'the start of every worker',
  )
  return {
    server,
    dap,
    outcomes,
    judged,
    output,
    at: application.at,
    accepts: () =>
      fetch(origin).then(
        () => true,
        () => false,
      ),
    async ask(path, { method = 'GET', isOwn = true, headers, body } = {}) {
      const answer = await fetch(`${origin}${path}`, {
        method,
        body,
        headers: {
          ...(isOwn ? { 'X-Codebook-Request': OWN_STAMP } : {}),
          ...headers,
        },
      })
      return { status: answer.status, text: await answer.text() }
    },
    async pausedAt(count) {
      await untilTrue(
        () => dap.bodiesOf('stopped').length >= count,
        `pause ${count}`,
      )
      const [top] = server.paused?.frames ?? []
      return `${top?.path?.split('/').at(-1)}:${top?.line}`
    },
    async goOn(): Promise<void> {
      await dap.request('continue', { threadId: 1 })
    },
  }
}
