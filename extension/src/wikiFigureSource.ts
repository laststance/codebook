import type { OneBasedLine } from './domainTypes'
import { codePartOf, componentAt, isNameOfFile } from './utils/codePartOf'
import { isComponentSourcePath } from './utils/componentScriptLines'
import { createDrawnCheck } from './utils/createDrawnCheck'
import {
  createFigureGate,
  type FigureGate,
  type GuardedSource,
} from './utils/createFigureGate'
import { createHiddenLineCheck } from './utils/createHiddenLineCheck'
import { createHiddenTextCheck } from './utils/createHiddenTextCheck'
import { createShownWords } from './utils/createShownWords'
import {
  followedImport,
  type FollowedImport,
  type IndexedModules,
} from './utils/followedImport'
import { followedRustModule } from './utils/followedRustModule'
import { hiddenValuesOf } from './utils/hiddenValuesOf'
import type { LineOrders } from './utils/lineOrder'
import { lineOrderOf } from './utils/lineOrderOf'
import { listedPartOf, type ListedPart } from './utils/listedPartOf'
import { markupElementsOf } from './utils/markupElementsOf'
import { lineStartsOf } from './utils/maskedSource'
import {
  maskSecretSourceValues,
  secretRangesOf,
} from './utils/maskSecretSourceValues'
import { onceOf } from './utils/onceOf'
import { isScriptPath } from './utils/parsedScriptOf'
import { rangesByLine } from './utils/rangesByLine'
import {
  scriptExpressionsOf,
  type SourceExpression,
} from './utils/scriptExpressionsOf'
import { scriptSyntaxOf, type ScriptSyntax } from './utils/scriptSyntaxOf'
import {
  scriptUseOf,
  type CodePart,
  type CodeUse,
  type InnerFunction,
  type SoughtCode,
  type UseOrder,
} from './utils/scriptUseOf'
import {
  sourceDecisionsOf,
  type SourceDecision,
} from './utils/sourceDecisionsOf'
import { sourceFlowOf, type SourceFlow } from './utils/sourceFlowOf'
import { sourceLevelsOf, type SourceLevels } from './utils/sourceLevelsOf'
import { sourceTokensOf } from './utils/sourceTokens'
import { sourceTypesOf } from './utils/sourceTypesOf'
import { textRegionsOf } from './utils/textRegionsOf'
import { wordUseOf } from './utils/wordUseOf'
import type { SourceTypes } from './utils/writtenType'

/** How a piece of code uses another one, in words a figure may show. */
type ShownUse = Omit<CodeUse, 'given'> & {
  /** What it is given, each name with its line, and whether that line shows it: a refusal names no other one. */
  given: (CodeUse['given'][number] & { isShown: boolean })[]
}

/** A source file as a figure of the Wiki reads it. Everything but its lines is worked out when a figure asks, and once. */
export type FigureSource = {
  /** The lines as the file has them; no figure and no refusal shows them. */
  readonly raw: readonly string[]
  /** The lines as they may be shown, possible secrets hidden: each line that hides something carries the mask, also one that is hidden whole, and one that repeats what is hidden elsewhere. */
  readonly shown: readonly string[]
  /** What a gate reads of it. */
  guarded: () => GuardedSource
  /** The gate of a page that reads this source and others. */
  gateWith: (others: readonly FigureSource[]) => FigureGate
  /** The same source with all it says behind the gate of a page; by itself it stands behind one of its own. */
  behind: (gate: FigureGate) => FigureSource
  /** Whether words written about the file repeat something it hides. */
  repeatsHidden: (written: string) => boolean
  /** The number of the first line whose hidden part such words repeat. */
  hiddenLineOf: (written: string) => number | undefined
  /** Whether a line of another version of the file repeats something this one hides, so no figure that compares the two may show it. */
  isRepeatedByLine: (line: string) => boolean
  /** What the lines do to the function they stand in. */
  flow: () => SourceFlow
  /** What a script of JavaScript or TypeScript says, read by a parser; `undefined` for a file of another language and for one the parser cannot read. */
  syntax: () => ScriptSyntax | undefined
  /** Which of its lines may change places. */
  order: () => LineOrders
  /** Where the lines decide what happens next, for the publisher's second look. */
  decisions: () => SourceDecision[]
  /** Whether it is a script, or a component with scripts, that the parser cannot read, so nothing is known of its code. */
  isUnread: () => boolean
  /** What a line declares under the name a row of a figure gives it. */
  partAt: (
    line: OneBasedLine,
    name: string,
  ) => (CodePart & { isNameless: boolean }) | undefined
  /** How a piece of its code uses another one, or something of a library. */
  useIn: (
    caller: CodePart,
    sought: SoughtCode,
    options: {
      project: FigureProject
      order: UseOrder
      holder?: SoughtCode | undefined
    },
  ) => ShownUse | undefined
  /** Whether a name is that of the file, for what it declares without one. */
  isNamed: (name: string) => boolean
  /** The component that draws a line. */
  componentAt: (line: OneBasedLine) => string | undefined
  /** Whether an element of a page stands from one line to another; `undefined` for a file of another language, where nobody can tell. */
  drawsIn: (first: number, last: number) => boolean | undefined
  /** What a line of a manifest or a container's file says of the part a figure cites. */
  listedAt: (cited: {
    line: OneBasedLine
    has: string
  }) => ListedPart | undefined
  /** The modules it loads, each with the line that names it and where that leads in a project. */
  importsTo: (indexed: IndexedModules) => readonly {
    line: OneBasedLine
    specifier: string
    target: FollowedImport
  }[]
  /** The files a module it names can be, each with the module inside that file (Rust); none for one outside the project, and `undefined` for one nobody can follow from here. */
  modulesAt: (
    specifier: string,
    indexed: IndexedModules,
  ) => readonly { path: string; inside: string }[] | undefined
  /** Whether it says at its top that it runs in the browser (`'use client'`). */
  isClient: () => boolean
  /** With how much detail each line is first shown. */
  levels: () => SourceLevels
  /** The types the lines declare, each word as it may be shown. */
  types: () => SourceTypes
  /** The regular expressions a script writes, also those a line hides; `undefined` for a script nobody can read. */
  expressions: () => readonly SourceExpression[] | undefined
}

/** The files of a project, as a figure follows a name from one to another. */
export type FigureProject = {
  sourceOf: (path: string) => FigureSource | undefined
  indexed: IndexedModules
}

/**
 * Reads a source file for the figures of a Wiki page: what may be shown of it, what no word may repeat, how its lines run, what it draws and what it loads.
 *
 * Why it is a file of its own: the Wiki's publisher (`skills/codebook/render-wiki.mjs`) runs in the learner's Node and loads this module's bundle, `dist/wikiFigureSource.js`, so figures hide all that a Wiki question hides, from one source, and every place that repeats it.
 * Why nothing is worked out at once: a figure of imports reads every file of a project and shows no line of them, and the search for secrets is the slowest part.
 * Called by the publisher for every file a page's figures cite or read; `explainer-patterns.mjs` then puts them behind one gate ({@link createFigureGate}).
 *
 * @param lines - The file's lines.
 * @param path - Its path, whose extension names the language.
 * @returns The reading.
 * @example
 * const source = readFigureSource(["const token = 'low-entropy'"], 'src/a.ts')
 * source.shown                                // => ['const token = [masked]']
 * source.repeatsHidden('It is low-entropy.')  // => true
 * source.hiddenLineOf('It is low-entropy.')   // => 1
 */
export function readFigureSource(
  lines: readonly string[],
  path: string,
): FigureSource {
  const text = lines.join('\n')
  const search = onceOf(() => {
    // Line by line, so a value over several lines leaves no line that looks empty.
    const hidden = rangesByLine(text, secretRangesOf(lines, path))
    const shown = maskSecretSourceValues(lines, path, hidden)
    const values = hiddenValuesOf(text, path, hidden, shown)
    return {
      guarded: { text, path, hidden, shown, values },
      hiddenLineOf: createHiddenTextCheck(text, path, hidden, shown),
      isInLine: createHiddenLineCheck(values),
    }
  })
  const syntax = onceOf(() => scriptSyntaxOf(lines, path))
  const flow = onceOf(() => sourceFlowOf(lines, path))
  /** The elements of a component's template; a script has none. */
  const markup = onceOf(() =>
    isComponentSourcePath(path) ? markupElementsOf(text, path) : [],
  )
  const useIn = (
    ...[caller, sought, { project, order, holder }]: Parameters<
      FigureSource['useIn']
    >
  ): CodeUse | undefined => {
    const facts = syntax()
    return facts
      ? scriptUseOf(
          caller,
          sought,
          { syntax: facts, markup: markup() },
          {
            project: {
              syntaxOf: (other) => project.sourceOf(other)?.syntax(),
              indexed: project.indexed,
            },
            order,
            holder,
          },
        )
      : wordUseOf(
          caller,
          sought,
          {
            lines,
            flow: flow(),
            linesOf: (other) => project.sourceOf(other)?.raw ?? [],
          },
          order,
        )
  }
  const isDrawnIn = onceOf(() => {
    const facts = syntax()
    return facts && createDrawnCheck(text, path, facts.elements)
  })
  /** What no gate changes, because it holds no word of the file. */
  const facts = {
    raw: lines,
    guarded: () => search().guarded,
    gateWith: (others) =>
      createFigureGate([
        search().guarded,
        ...others.map((other) => other.guarded()),
      ]),
    repeatsHidden: (written) => search().hiddenLineOf(written) !== undefined,
    hiddenLineOf: (written) => search().hiddenLineOf(written),
    isRepeatedByLine: (line) =>
      search().isInLine(line) || search().hiddenLineOf(line) !== undefined,
    flow,
    syntax,
    isUnread: () => isScriptPath(path) && syntax() === undefined,
    decisions: () =>
      sourceDecisionsOf(
        {
          text,
          tokens: sourceTokensOf(text, textRegionsOf(text, path)),
          lineStarts: lineStartsOf(text),
        },
        path,
      ),
    partAt: (line, name) =>
      isScriptPath(path) && !syntax()
        ? undefined
        : codePartOf(
            { line, name },
            {
              path,
              lineCount: lines.length,
              syntax: syntax(),
              endOf: flow().endOfDeclaration,
            },
          ),
    isNamed: (name) => isNameOfFile(name, path),
    drawsIn: (first, last) => isDrawnIn()?.(first, last),
    importsTo: (indexed) =>
      (syntax()?.imports ?? []).map(({ line, specifier }) => ({
        line,
        specifier,
        target: followedImport(specifier, path, indexed),
      })),
    modulesAt: (specifier, indexed) => {
      if (/\.rs$/i.test(path))
        return followedRustModule(specifier, path, indexed.paths)
      const target = followedImport(specifier, path, indexed)
      if (target.kind === 'file') return [{ path: target.path, inside: '' }]
      // Without a manifest a package and a folder of the project's configuration look the same.
      const isOutside = target.kind === 'package' && indexed.dependencies
      return isOutside ? [] : undefined
    },
    isClient: () => syntax()?.directives.includes('use client') === true,
    levels: onceOf(() => sourceLevelsOf(lines, path)),
    expressions: onceOf(() => scriptExpressionsOf(lines, path)),
  } satisfies Partial<FigureSource>
  const behind = (gateOf: () => FigureGate): FigureSource => {
    const shown = onceOf(() => gateOf().linesOf(search().guarded))
    const isHidden = (words: string): boolean =>
      search().hiddenLineOf(words) !== undefined || gateOf().hidesWord(words)
    /** Words of the file for a figure or a refusal, unless they hold what a source hides: a password in the address of a module. */
    const shownWords = (words: string | undefined): string | undefined =>
      words !== undefined && !isHidden(words) ? words : undefined
    /** The names of a function inside another one, as far as they may be shown. */
    const shownInner = ({ name, handedTo }: InnerFunction): InnerFunction => ({
      name: shownWords(name),
      handedTo: handedTo && { ...handedTo, name: shownWords(handedTo.name) },
    })
    return {
      ...facts,
      get shown() {
        return shown()
      },
      behind: (gate) => behind(() => gate),
      order: onceOf(() => lineOrderOf(lines, path, { flow: flow(), isHidden })),
      useIn: (caller, sought, options) => {
        const use = useIn(caller, sought, options)
        const isOtherShown =
          use?.other === undefined || shownWords(use.other) !== undefined
        return (
          use && {
            ...use,
            // A name can hold a text of the file: `store['secret'].load()`.
            writtenAs: shownWords(use.writtenAs) ?? sought.name,
            inner: use.inner && shownInner(use.inner),
            module: shownWords(use.module),
            other: isOtherShown ? use.other : 'the one of a package',
            given: use.given
              .filter(({ name }) => !gateOf().hidesWord(name))
              .map(({ name, line }) => ({
                name,
                line,
                isShown: shown()[line - 1]?.includes(name) === true,
              })),
          }
        )
      },
      componentAt: (line) => {
        const read = syntax()
        return read && shownWords(componentAt(line, { path, syntax: read }))
      },
      listedAt: (cited) => listedPartOf(shown(), path, cited),
      types: onceOf(() => {
        const { guarded, hiddenLineOf } = search()
        const shownWord = createShownWords(
          text,
          guarded.hidden,
          guarded.shown,
          (written) => hiddenLineOf(written) !== undefined,
          gateOf(),
        )
        return sourceTypesOf(lines, path, { shownWord, syntax: syntax() })
      }),
    }
  }
  return behind(onceOf(() => createFigureGate([search().guarded])))
}
