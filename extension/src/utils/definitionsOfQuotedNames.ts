import {
  WIKI_DEFINITION_FILE_LIMIT,
  WIKI_DEFINITION_LIMIT,
  WIKI_DEFINITION_UNIT_LIMIT,
} from '../constants'
import type { ZeroBasedLine } from '../domainTypes'

import { isComponentSourcePath } from './componentScriptLines'
import {
  declarationLinesOf,
  declarationSourceOf,
  definitionLinesOf,
  indentationOf,
  type DeclarationSource,
  type DefinitionLines,
} from './definitionLinesOf'
import { importedModulePath } from './importedModulePath'
import { isSecretName } from './isSecretName'
import { lexicalPlaceOf } from './lexicalPlaceOf'
import { memberLinesOf, ownMemberLinesOf } from './memberLinesOf'
import { moduleBindingsOf, type ModuleBinding } from './moduleBindingsOf'
import {
  IMPORT_LINE,
  isConstantName,
  namesOfLine,
  quotedNamesOf,
  type QuestionWords,
  type QuotedName,
  type QuotedSource,
} from './quotedNamesOf'

/** Where a name is declared. */
type Place<Source> = { source: Source; line: ZeroBasedLine }

/** What the search for one name found: its places; `unseen` for a name of this repository whose definition the model does not get to see; `foreign` for a parameter, a name of a package or of the language, which nobody misses. */
type Found<Source> = Place<Source>[] | 'unseen' | 'foreign'

/** What a question's search for definitions reads. */
type DefinitionInput<Source extends QuotedSource> = {
  /** The sources chosen for the question, with the lines chosen of each. */
  selected: readonly Source[]
  /** Every source that may be quoted: indexed, not excluded, unchanged, its secrets masked. */
  candidates: readonly Source[]
  words: QuestionWords
  /** The indexed sources a source imports: the one a specifier names, or all of them without one. */
  importsOf: (source: Source, specifier?: string) => readonly Source[]
}

/** What the definitions add to a question. */
type QuotedDefinitions<Source> = {
  /** The chosen sources with the lines of definitions among theirs, then the sources that hold definitions alone. */
  selected: Source[]
  /** Names whose definition was not found, is in several files, or did not fit. */
  unseenNames: string[]
  /** Constants named for a secret: their definition is not sent. */
  withheldNames: string[]
  /** Where each quoted definition stands, so a request that leaves lines out for room can say whose. */
  definitions: QuotedDefinition[]
}

/** The lines that define one name, without the comment above them. */
export type QuotedDefinition = {
  name: string
  path: string
  lines: readonly number[]
}

/** The state of one search. */
type Search<Source extends QuotedSource> = DefinitionInput<Source> & {
  declarationSources: Map<string, DeclarationSource>
  /** The names each source brings in or passes on, read once. */
  bindings: Map<string, ModuleBinding[]>
  /** The import statements of each source of another language, each on one line, read once. */
  importStatements: Map<string, string[]>
  linesByPath: Map<string, Set<number>>
  furtherSources: Source[]
  /** Names whose definition is quoted, from one source that uses them at least. */
  quotedDefinitions: Map<string, QuotedDefinition>
  unseenNames: Set<string>
  withheldNames: Set<string>
  additions: number
  units: number
}

const JAVASCRIPT_PATH = /\.(?:[cm]?[jt]sx?|svelte|vue|astro)$/i
/** `export default ROWS` with nothing behind the name on its line, `export default function show` and `export default class Table`. */
const DEFAULT_NAME =
  /^[ \t]*export\s+default\s+(?:(?:async\s+)?function\b\s*\*?\s*([A-Za-z_$][\w$]*)|(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*)[ \t]*(?:;|$))/m
/** What a line begins with that goes on with an expression of the line before. */
const GOES_ON = /^\s*(?:[.,([`?*/%+\-<>=&|^]|(?:as|satisfies|in|instanceof)\b)/
/** `export { ROWS as default }`, unless it passes the name of another module on. */
const DEFAULT_ALIAS =
  /\bexport\s*\{[^{}]*?([\w$]+)\s+as\s+default\b[^{}]*\}(?!\s*from\b)/
/** Names before a dot that mean the type the line stands in. */
const OWN_TYPE_NAMES: ReadonlySet<string> = new Set(['this', 'self', 'Self'])

/** Reads a source for its declarations, once per search. @example declarationsIn(search, source).ruleLines */
function declarationsIn<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
): DeclarationSource {
  const known = search.declarationSources.get(source.path)
  if (known) return known
  const read = declarationSourceOf(source)
  search.declarationSources.set(source.path, read)
  return read
}

/** Reads which names a source brings in and passes on, once per search. @example bindingsIn(search, source)[0]?.specifier // => './constants' */
function bindingsIn<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
): ModuleBinding[] {
  const known = search.bindings.get(source.path)
  if (known) return known
  const read = source.imports?.bindings ?? moduleBindingsOf(source)
  search.bindings.set(source.path, read)
  return read
}

/** Finds a name's declaration at the outermost level of a source, where another file can use it. The lines of one overloaded function count as one. @returns `undefined` when there is none, or several that say different things. @example outerPlaceOf(search, source, 'ROWS') // => { source, line: 3 } */
function outerPlaceOf<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
  name: string,
): Place<Source> | undefined {
  // Most sources do not hold the name, so none of them is read further.
  if (!source.lines.some((line) => line.includes(name))) return undefined
  const [line, ...others] = declarationLinesOf(
    declarationsIn(search, source),
    name,
  ).filter(
    (candidate) =>
      isComponentSourcePath(source.path) ||
      indentationOf(source.lines[candidate]!) === 0,
  )
  if (line === undefined) return undefined
  const isOneName = others.every((other, index) => other === line + index + 1)
  return isOneName ? { source, line } : undefined
}

/** Finds the declaration of a name in the source that uses it: the one its blocks show, else the one at the outermost level, which may stand below the use. A name after `this.` is a member of the type around it, and of nothing else. @returns `parameter` when the name is bound in no declaration. */
function ownPlaceOf<Source extends QuotedSource>(
  search: Search<Source>,
  { source, name, owner, line: useLine }: QuotedName<Source>,
): Place<Source> | 'parameter' | undefined {
  const read = declarationsIn(search, source)
  if (owner !== undefined) {
    const lines = ownMemberLinesOf(read, name, useLine)
    return lines.length === 1 ? { source, line: lines[0]! } : 'parameter'
  }
  const line = lexicalPlaceOf(read, name, useLine)
  if (line === 'parameter') return 'parameter'
  return line === 'none' ? outerPlaceOf(search, source, name) : { source, line }
}

/** Finds the one place of a name in all sources. @returns The place; `several` when more than one source declares it, `none` when no source does. @example onlyPlaceIn(search, (source) => outerPlaceOf(search, source, 'ROWS')) */
function onlyPlaceIn<Source extends QuotedSource>(
  search: Search<Source>,
  placeIn: (source: Source) => Place<Source> | undefined,
): Place<Source>[] | 'several' | 'none' {
  const places: Place<Source>[] = []
  for (const candidate of search.candidates) {
    const place = placeIn(candidate)
    if (place) places.push(place)
    if (places.length > 1) return 'several'
  }
  return places.length ? places : 'none'
}

/** Finds a name's place in one source; {@link outerPlaceOf} for a name of the module, a member of a type for one after its owner. */
type PlaceFinder<Source> = (
  source: Source,
  name: string,
) => Place<Source> | undefined

/** Finds a name in the modules that another one passes it on from (`export { ROWS } from './rows'`). Called by {@link throughBinding}. @example passedOnPlaceOf(search, index, 'ROWS', placeIn) // => { source: rows, line: 0 } */
function passedOnPlaceOf<Source extends QuotedSource>(
  search: Search<Source>,
  module: Source,
  name: string,
  placeIn: PlaceFinder<Source>,
): Place<Source> | undefined {
  return bindingsIn(search, module)
    .filter(
      (passed) =>
        passed.isPassedOn && (passed.local === name || passed.local === '*'),
    )
    .flatMap((passed) =>
      search
        .importsOf(module, passed.specifier)
        .map((target) =>
          placeIn(target, passed.local === '*' ? name : passed.original),
        ),
    )
    .find(Boolean)
}

/** Finds the name a module exports by default: `export default ROWS`, `export default function show`, `export { ROWS as default }`. Called by {@link throughBinding}. @returns `undefined` for an expression (`ROWS * 2`) and for a name of another module: what they come to is reported as not read. */
function defaultNameOf<Source extends QuotedSource>(
  search: Search<Source>,
  module: Source,
): string | undefined {
  const code = declarationsIn(search, module).codeLines.join('\n')
  const found = DEFAULT_NAME.exec(code)
  const [statement, ofFunction, ofClass, value] = found ?? []
  if (!found || statement === undefined) return DEFAULT_ALIAS.exec(code)?.[1]
  const behind = code.slice(found.index + statement.length).trimStart()
  const isWhole = statement.endsWith(';') || !GOES_ON.test(behind)
  return ofFunction ?? ofClass ?? (isWhole ? value : undefined)
}

/** Follows a binding to the module it names and, when that module only passes the name on, one module further. Called by {@link outsidePlacesOf} and {@link memberPlacesOf}. @example throughBinding(search, source, binding, (module, name) => outerPlaceOf(search, module, name)) */
function throughBinding<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
  binding: ModuleBinding,
  placeIn: PlaceFinder<Source>,
): Place<Source> | undefined {
  const [module] = search.importsOf(source, binding.specifier)
  if (!module) return undefined
  if (binding.original === 'default') {
    // The name a default import is given here says nothing about its module; what the module exports is declared there or not found.
    const name = defaultNameOf(search, module)
    return name === undefined ? undefined : placeIn(module, name)
  }
  const name = binding.original
  return placeIn(module, name) ?? passedOnPlaceOf(search, module, name, placeIn)
}

/** Finds the statement that brings a name into a source. @example bindingOf(search, source, 'ROWS')?.specifier // => './constants' */
function bindingOf<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
  name: string,
): ModuleBinding | undefined {
  return JAVASCRIPT_PATH.test(source.path)
    ? bindingsIn(search, source).find(
        (binding) => binding.local === name && !binding.isPassedOn,
      )
    : undefined
}

/** Finds a name of a whole imported module (`limits.ROWS` after `import * as limits`), or a name any import of a source brings. Called by {@link memberPlacesOf} and {@link importedPlaceOf}. @example placeInImports(search, [limits], 'ROWS') // => { source: limits, line: 3 } */
function placeInImports<Source extends QuotedSource>(
  search: Search<Source>,
  modules: readonly Source[],
  name: string,
): Place<Source> | undefined {
  return modules
    .map((module) => outerPlaceOf(search, module, name))
    .find(Boolean)
}

/** Finds the package a module of the repository takes a name from that it hands on: `import * as React from 'react'` with `export { React }`. Called by {@link unfollowedBinding}. @returns `undefined` for a name the module declares or takes from the repository. */
function packageBindingOf<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
  binding: ModuleBinding,
): ModuleBinding | undefined {
  const [module] = search.importsOf(source, binding.specifier)
  return (
    module &&
    bindingsIn(search, module).find(
      (handedOn) =>
        handedOn.local === binding.original && !isLocalSpecifier(handedOn),
    )
  )
}

/**
 * Decides what a name is that its source binds to a module, when that module does not show its definition: `unseen` for one of this repository, `foreign` for a function or a type of a package, also one that a module of the repository hands on.
 * Why no other file is looked at: another declaration of the same name is another thing, and a wrong definition is worse than none.
 * Called by {@link outsidePlacesOf} and {@link typeMemberPlacesOf}.
 */
function unfollowedBinding<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
  name: string,
  binding: ModuleBinding,
): 'unseen' | 'foreign' {
  const origin = packageBindingOf(search, source, binding) ?? binding
  const isOfRepository =
    isLocalSpecifier(origin) ||
    // A package of this workspace: a source declares the name, and nothing says that it is this one.
    onlyPlaceIn(search, (module) =>
      outerPlaceOf(search, module, originalNameOf(origin) ?? name),
    ) !== 'none'
  return isOfRepository || isConstantName(name) ? 'unseen' : 'foreign'
}

/** Finds a member of a type, an enum or an object of constants: in the source that uses it, through its import, or in the only source that declares both. Called by {@link memberPlacesOf} for an owner written like a type. */
function typeMemberPlacesOf<Source extends QuotedSource>(
  search: Search<Source>,
  { source, owner, name }: QuotedName<Source> & { owner: string },
  binding: ModuleBinding | undefined,
): Found<Source> {
  const memberIn = (
    module: Source,
    ownerName = owner,
  ): Place<Source> | undefined => {
    if (!module.lines.some((line) => line.includes(ownerName))) return undefined
    const lines = memberLinesOf(declarationsIn(search, module), ownerName, name)
    // Two members of one name in two bodies of the owner: nothing says which is meant.
    return lines.length === 1 ? { source: module, line: lines[0]! } : undefined
  }
  const near =
    memberIn(source) ??
    (binding && throughBinding(search, source, binding, memberIn))
  if (near) return [near]
  if (binding) return unfollowedBinding(search, source, owner, binding)
  const isElsewhere = elsewhereTestOf(search, source, owner)
  const only = onlyPlaceIn(search, (module) =>
    isElsewhere(module) ? undefined : memberIn(module),
  )
  if (typeof only !== 'string') return only
  // `Math.max` and `NSColor.white` belong to no type of this repository.
  const isForeign =
    only === 'none' &&
    onlyPlaceIn(search, (module) => outerPlaceOf(search, module, owner)) ===
      'none'
  return isForeign ? 'foreign' : 'unseen'
}

/** Finds a name that stands after its owner. Called by {@link placesOf}. */
function memberPlacesOf<Source extends QuotedSource>(
  search: Search<Source>,
  quoted: QuotedName<Source> & { owner: string },
): Found<Source> {
  const { source, owner, name } = quoted
  const binding = bindingOf(search, source, owner)
  if (binding?.original === '*') {
    const modules = search.importsOf(source, binding.specifier)
    const place = placeInImports(search, modules, name)
    return place ? [place] : 'unseen'
  }
  // The member of a value (`props.limit`) is declared by a type this search does not know.
  return /^[A-Z]/.test(owner)
    ? typeMemberPlacesOf(search, quoted, binding)
    : 'foreign'
}

/** Lists the import statements of a source, once per search: a source of thousands of lines is asked about for every name it uses. Called by {@link elsewhereTestOf}. */
function importStatementsIn<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
): string[] {
  const known = search.importStatements.get(source.path)
  if (known) return known
  const { codeLines } = declarationsIn(search, source)
  const statements = codeLines.flatMap((code, index) =>
    IMPORT_LINE.test(code) ? [importStatementAt(codeLines, index)] : [],
  )
  search.importStatements.set(source.path, statements)
  return statements
}

/** Joins the lines of an import that lists its names in brackets. Called by {@link importStatementsIn}. @example importStatementAt(['from a import (', '  ROWS,', ')'], 0) // => 'from a import (   ROWS, )' */
function importStatementAt(
  codeLines: readonly string[],
  first: number,
): string {
  let statement = codeLines[first]!
  for (
    let line = first + 1;
    line < codeLines.length &&
    (statement.match(/[({]/g) ?? []).length >
      (statement.match(/[)}]/g) ?? []).length;
    line++
  )
    statement += ` ${codeLines[line]!}`
  return statement
}

/** Makes the test that tells whether a source says it takes a name from another place than a module: its import names a path the module's own does not hold. The import is read once, before every source is looked at. Called by {@link typeMemberPlacesOf} and {@link outsidePlacesOf}. */
function elsewhereTestOf<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
  name: string,
): (module: Source) => boolean {
  const parts = JAVASCRIPT_PATH.test(source.path)
    ? undefined
    : importStatementsIn(search, source)
        .map((statement) => importedModulePath(statement, name))
        .find((path) => path !== undefined)
  if (!parts?.length) return () => false
  const importedPath = `/${parts.join('/')}/`
  return (module) =>
    !`/${module.path.replace(/\.\w+$/, '')}/`.includes(importedPath)
}

/** Finds a name in the modules its source imports: the one its binding names, or, in a language whose imports name no names here, the only one of them that declares it. Called by {@link outsidePlacesOf}. */
function importedPlaceOf<Source extends QuotedSource>(
  search: Search<Source>,
  { source, name }: QuotedName<Source>,
  binding: ModuleBinding | undefined,
): Place<Source> | undefined {
  if (binding)
    return throughBinding(search, source, binding, (module, original) =>
      outerPlaceOf(search, module, original),
    )
  const isElsewhere = elsewhereTestOf(search, source, name)
  const places = search
    .importsOf(source)
    .filter((module) => !isElsewhere(module))
    .flatMap((module) => outerPlaceOf(search, module, name) ?? [])
  return places.length === 1 ? places[0] : undefined
}

/** Finds a name that a source neither declares nor writes after an owner: in the module it imports the name from, or, when no import names it, in the one source of the index that declares it. Called by {@link placesOf}. */
function outsidePlacesOf<Source extends QuotedSource>(
  search: Search<Source>,
  quoted: QuotedName<Source>,
): Found<Source> {
  const { source, name } = quoted
  const isConstant = isConstantName(name)
  const binding = bindingOf(search, source, name)
  // In a module every name is declared or imported: one that is neither is a parameter.
  if (JAVASCRIPT_PATH.test(source.path) && !binding && !isConstant)
    return 'foreign'
  const imported = importedPlaceOf(search, quoted, binding)
  if (imported) return [imported]
  if (binding) return unfollowedBinding(search, source, name, binding)
  const isElsewhere = elsewhereTestOf(search, source, name)
  const only = onlyPlaceIn(search, (module) =>
    isElsewhere(module) ? undefined : outerPlaceOf(search, module, name),
  )
  if (typeof only !== 'string') return only
  // A small word such as `label` is a variable of its function more often than a name several files declare.
  return isConstant || (only === 'several' && /^[A-Z]/.test(name))
    ? 'unseen'
    : 'foreign'
}

/** Gives the name a binding has in its module; `undefined` for a whole module and a default import, which name none. @example originalNameOf({ original: 'ROWS', local: 'rows', … }) // => 'ROWS' */
function originalNameOf(
  binding: ModuleBinding | undefined,
): string | undefined {
  return binding && !['*', 'default'].includes(binding.original)
    ? binding.original
    : undefined
}

/** Tells whether a binding names a file of the repository, not a package. @example isLocalSpecifier({ specifier: './limits', … }) // => true */
function isLocalSpecifier(binding: ModuleBinding | undefined): boolean {
  return Boolean(binding && /^(?:\.|@\/|~\/|#)/.test(binding.specifier))
}

/** Finds where a quoted name is declared: in its own source, in what that source imports, or in the only source that declares it. Called by {@link addDefinitionOf}. */
function placesOf<Source extends QuotedSource>(
  search: Search<Source>,
  quoted: QuotedName<Source>,
): Found<Source> {
  const { owner } = quoted
  if (owner !== undefined && !OWN_TYPE_NAMES.has(owner))
    return memberPlacesOf(search, { ...quoted, owner })
  const own = ownPlaceOf(search, quoted)
  if (own === 'parameter') return 'foreign'
  if (own) return [own]
  return owner === undefined ? outsidePlacesOf(search, quoted) : 'foreign'
}

/** Finds or opens the set of quoted lines of a source. @returns `undefined` when the source is no chosen one and {@link WIKI_DEFINITION_FILE_LIMIT} further ones are in. @example quotedLinesOf(search, constants)?.add(12) */
function quotedLinesOf<Source extends QuotedSource>(
  search: Search<Source>,
  source: Source,
): Set<number> | undefined {
  const known = search.linesByPath.get(source.path)
  if (known) return known
  if (search.furtherSources.length >= WIKI_DEFINITION_FILE_LIMIT)
    return undefined
  search.furtherSources.push(source)
  const opened = new Set<number>()
  search.linesByPath.set(source.path, opened)
  return opened
}

/** Tells whether every line of a definition is quoted already. Called by {@link addPlace}. @example isQuoted(search, 'src/a.ts', [3]) // => true */
function isQuoted<Source extends QuotedSource>(
  search: Search<Source>,
  path: string,
  lines: readonly number[],
): boolean {
  const known = search.linesByPath.get(path)
  return known !== undefined && lines.every((line) => known.has(line))
}

/** Adds the lines of a definition to the quoted ones, unless too many definitions, functions or files are in. Called by {@link addPlace}. @returns Whether they were added. */
function quoteDefinition<Source extends QuotedSource>(
  search: Search<Source>,
  name: string,
  source: Source,
  { lines, neededLines, isUnit }: DefinitionLines,
): boolean {
  const isFull =
    search.additions >= WIKI_DEFINITION_LIMIT ||
    (isUnit && search.units >= WIKI_DEFINITION_UNIT_LIMIT)
  const quotedLines = isFull ? undefined : quotedLinesOf(search, source)
  if (!quotedLines) return false
  for (const line of lines) quotedLines.add(line)
  search.quotedDefinitions.set(name, {
    name,
    path: source.path,
    lines: neededLines,
  })
  search.additions += 1
  if (isUnit) search.units += 1
  return true
}

/**
 * Puts the lines of one definition among the quoted ones.
 * Called by {@link addDefinitionOf} for each place of a name.
 * @returns The lines of a value that was added, whose own names are followed; an empty list for a function, a definition that is quoted already or one that does not fit.
 */
function addPlace<Source extends QuotedSource>(
  search: Search<Source>,
  { name, isOnMatchingLine }: QuotedName<Source>,
  { source, line }: Place<Source>,
): number[] {
  const definition = definitionLinesOf(declarationsIn(search, source), line)
  const isValue = !definition.isUnit
  // The value of a constant named for a secret is not sent, whatever its form.
  if (isValue && isSecretName(name)) {
    if (isOnMatchingLine) search.withheldNames.add(name)
    return []
  }
  if (isQuoted(search, source.path, definition.lines)) {
    search.quotedDefinitions.set(name, {
      name,
      path: source.path,
      lines: definition.neededLines,
    })
    return []
  }
  const wasAdded = quoteDefinition(search, name, source, definition)
  // What a limit leaves out is told as not read, as a gap of the answer.
  if (!wasAdded && isOnMatchingLine) search.unseenNames.add(name)
  return wasAdded && isValue ? definition.lines : []
}

/** Lists the names the lines of a value use besides its own. Called by {@link addDefinitionOf} to follow a value once. @example namesOfValue(search, { source, line: 1 }, [1], 'ROWS') // => [{ name: 'DEFAULT_ROWS', … }] */
function namesOfValue<Source extends QuotedSource>(
  search: Search<Source>,
  place: Place<Source>,
  valueLines: readonly number[],
  ownName: string,
): QuotedName<Source>[] {
  const { codeLines } = declarationsIn(search, place.source)
  return valueLines.flatMap((line) =>
    namesOfLine(codeLines[line]!)
      .filter((used) => used.name !== ownName)
      .map((used) => ({
        ...used,
        source: place.source,
        line,
        isOnMatchingLine: true,
      })),
  )
}

/** Brings the definition of one name. Called by {@link definitionsOfQuotedNames} for each quoted name, and once more for the names a value is made of (`const ROWS = DEFAULT_ROWS`). @returns The names of the values it added. */
function addDefinitionOf<Source extends QuotedSource>(
  search: Search<Source>,
  quoted: QuotedName<Source>,
): QuotedName<Source>[] {
  const places = placesOf(search, quoted)
  if (typeof places !== 'string')
    return places.flatMap((place) =>
      namesOfValue(search, place, addPlace(search, quoted, place), quoted.name),
    )
  // A constant far from the question's words is no gap of the answer.
  if (places === 'unseen' && quoted.isOnMatchingLine)
    search.unseenNames.add(quoted.name)
  return []
}

/**
 * Brings the definitions of the names a question's quoted lines use, so a value is answered from the line that sets it.
 *
 * Why: the excerpt of a use (`limit={OUTPUT_ROWS}`) does not show the value, and the model took it from a comment that was out of date.
 * Called by {@link answerDeepWikiQuestionWithPrompt} after the files and lines are chosen and before the prompt is written. It asks no model and opens no file: it reads only sources that passed every check of the question.
 *
 * @param input - The chosen sources, all sources that may be quoted, the question's words and the import rules.
 * @returns The chosen sources with the definitions' lines on top of their own, at most {@link WIKI_DEFINITION_FILE_LIMIT} further sources with definitions alone, and the names that stay without one.
 * @example
 * definitionsOfQuotedNames({ selected: [bashResult], candidates, words: { terms: ['rows'], identifiers: [] }, importsOf })
 * // => bashResult gains the lines of `const OUTPUT_ROWS = 5` and its comment
 */
export function definitionsOfQuotedNames<Source extends QuotedSource>(
  input: DefinitionInput<Source>,
): QuotedDefinitions<Source> {
  const search: Search<Source> = {
    ...input,
    declarationSources: new Map(),
    bindings: new Map(),
    importStatements: new Map(),
    linesByPath: new Map(
      input.selected.map((source) => [
        source.path,
        new Set(source.selectedLines),
      ]),
    ),
    furtherSources: [],
    quotedDefinitions: new Map(),
    unseenNames: new Set(),
    withheldNames: new Set(),
    additions: 0,
    units: 0,
  }
  for (const { otherUses, ...quoted } of quotedNamesOf(
    input.selected,
    input.words,
  ))
    // The same name can mean another declaration in another function; one that is quoted already costs nothing.
    for (const use of [{}, ...otherUses])
      for (const used of addDefinitionOf(search, { ...quoted, ...use }))
        addDefinitionOf(search, used)
  return {
    selected: [...input.selected, ...search.furtherSources].map((source) => ({
      ...source,
      selectedLines: [...(search.linesByPath.get(source.path) ?? [])].sort(
        (first, second) => first - second,
      ),
    })),
    unseenNames: [...search.unseenNames].filter(
      (name) => !search.quotedDefinitions.has(name),
    ),
    withheldNames: [...search.withheldNames],
    definitions: [...search.quotedDefinitions.values()],
  }
}
