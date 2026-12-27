const FILE_SCHEME = 'file://'

/**
 * Names a file as Xdebug wants it: each part of the path encoded, so a space, `#`, `%` or a Japanese folder stays what it is.
 * Called by {@link DbgpConnection.setBreakpoint}.
 * @param path - The file's real path.
 * @example dbgpUriOf('/repo/a b#1/Cart.php') // => 'file:///repo/a%20b%231/Cart.php'
 */
export function dbgpUriOf(path: string): string {
  return FILE_SCHEME + path.split('/').map(encodeURIComponent).join('/')
}

/**
 * Gives the path of a file Xdebug names; two addresses of one file can be encoded differently, so paths are compared and never addresses.
 * Called by {@link DbgpConnection} for the frames of a stack and the place of a break.
 * @param uri - The address in the message.
 * @returns The path, or `undefined` for code without a file (`dbgp://1`, an `eval`) and for a name that is no text.
 * @example
 * pathOfDbgpUri('file:///repo/a%20b/Cart.php') // => '/repo/a b/Cart.php'
 * pathOfDbgpUri('dbgp://1') // => undefined
 */
export function pathOfDbgpUri(uri: string): string | undefined {
  if (!uri.startsWith(FILE_SCHEME)) return undefined
  try {
    return decodeURIComponent(uri.slice(FILE_SCHEME.length))
  } catch {
    // The bytes of the name are no UTF-8, so no path of the editor equals it.
    return undefined
  }
}
