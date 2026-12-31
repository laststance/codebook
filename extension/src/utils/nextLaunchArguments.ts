import { IPV4_FIRST_NODE_OPTION } from '../constants'

import type { NextBundlerOption } from './devScriptBundlerOf'
import { nextDevArguments } from './nextDevArguments'

/** What a Next launch may add to the Node command line beside the executable. */
export type NextLaunchOptions = {
  /** The generated preload of a Next library run: Node runs it with `--require` before the Next executable, so the forked server child inherits it and no `NODE_OPTIONS` is set. Absent for every other run. */
  preloadPath?: string
  /** The identity preload of a run that declares `reverseProxy` (API 1.40) and the secret it answers the proof with: Node runs the preload with `--require` first, and the launch adds the secret to the server's environment. Absent for every other run. */
  identity?: { preloadPath: string; secret: string }
  /** {@link NEXT_DEBUG_IMPORT_URL} for a launch whose server a debugger attaches to: Node takes it with `--import`, never as another `--require`, because Next joins repeated `--require` options into one path for its forked server. `undefined` for a launch nobody debugs. */
  debugImport?: string | undefined
  /** The option of the run's bundler ({@link nextDevArguments}); absent where Next starts with it by itself. */
  bundlerOption?: NextBundlerOption | undefined
}

/**
 * The Node arguments of a Next launch: the import of a debugged launch and the preloads the launch has, the verified Next executable, then Next's own arguments.
 *
 * Why it exists: the preload is a Node option and must come before the executable, or Next would receive it as its own argument. Called by {@link launchDevelopmentServer} for a launch with no launcher spec.
 * @param nextExecutable - The verified `dist/bin/next` the launch runs.
 * @param port - The project's own port.
 * @param options - {@link NextLaunchOptions}; none for a run that debugs no server and declares neither `library` nor `reverseProxy`.
 * @returns `--dns-result-order=ipv4first [--import, <debug module>,] [--require, <identity preload>,] [--require, <library preload>,] <executable> dev [<bundler option>] --hostname localhost --port <port>` as separate words.
 * @example
 * nextLaunchArguments('/app/node_modules/next/dist/bin/next', 3000, { preloadPath: '/tmp/run/preload.cjs', bundlerOption: '--webpack' })
 * // => ['--dns-result-order=ipv4first', '--require', '/tmp/run/preload.cjs', '/app/node_modules/next/dist/bin/next', 'dev', '--webpack', '--hostname', 'localhost', '--port', '3000']
 * nextLaunchArguments('/app/node_modules/next/dist/bin/next', 3000, { identity: { preloadPath: '/tmp/run/identity.cjs', secret: 'aa' } })
 * // => ['--dns-result-order=ipv4first', '--require', '/tmp/run/identity.cjs', '/app/node_modules/next/dist/bin/next', 'dev', '--hostname', 'localhost', '--port', '3000']
 * nextLaunchArguments('/app/node_modules/next/dist/bin/next', 3000, { debugImport: 'data:text/javascript,…' })
 * // => ['--dns-result-order=ipv4first', '--import', 'data:text/javascript,…', '/app/node_modules/next/dist/bin/next', 'dev', '--hostname', 'localhost', '--port', '3000']
 */
export function nextLaunchArguments(
  nextExecutable: string,
  port: number,
  options: NextLaunchOptions,
): string[] {
  // In the argument list the debug module comes first, then the identity preload, then the library preload (a run has at most one of the two). Node runs `--require` preloads before `--import` modules whatever their order here; the debug module only has to run before the application's own code, and it does.
  return [
    // Next listens on what `localhost` resolves to; its forked server inherits the option, so that is 127.0.0.1, the address Codebook checked and asks.
    IPV4_FIRST_NODE_OPTION,
    ...(options.debugImport === undefined
      ? []
      : ['--import', options.debugImport]),
    ...[options.identity?.preloadPath, options.preloadPath].flatMap(
      (preloadPath) =>
        preloadPath === undefined ? [] : ['--require', preloadPath],
    ),
    nextExecutable,
    ...nextDevArguments(port, options.bundlerOption),
  ]
}

/**
 * Reads the identity secret a Next launch carries.
 *
 * Why it exists: {@link launchDevelopmentServer} needs the secret for the environment and the output mask, and keeps the optional chain out of its own (large) body. Called once per launch.
 * @param options - {@link NextLaunchOptions} of the launch.
 * @returns The secret of a `reverseProxy` run; `undefined` for every other run.
 * @example
 * identitySecretOf({ identity: { preloadPath: '/tmp/i.cjs', secret: 'ab12' } }) // => 'ab12'
 * identitySecretOf({}) // => undefined
 */
export function identitySecretOf(
  options: NextLaunchOptions,
): string | undefined {
  return options.identity?.secret
}
