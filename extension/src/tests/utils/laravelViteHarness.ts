import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'

import type {
  DevelopmentApp,
  DevelopmentServerStart,
} from '../../developmentServerAdapter'
import { StudyError } from '../../errors'
import { createLaravelAdapter } from '../../laravelDevAdapter'
import { listenOnLoopback } from '../../ownDebugServer'
import {
  assertDevelopmentPortFree,
  type PortCheckOptions,
} from '../../utils/assertDevelopmentPortFree'
import { rootVitePackage } from '../../utils/resolveVitePackage'

import {
  createViteRepository,
  type StubViteBehavior,
} from './createViteRepository'

/** Starts the Vite of a Laravel application whose config uses a stand-in of laravel-vite-plugin, and closes it when the test ends. */
export async function startVite(
  context: TestContext,
  options: {
    behavior: StubViteBehavior
    files?: Record<string, string>
    /** Runs once the project's config was read and before the port is looked at; the port is looked at only then. */
    beforePortCheck?: (hotPath: string) => void
    /** Runs after the extension's last look at the hot file and before the launcher is told to listen. */
    beforeListenCommand?: (hotPath: string) => void
  },
) {
  const repository = await createViteRepository(context)
  await repository.behave({ laravelPlugin: {}, ...options.behavior })
  const files = { 'public/index.php': '<?php\n', ...options.files }
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(repository.root, name)), { recursive: true })
    await writeFile(join(repository.root, name), text)
  }
  const at = (name: string): string => join(repository.root, name)
  const textIn = (name: string): string | undefined =>
    existsSync(at(name)) ? readFileSync(at(name), 'utf8') : undefined
  const hotPath = at('public/hot')
  const { signal } = context
  let app: DevelopmentApp | undefined
  const request: DevelopmentServerStart = {
    workspace: repository.root,
    vitePackage: rootVitePackage(repository.root),
    node: process.execPath,
    record: () => undefined,
    inspectServer: false,
    signal,
    alive: () => signal.throwIfAborted(),
    assertPortFree: async (declared, refuse?: PortCheckOptions['refuse']) => {
      if (!options.beforePortCheck) return
      options.beforePortCheck(hotPath)
      await assertDevelopmentPortFree(declared, {
        signal,
        ...(refuse ? { refuse } : {}),
      })
    },
    onDeclaredPort: () => undefined,
    onApp: (started) => {
      app = started
      const { send } = started
      Object.assign(started, {
        send: (...message: Parameters<typeof send>) => {
          if (JSON.stringify(message[0]).includes('vite-listen'))
            options.beforeListenCommand?.(hotPath)
          send(...message)
        },
      })
    },
    onStep: () => undefined,
  }
  context.after(() => app?.close())
  const started = createLaravelAdapter(() => ({
    from: 'dev-server',
    publicStopFiles: [],
  })).start(request)
  // A test may look at a refusal only after it arranged something else.
  started.catch(() => undefined)
  return {
    hotPath,
    at,
    textIn,
    hot: (): string | undefined => textIn('public/hot'),
    app: () => app!,
    started,
  }
}

/** The refusal of a promise as its code, its reason and its sentence. */
export const refusalOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'accepted',
    (error: unknown) =>
      error instanceof StudyError
        ? `${error.code} ${String(error.details?.reason)}: ${error.message}`
        : String(error),
  )

/** A dev server of the learner's own that answers for as long as the test runs. */
export async function learnersServer(context: TestContext): Promise<string> {
  const server = createServer()
  context.after(() => server.close())
  return `http://127.0.0.1:${await listenOnLoopback(server)}`
}
