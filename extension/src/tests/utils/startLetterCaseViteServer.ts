import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import type { TestContext } from 'node:test'

/**
 * Gives the module Vite serves for a file asked for under a name: the file's text, and an inline map that names the source as it was asked for. So one file has other bytes under each spelling (read from Vite 8, 2026-12-26).
 * @param text - The file's text.
 * @param name - The name the page asked for.
 * @returns The served text.
 * @example servedModuleOf('const a = 1\n', '/src/App.ts').includes('App.ts') // => false: the name stands inside the encoded map
 */
export function servedModuleOf(text: string, name: string): string {
  const map = {
    version: 3,
    sources: [basename(name)],
    sourcesContent: [text],
    names: [],
    // Two places of line 1: its columns 1 and 7.
    mappings: 'AAAA,MAAM',
  }
  return `${text}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
}

/**
 * Starts a dev server that serves the files of a folder as Vite does, under every name the file system leads to them.
 * Why it exists: the runs and seals of a file loaded in another letter case need an answer whose bytes depend on the asked name. Called by the tests of that rule.
 * @param context - The test, whose end closes the server.
 * @param folderOf - Gives the served folder; it is asked at each request, since a harness makes its folder after the server started.
 * @param refusedName - A name the server answers with an error.
 * @returns The server's origin and the names it was asked for.
 * @example const server = await startLetterCaseViteServer(context, () => root)
 */
export async function startLetterCaseViteServer(
  context: TestContext,
  folderOf: () => string,
  refusedName?: string,
) {
  const asked: string[] = []
  const server = createServer((request, response) => {
    const name = decodeURIComponent(request.url ?? '')
    asked.push(name)
    if (name === refusedName) {
      response.statusCode = 500
      response.end()
      return
    }
    readFile(join(folderOf(), name), 'utf8').then(
      (text) => {
        response.setHeader('content-type', 'text/javascript')
        response.end(servedModuleOf(text, name))
      },
      () => {
        response.statusCode = 404
        response.end()
      },
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(() => server.close())
  const address = server.address()
  if (typeof address !== 'object' || !address) throw new Error('No address')
  return { origin: `http://127.0.0.1:${address.port}`, asked }
}
