import { escapeRegExp } from './escapeRegExp'

/**
 * Writes the pattern of a source file's module in the page of a Next application, for a breakpoint at the first line of that module alone.
 *
 * Why it exists: Next runs a loader right before a client component, and the loader's address names the component's file in its query. The debugger's own breakpoint matches by the bare name and is used up there. This pattern matches the module's whole address: in any layer, with or without the steps that lead out of the application's folder, and with letters as they are or encoded.
 * Called by {@link ModuleStarts} when it sets the breakpoint, and by {@link isModuleEntryPause}, which knows the pause by it.
 * @param modulePath - The file's path from the package root, with `../` for one outside it.
 * @returns The source of a regular expression.
 * @example
 * new RegExp(moduleStartPatternOf('app/orders/[id]/form.tsx')).test('webpack-internal:///(app-pages-browser)/./app/orders/[id]/form.tsx') // => true
 */
export function moduleStartPatternOf(modulePath: string): string {
  const path = [...modulePath.replace(/^(?:\.{1,2}\/)+/, '')]
    .map((sign) => {
      const encoded = encodeURI(sign)
      return encoded === sign
        ? escapeRegExp(sign)
        : `(?:${escapeRegExp(sign)}|${encoded})`
    })
    .join('')
  return `^webpack-internal:///(?:\\([^)/]+\\)/)?(?:\\.{1,2}/)*${path}$`
}
