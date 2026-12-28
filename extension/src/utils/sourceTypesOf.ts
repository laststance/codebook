import type { ShownWords } from './createShownWords'
import type { TokenizedSource } from './functionBodiesOf'
import { placedScriptsOf } from './placedScriptsOf'
import { rustModulesOf } from './rustModulesOf'
import type { ScriptSyntax } from './scriptSyntaxOf'
import { scriptTypesOf } from './scriptTypesOf'
import { tokenizedSourceOf } from './tokenizedSourceOf'
import { wordLanguageOf, wordTypesOf } from './wordTypesOf'
import type { SourceType, SourceTypes, TypeWay } from './writtenType'

/** Files whose types a parser reads: TypeScript, alone or in a component. The classes of plain JavaScript name no fields. */
const TYPED_SCRIPT_PATH = /\.(?:[cm]?tsx?|vue|svelte|astro)$/i

const NOTHING_READ: SourceTypes = {
  isKnownLanguage: false,
  isRead: true,
  at: () => undefined,
  named: () => undefined,
  lines: [],
  wayOf: () => undefined,
  given: () => [],
}

/** Where an imported name leads. Called by {@link scriptWaysOf} for a type and for what a file hands on. @example wayBehind(syntax, 'types.Ship') // => { kind: 'module', specifier: './types', exported: 'Ship' } */
function wayBehind(syntax: ScriptSyntax, name: string): TypeWay | undefined {
  const [first = '', ...rest] = name.split('.')
  const binding = syntax.topBinding(first)
  if (binding?.kind !== 'import' || rest.length > 1) return undefined
  const isWhole = binding.imported === '*'
  // `types.Ship` leads into a whole module, `Ship` to one name of it.
  if (isWhole !== (rest.length === 1)) return undefined
  return {
    kind: 'module',
    specifier: binding.specifier,
    exported: rest[0] ?? binding.imported,
  }
}
/** What stands behind one export of a script. Called by {@link scriptWaysOf}. */
function givenBy(
  syntax: ScriptSyntax,
  { from, local, declaration, line }: ScriptSyntax['exports'][number],
  named: SourceTypes['named'],
): SourceType | TypeWay | undefined {
  if (from)
    return {
      kind: 'module',
      specifier: from.specifier,
      exported: from.imported,
    }
  const name = local?.name ?? declaration?.name
  if (name === undefined) return undefined
  return named(name, line) ?? wayBehind(syntax, name)
}
/** Reads the ways between the types of scripts. Called by {@link sourceTypesOf}. */
const scriptWaysOf = (
  syntax: ScriptSyntax,
  named: SourceTypes['named'],
): Pick<SourceTypes, 'wayOf' | 'given'> => ({
  wayOf: (name) => wayBehind(syntax, name),
  given: (exported) => {
    const own = syntax.exports
      .filter((entry) => entry.exported === exported)
      .flatMap((entry) => givenBy(syntax, entry, named) ?? [])
    if (own.length || exported === 'default') return own
    // `export * from './ship'` hands on every name but the default.
    return syntax.exports.flatMap(({ exported: all, from }) =>
      all === '*' && from
        ? [{ kind: 'module' as const, specifier: from.specifier, exported }]
        : [],
    )
  },
})

/** The one type of a list; two of one name leave open which one is meant. Called by {@link wordWaysOf} and {@link rustWaysOf}. */
const onlyOne = (types: readonly SourceType[]): SourceType | undefined =>
  types.length === 1 ? types[0] : undefined
/** Reads where the names of a source lead that has no parser here and no imports by path: Go takes them from its folder, Swift from its module. Called by {@link sourceTypesOf}. */
function wordWaysOf(
  types: readonly SourceType[],
  kind: 'folder' | 'project',
): Pick<SourceTypes, 'named' | 'wayOf' | 'given'> {
  const named = (name: string): SourceType | undefined =>
    onlyOne(types.filter((type) => type.name === name))
  return {
    named,
    wayOf: (name) => ({ kind, exported: name }),
    given: (exported) => [named(exported) ?? []].flat(),
  }
}
/** Reads the ways between the types of Rust sources: a name means what its own module declares or takes with `use`, and nothing else. Called by {@link sourceTypesOf}. */
function rustWaysOf(
  types: readonly SourceType[],
  source: TokenizedSource,
): Pick<SourceTypes, 'named' | 'wayOf' | 'given'> {
  const { uses, moduleAt } = rustModulesOf(source)
  const placed = types.map((type) => ({
    type,
    module: moduleAt(type.line, type.name),
  }))
  const declaredIn = (module: string, name: string): SourceType | undefined =>
    onlyOne(
      placed
        .filter((one) => one.module === module && one.type.name === name)
        .map(({ type }) => type),
    )
  const waysIn = (module: string, name: string): TypeWay[] => {
    const own = uses.filter(({ within }) => within === module)
    const taken = own.filter(({ local }) => local === name)
    // Behind `use crate::ship::*` every name can come from there.
    return (
      taken.length ? taken : own.filter(({ exported }) => exported === '*')
    ).map((use) => ({
      kind: 'module',
      specifier: use.module,
      exported: use.exported === '*' ? name : use.exported,
    }))
  }
  return {
    named: (name, line) => declaredIn(moduleAt(line), name),
    wayOf: (name, line) => {
      const module = moduleAt(line)
      const [way, another] = waysIn(module, name)
      // Of several the file itself is asked, which gives each of them.
      return another
        ? {
            kind: 'module',
            specifier: ['self', module].filter(Boolean).join('::'),
            exported: name,
          }
        : way
    },
    given: (exported) => {
      const [name = '', ...outer] = exported.split('::').toReversed()
      const module = outer.toReversed().join('::')
      const own = declaredIn(module, name)
      return own ? [own] : waysIn(module, name)
    },
  }
}

/**
 * Reads the types a source declares, with their fields, so a figure can open a name into what it stands for.
 *
 * TypeScript is read by a parser, Rust, Swift and Go by their words and brackets; every other language declares nothing here. All of them are read as they are, and what can be a secret is hidden word by word. What this does not understand, such as a type that is calculated from another, stays the text it is written with.
 * Called by {@link readFigureSource} when a figure asks for it.
 *
 * @param lines - The source's lines.
 * @param path - Its path.
 * @param options.shownWord - How a word of the source may be shown.
 * @param options.syntax - What a script says of its imports and exports.
 * @returns The types by line and by name, and where the other names lead.
 * @example
 * sourceTypesOf(['type Row = {', '  id: string', '}'], 'src/a.ts', options).named('Row', 1)?.shape.form // => 'fields'
 */
export function sourceTypesOf(
  lines: readonly string[],
  path: string,
  {
    shownWord,
    syntax,
  }: { shownWord: ShownWords; syntax: ScriptSyntax | undefined },
): SourceTypes {
  const text = lines.join('\n')
  if (TYPED_SCRIPT_PATH.test(path)) {
    const scripts = placedScriptsOf(lines, path)
    if (!scripts || !syntax)
      return { ...NOTHING_READ, isKnownLanguage: true, isRead: false }
    const types = scriptTypesOf(text, scripts, shownWord)
    return {
      isKnownLanguage: true,
      isRead: true,
      ...types,
      ...scriptWaysOf(syntax, types.named),
    }
  }
  const language = wordLanguageOf(path)
  if (!language) return NOTHING_READ
  const source = tokenizedSourceOf(lines, path)
  const types = wordTypesOf(source, language, shownWord)
  return {
    isKnownLanguage: true,
    isRead: true,
    lines: types.map(({ line }) => line),
    at: (line) => types.find((type) => type.line === line),
    ...(language === 'rust'
      ? rustWaysOf(types, source)
      : wordWaysOf(types, language === 'go' ? 'folder' : 'project')),
  }
}
