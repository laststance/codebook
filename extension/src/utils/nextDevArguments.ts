import type { NextBundlerOption } from './devScriptBundlerOf'

/**
 * The arguments Codebook gives the Next executable for a run: the option of the run's bundler, the host name `localhost` and the project's own port.
 *
 * The host is the name and not `127.0.0.1`: Next turns every loopback address of a request into `localhost` before a middleware sees it, and compares the address a middleware rewrites to with the host it was started with. Started with `--hostname 127.0.0.1` it takes such a rewrite for another server's address and sends the request out again, and an app whose middleware also redirects the inner address (localized routes do) answers `/` with a redirect to `/` for ever. {@link nextLaunchArguments} keeps the listener on 127.0.0.1.
 *
 * Why it exists: the launcher starts Next with them and a Pages launch or compile failure names them, so the two can never differ. Called by {@link launchDevelopmentServer} (after the executable's path) and by {@link describeNextLaunchFailure} (after `next`).
 * @param port - The project's own port ({@link readDeclaredDevelopmentPort}).
 * @param bundlerOption - The option of {@link NextBundler}: the `dev` script's own, so that `next.config` sees the start its author gives it.
 * @returns `dev [<bundler option>] --hostname localhost --port <port>` as separate words.
 * @example
 * nextDevArguments(3000, '--webpack') // => ['dev', '--webpack', '--hostname', 'localhost', '--port', '3000']
 * nextDevArguments(3000) // => ['dev', '--hostname', 'localhost', '--port', '3000']
 */
export function nextDevArguments(
  port: number,
  bundlerOption?: NextBundlerOption,
): string[] {
  return [
    'dev',
    ...(bundlerOption ? [bundlerOption] : []),
    '--hostname',
    'localhost',
    '--port',
    String(port),
  ]
}
