/** The beginning of the file: PHP's tag, comments, and the array it returns. */
const START = /^<\?php\s+(?:(?:\/\/|#).*\s+)*return\s+(?:array\s*\(|\[)\s*/
/** One entry, whose value is a text in single quotes or a bare word such as a number, with its comma. */
const ENTRY =
  /'((?:[^'\\]|\\.)*)'\s*=>\s*(?:'((?:[^'\\]|\\.)*)'|[\w.+-]+)\s*(?:,\s*|(?=[)\]]))/sy
const END = /[)\]]\s*;\s*$/y

/** Reads a text between single quotes of PHP. */
const unescaped = (text: string): string => text.replaceAll(/\\(['\\])/g, '$1')

/**
 * Reads the array that a PHP file of settings returns, as `composer dump-env` writes `.env.local.php`. The file is not run.
 * Called by {@link readPhpEnvFileValues} for the `.env` files of Symfony that are PHP.
 * @param text - The file.
 * @returns The names with their values; `undefined` for a file written in any other way, whose values nobody knows without running it.
 * @example phpArrayFileValues("<?php\n\nreturn array (\n  'APP_ENV' => 'prod',\n);\n") // => [['APP_ENV', 'prod']]
 */
export function phpArrayFileValues(
  text: string,
): Array<[name: string, value: string]> | undefined {
  const start = START.exec(text)?.[0]
  if (start === undefined) return undefined
  const values: Array<[string, string]> = []
  let at = start.length
  for (;;) {
    ENTRY.lastIndex = at
    const entry = ENTRY.exec(text)
    if (!entry) break
    const [, name = '', value = ''] = entry
    values.push([unescaped(name), unescaped(value)])
    at = ENTRY.lastIndex
  }
  END.lastIndex = at
  return END.test(text) ? values : undefined
}
