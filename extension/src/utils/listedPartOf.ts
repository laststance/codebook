import { posix } from 'node:path'

import type { OneBasedLine } from '../domainTypes'

import { escapeRegExp } from './escapeRegExp'

/** What a line of a manifest or of a container's file says of one part of a project. */
export type ListedPart = {
  /** The name the file gives it: `next`, `postgres`. */
  name: string
  /** Its version as written, a range too; `undefined` where the line names none. */
  version: string | undefined
  /** Whether only development needs it. */
  isForDevelopment: boolean
}
/** A line as the readers below take it: the lines up to it, its text, and the place of the cited piece in it. */
type CitedLine = {
  lines: readonly string[]
  line: OneBasedLine
  text: string
  place: number
}
type Found = { name: string; version: string | undefined; isDev?: boolean }

/** The most characters shown of a version. */
const LONGEST_VERSION = 40
/** Something that reads as a version or a range of versions, and as nothing else: `^18 || ^19`, `1.0 - 2.0`. No sign of a version stands between two, so it is read in one pass. */
const VERSION =
  /^[~^<>=!\s]*v?\d[\w.+*-]*(?:(?:[\s,|&<>=~^!]+|\s+-\s+)v?\d[\w.+*-]*)*$/
/** The lists of a `package.json` or a `composer.json` that name packages, and the places that name one tool with its version. */
const PACKAGE_LIST =
  /^(?:(?:dev|peer|optional|bundled?)?dependencies|require(?:-dev)?|engines|volta|resolutions|overrides|catalogs?)$/i
/** The groups whose packages only development needs. */
const DEVELOPMENT_LIST =
  /^dev[-_]?dependencies$|^require-dev$|\bdev-dependencies\b|\bdependency-groups\b|\bgroup\.(?:dev|tests?|lint|docs)\b/i

/** Gives a text only when it reads as a version. Called by the readers of this file. @example versionIn('>=18 <20') // => '>=18 <20' */
function versionIn(text: string | undefined): string | undefined {
  const version = text?.trim().replace(/^={1,3}\s*(?=\d)/, '')
  if (!version || !/\d/.test(version) || !VERSION.test(version))
    return undefined
  return version.length > LONGEST_VERSION
    ? `${version.slice(0, LONGEST_VERSION - 1)}…`
    : version
}
/** The version in the value of a package: `npm:kit@2.1.0`, `pnpm@10.2.0+sha512.a1`, `github:me/kit#v3.1.0`. Called by {@link inJson}. @example packageVersionIn('npm:kit@2.1.0') // => '2.1.0' */
function packageVersionIn(value: string): string | undefined {
  const behindName = /^[^\s]+[@#](?:semver:)?([^@#/]+)$/.exec(value)?.[1]
  return versionIn((behindName ?? value).replace(/\+sha\d+\..*$/, ''))
}
/** The tag of a container's image; the colon of a registry's port stands before a slash. Called by the readers of this file. @example imageIn('registry:5000/shop/api:2.4.1') // => { name: 'api', version: '2.4.1' } */
function imageIn(image: string): Found {
  const [, path = image, tag] =
    /^(.*?)(?::([^/:]+))?$/.exec(image.replace(/@sha256:.*$/, '')) ?? []
  const isVersion = tag !== undefined && /^\w*\d[\w.-]*$/.test(tag)
  return { name: posix.basename(path), version: isVersion ? tag : undefined }
}
/** The match of a pattern that holds the cited place, or the first one behind it. Called by the readers of this file. */
const matchAt = (
  text: string,
  pattern: RegExp,
  place: number,
): RegExpMatchArray | undefined =>
  [...text.matchAll(pattern)].find(
    ({ index, 0: whole }) => index + whole.length > place,
  )

/** Lists the names of the objects a place of a JSON file stands in, the outermost first. Called by {@link inJson}. @example keysAround('{ "a": { "b": 1', 14) // => ['a'] */
function keysAround(text: string): string[] {
  const keys: string[] = []
  let last = ''
  for (const [piece] of text.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]]/g)) {
    if (piece === '{' || piece === '[') keys.push(last)
    else if (piece === '}' || piece === ']') keys.pop()
    else last = piece.slice(1, -1)
  }
  return keys.slice(1)
}
/** Reads `"next": "16.1.0"` of a `package.json` or a `composer.json`. Called by {@link listedPartOf}. */
function inJson({ lines, line, text, place }: CitedLine): Found | undefined {
  const found = matchAt(
    text,
    /"((?:\\.|[^"\\])*)"\s*:\s*"((?:\\.|[^"\\])*)"/g,
    place,
  )
  if (!found) return undefined
  const [, name = '', value = ''] = found
  const keys = keysAround(
    [...lines.slice(0, line - 1), text.slice(0, found.index)].join('\n'),
  )
  const isListed =
    keys.some((key) => PACKAGE_LIST.test(key)) ||
    (keys.length === 0 && /^(?:version|packageManager)$/.test(name))
  return {
    name: name === 'packageManager' ? value.split('@')[0]! : name,
    version: isListed ? packageVersionIn(value) : undefined,
    isDev: keys.some((key) => DEVELOPMENT_LIST.test(key)),
  }
}

/** The nearest line above that begins a part of a TOML file. Called by {@link inToml}. @example sectionAbove(['[dependencies]', 'a = "1"'], 2) // => '[dependencies]' */
const sectionAbove = (lines: readonly string[], line: OneBasedLine): string =>
  lines
    .slice(0, line)
    .findLast((text) => /^\s*\[\[?[A-Za-z][^[\]]*\]/.test(text)) ?? ''
/** Whether a line of a TOML file stands in a list of what only development needs: a section, or a list inside one (`dev-dependencies = [`). Called by {@link inToml}. */
function isTomlForDevelopment(
  lines: readonly string[],
  line: OneBasedLine,
  section: string,
): boolean {
  const list = lines
    .slice(0, line - 1)
    .findLast((above) => /^\s*[\w-]+\s*=\s*\[\s*$|^\s*[\][]/.test(above))
  return DEVELOPMENT_LIST.test(section) || DEVELOPMENT_LIST.test(list ?? '')
}
/** Reads the pair of a name and its value a place of a TOML line stands in; the version of a table in it is its value. Called by {@link inToml}. @example tomlPairAt('a = { version = "1" }', 0) // => { name: 'a', value: '1' } */
function tomlPairAt(
  text: string,
  place: number,
): { name: string; value: string } | undefined {
  const pair = matchAt(
    text,
    /([\w.-]+)\s*=\s*(?:\{[^}]{0,500}?\bversion\s*=\s*)?["']([^"']*)["']/g,
    place,
  )
  return pair && { name: pair[1]!, value: pair[2]! }
}
/** The package a section of a TOML file is about, whose `version` stands below: `[dependencies.axum]`. Called by {@link inToml}. @example packageOfSection('[dependencies.axum]') // => 'axum' */
const packageOfSection = (section: string): string =>
  /\bdependencies\.([\w-]+)\]/.exec(section)?.[1] ?? 'version'
/** The sections of a TOML file that list packages, and the names that hold one version wherever they stand. */
const TOML_LIST = /dependencies|versions|plugins|\btools\b/
const TOML_VERSION = /version$|^python$|^channel$|^requires-python$/
/** Reads `tokio = "1.48"`, `tokio = { version = "1.48" }` and `"fastapi>=0.115"` of a TOML file. Called by {@link listedPartOf}. */
function inToml({ lines, line, text, place }: CitedLine): Found | undefined {
  const section = sectionAbove(lines, line)
  const isDev = isTomlForDevelopment(lines, line, section)
  const pair = tomlPairAt(text, place)
  if (!pair) {
    const required = matchAt(text, /["']([^"']+)["']/g, place)?.[1]
    const found = required === undefined ? undefined : requirementIn(required)
    return found && { ...found, isDev }
  }
  const { name, value } = pair
  const isListed = TOML_LIST.test(section) || TOML_VERSION.test(name)
  return {
    name: name === 'version' ? packageOfSection(section) : name,
    version: isListed ? versionIn(value) : undefined,
    isDev,
  }
}
/** Reads a requirement of Python: `django>=5.0,<6`. Called by {@link inToml} and for a `requirements.txt`. @example requirementIn('django>=5.0,<6 ; extra') // => { name: 'django', version: '>=5.0,<6' } */
function requirementIn(text: string): Found | undefined {
  const found =
    /^\s*([A-Za-z\d][\w.-]*)(?:\[[^\]]*\])?\s*([~=!<>][^;#]*)?/.exec(text)
  return found?.[1] === undefined
    ? undefined
    : { name: found[1], version: versionIn(found[2]) }
}

/** The end of the name of a YAML file that lists packages with their versions. */
const YAML_OF_PACKAGES =
  /(?:^|\/)(?:pnpm-workspace|pubspec|environment)\.ya?ml$/
/** Reads an entry of a list of packages of a YAML file: `react: 19.2.0`, also in braces. Called by {@link inYaml}. */
function yamlPackageAt(
  path: string,
  { lines, line, text, place }: CitedLine,
): Found | undefined {
  const pair = matchAt(
    text,
    /(?:^|[\s{,])["']?([^\s"'{},:]+)["']?:\s+["']?([^"',{}#]+)/g,
    place,
  )
  if (!pair) return undefined
  const [, name = '', value] = pair
  const isListed = YAML_OF_PACKAGES.test(path) || /version$/i.test(name)
  const list =
    lines.slice(0, line).findLast((above) => /^\S.*:\s*$/.test(above)) ?? ''
  return {
    name,
    version: isListed ? versionIn(value) : undefined,
    isDev: DEVELOPMENT_LIST.test(list.replace(':', '').trim()),
  }
}
/** Reads `image: postgres:17`, `uses: actions/setup-node@v4`, and the entries of a list of packages of a YAML file. Called by {@link listedPartOf}. */
function inYaml(cited: CitedLine, path: string): Found | undefined {
  const image = /\bimage\s*:\s*["']?([^\s"'#]+)/.exec(cited.text)?.[1]
  if (image !== undefined) return imageIn(image)
  const [, action, tag] =
    /\buses\s*:\s*["']?([^\s"'@]+)@([^\s"'#]+)/.exec(cited.text) ?? []
  return action === undefined
    ? yamlPackageAt(path, cited)
    : { name: action, version: versionIn(tag) }
}

/** Reads `FROM node:24-alpine AS build` and `ENV NODE_VERSION=24` of a container's file. Called by {@link listedPartOf}. */
function inContainerFile({ text }: CitedLine): Found | undefined {
  const image =
    /^\s*FROM\s+(?:--\S+\s+)*(\S+)/i.exec(text)?.[1] ??
    /\s--from=(\S+)/.exec(text)?.[1]
  if (image !== undefined) return imageIn(image)
  const [, name, value] =
    /^\s*(?:ARG|ENV)\s+(\w*VERSION)[=\s]\s*["']?([^\s"']+)/i.exec(text) ?? []
  return name === undefined ? undefined : { name, version: versionIn(value) }
}
/** Reads `gem 'rails', '~> 8.0'` of a `Gemfile`. Called by {@link listedPartOf}. */
function inGemfile({ lines, line, text }: CitedLine): Found | undefined {
  const [, name, rest = ''] = /^\s*gem\s+["']([^"']+)["'](.*)/.exec(text) ?? []
  if (name === undefined) return undefined
  const ranges = [...rest.matchAll(/["']([^"']*\d[^"']*)["']/g)].map(
    ([, range]) => range,
  )
  // The nearest `group … do` above that no `end` closed.
  const group = lines
    .slice(0, line - 1)
    .findLast((above) => /^(?:group\b.*\bdo|end)\s*$/.test(above.trim()))
  const groups = `${group ?? ''} ${/\bgroups?:.*/.exec(rest)?.[0] ?? ''}`
  return {
    name,
    version: versionIn(ranges.join(', ')),
    isDev:
      /:(?:development|test)\b/.test(groups) &&
      !/:(?:production|default)\b/.test(groups),
  }
}
/** The version a `Package.swift` asks for: one alone with `exact`, and one and the newer ones with `from`. Called by {@link inSwiftPackage}. */
function swiftVersionIn(text: string): string | undefined {
  const [, word = '', given] = /\b(from|exact)\s*:\s*"([^"]+)"/.exec(text) ?? []
  const version = versionIn(given)
  return version && word === 'from' ? `from ${version}` : version
}
/** Reads `.package(url: "…/swift-nio.git", from: "2.65.0")` of a `Package.swift`. Called by {@link listedPartOf}. */
function inSwiftPackage({ text }: CitedLine): Found | undefined {
  const tools = /swift-tools-version\s*:\s*([\d.]+)/.exec(text)?.[1]
  if (tools !== undefined) return { name: 'swift', version: tools }
  const url = /\burl\s*:\s*"([^"]+)"/.exec(text)?.[1]
  return url === undefined
    ? undefined
    : { name: posix.basename(url, '.git'), version: swiftVersionIn(text) }
}
/** Reads a line whose last word is the version: `go 1.25`, `github.com/a/b v1.2.3`, `nodejs 24.1.0`. Called by {@link listedPartOf}. */
function inWords({ text }: CitedLine): Found | undefined {
  const words = text
    .replace(/\/\/.*|#.*/, '')
    .trim()
    .split(/\s+/)
  const version = versionIn(words.at(-1))
  const name = words
    .slice(0, -1)
    .filter((word) => word !== 'require')
    .at(-1)
  return { name: posix.basename(name ?? ''), version }
}
/** Reads `implementation("org.a:kit:1.2.3")`, `id("a") version "1.2"` and `<version>3.4.0</version>`. Called by {@link listedPartOf}. */
function inJavaBuild({ text }: CitedLine): Found | undefined {
  const [, name = '', version] =
    /["'][^"':]+:([^"':]+):([^"':]+)["']/.exec(text) ??
    /\bid\s*\(?["']([^"']+)["']\)?\s+version\s+["']([^"']+)["']/.exec(text) ??
    []
  const written = version ?? /<version>([^<]+)<\/version>/.exec(text)?.[1]
  return {
    name,
    version: versionIn(written),
    isDev: /^\s*test\w*\s*\(?["']/.test(text),
  }
}

/** The reader of each kind of file, by the file's name. */
const READERS: readonly [
  RegExp,
  (cited: CitedLine, path: string) => Found | undefined,
][] = [
  [/(?:^|\/)(?:package|composer|bower)\.json$/, inJson],
  [/\.toml$|(?:^|\/)Pipfile$/, inToml],
  [/\.ya?ml$/, inYaml],
  [
    /(?:^|\/)(?:[\w.-]+\.)?(?:Dockerfile|Containerfile)(?:\.[\w-]+)?$/i,
    inContainerFile,
  ],
  [
    /requirements[\w.-]*\.txt$|(?:^|\/)constraints\.txt$/,
    ({ text }) => requirementIn(text),
  ],
  [/(?:^|\/)Gemfile$|\.gemspec$/, inGemfile],
  [/(?:^|\/)Package\.swift$/, inSwiftPackage],
  [
    /(?:^|\/)(?:go\.mod|go\.work|\.tool-versions|\.nvmrc|\.[\w-]+-version)$/,
    inWords,
  ],
  [/\.gradle(?:\.kts)?$|(?:^|\/)pom\.xml$/, inJavaBuild],
]

/**
 * Reads what a cited line of a manifest or a container's file says of one part of a project: its name there, its version, and whether only development needs it.
 *
 * Why: a Stack Diagram shows versions by itself. A line holds other numbers as well (a port, a platform, a second package), so the version is read only where the format of the file says that one stands, for the part that is cited, and whole; a range stays a range.
 * Called by {@link readFigureSource}.
 *
 * @param lines - The file's lines as they may be shown.
 * @param path - Its path, whose name tells the format.
 * @param cited - The line, and the piece of it a figure cites.
 * @returns What the line says, or `undefined` for a file or a line of no known form.
 * @example
 * listedPartOf(['{ "dependencies": { "next": "16.1.0", "react": "19.2.0" } }'], 'package.json', { line: 1, has: '"react"' })
 * // => { name: 'react', version: '19.2.0', isForDevelopment: false }
 */
export function listedPartOf(
  lines: readonly string[],
  path: string,
  { line, has }: { line: OneBasedLine; has: string },
): ListedPart | undefined {
  const text = lines[line - 1] ?? ''
  const read = READERS.find(([name]) => name.test(path))?.[1]
  const piece = has.trim().split(/\s+/).map(escapeRegExp).join('\\s+')
  const place = Math.max(0, text.search(new RegExp(piece)))
  const found = read?.({ lines, line, text, place }, path)
  if (!found) return undefined
  const isDevelopmentFile =
    /(?:^|[-_./])(?:dev|test)[-_.]?requirements|requirements[-_./](?:dev|test)/.test(
      path,
    )
  return {
    name: found.name,
    version: found.version,
    isForDevelopment: found.isDev === true || isDevelopmentFile,
  }
}
