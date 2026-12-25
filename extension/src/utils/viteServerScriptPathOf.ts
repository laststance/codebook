import { fileURLToPath } from 'node:url'

/**
 * Gives the file a script of the Vite dev server's process belongs to, from the address it was announced under.
 *
 * Why it exists: Vite's module runner names a server module by its id, the file's absolute path with an optional query (a framework that splits one file into several modules tells them apart by it), while a file Node loads itself has a `file://` address. Called where a paused server script is compared with a declared stop's file and by its seal.
 * @param scriptUrl - The announced address.
 * @returns The absolute path without a query; the text itself for any other address.
 * @example
 * viteServerScriptPathOf('/repo/src/routes/index.tsx?tss-serverfn-split') // => '/repo/src/routes/index.tsx'
 * viteServerScriptPathOf('file:///repo/src/db.js') // => '/repo/src/db.js'
 */
export function viteServerScriptPathOf(scriptUrl: string): string {
  if (scriptUrl.startsWith('file://')) return fileURLToPath(scriptUrl)
  return scriptUrl.split('?', 1)[0]!
}
