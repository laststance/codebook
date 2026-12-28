/** A module that esm.sh built: the build's arguments, its target, and the name the CDN gives the entry. */
const ESM_SH_BUILD =
  /^(?:X-[^/]+\/)?(?:es\d+|esnext|deno|denonext|node)\/(.+?)(?:\.development)?(?:\.(?:no)?bundle)?\.mjs$/i

/** A module that Skypack built: the build's options, then the package with the entry. */
const SKYPACK_BUILD = /(?:^|\/)(?:un)?optimized\/(.+?)(?:\.js)?$/

/** The development copy that jspm keeps beside each file of a package. */
const JSPM_DEVELOPMENT_FILE = /(^|\/)dev\.(?=[^/]+\.[^/]+$)/

/** Reads the entry from the name esm.sh gives its build: the package's own last name stands for the package alone, and an entry of that same name gets two underscores. */
function entryOfEsmShName(name: string, packageName: string): string {
  const ownName = packageName.slice(packageName.lastIndexOf('/') + 1)
  const base = ownName.replace(/\.js$/, '')
  if (name === base) return ''
  return name === `__${base}` ? base : name
}

/**
 * Turns the address a CDN gives to a module it built itself into what that module is in the package: an entry of the package's `exports`, a file, or the package alone.
 *
 * Why it exists: a CDN that builds packages names its modules by its own scheme (`es2022/core.mjs`), in the answer to `https://esm.sh/@acme/core` and in every other package of the CDN that imports this one. No such file is in the library, so the redirect would end the run and blame the address. Called by {@link matchCdnPackageUrl}.
 * @param host - The CDN's host.
 * @param path - What the address names below the package.
 * @param packageName - The library's package name.
 * @returns The entry or file; `''` for the package alone; the path itself when it is no build of that CDN.
 * @example packagePathOfCdnBuild('esm.sh', 'es2022/core.mjs', '@acme/core') // => ''
 * @example packagePathOfCdnBuild('esm.sh', 'X-ZHJlYWN0/es2022/hooks.development.mjs', 'preact') // => 'hooks'
 * @example packagePathOfCdnBuild('ga.jspm.io', 'dist/dev.lib.js', 'lib') // => 'dist/lib.js'
 */
export function packagePathOfCdnBuild(
  host: string,
  path: string,
  packageName: string,
): string {
  switch (host) {
    case 'esm.sh': {
      const name = ESM_SH_BUILD.exec(path)?.[1]
      return name === undefined ? path : entryOfEsmShName(name, packageName)
    }
    case 'cdn.skypack.dev': {
      const entry = SKYPACK_BUILD.exec(path)?.[1]
      if (entry === packageName) return ''
      return entry?.startsWith(`${packageName}/`)
        ? entry.slice(packageName.length + 1)
        : path
    }
    case 'ga.jspm.io':
      return path.replace(JSPM_DEVELOPMENT_FILE, '$1')
    default:
      return path
  }
}
