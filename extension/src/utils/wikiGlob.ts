import {
  WIKI_EXCLUSION_LIMIT_CHARS,
  WIKI_EXCLUSIONS_LIMIT_CHARS,
} from '../constants'

/** A part of a glob: a text that stands for itself, one character or any number of them of a kind, or a choice between sequences of parts. */
type GlobPart =
  | { kind: 'text'; text: string }
  | { kind: 'one'; isTaken: (sign: string) => boolean }
  | { kind: 'many'; isTaken: (sign: string) => boolean }
  | { kind: 'choice'; choices: GlobPart[][] }

/** What makes an exclusion a glob. */
const GLOB_SIGN = /[*?[{]|[+@!]\(/
/** The forms of a shell's globs that are not read: `+(a|b)` and its like, a range of numbers or letters in braces, and a named set of characters. */
const UNREAD_GLOB =
  /[?*+@!]\(|\{(?:-?\d+|[a-z])\.\.(?:-?\d+|[a-z])(?:\.\.-?\d+)?\}|\[\[:/i
/** What a glob is cut into: each sign that stands for more than itself, each sign of braces, and the text between them. */
const GLOB_TOKEN = /\*\*\/|\*\*|\*|\?|\[([!^]?)([^\]]+)\]|[^*?[{},]+|[^]/g

const isInName = (sign: string): boolean => sign !== '/'
const isAny = (): boolean => true
/** The part of each sign of a glob, by the sign: a star and a question mark stay within one name, a double star crosses folders, and with its slash it also stands for no folder. */
const PART_OF_SIGN = new Map<string, GlobPart>([
  ['*', { kind: 'many', isTaken: isInName }],
  ['?', { kind: 'one', isTaken: isInName }],
  ['**', { kind: 'many', isTaken: isAny }],
  [
    '**/',
    {
      kind: 'choice',
      choices: [
        [],
        [
          { kind: 'many', isTaken: isAny },
          { kind: 'text', text: '/' },
        ],
      ],
    },
  ],
])

/**
 * Follows a sequence of parts through a path.
 *
 * Why neither a regular expression nor `matchesGlob` of Node: a cloned repository writes its Wiki's exclusions, and with these `+(a|aa)b` or a row of stars took minutes for one path, on the thread of every extension of the window. Here each place of the path is judged once for each part, however many ways lead there, so the time is one length times the other.
 * Called by {@link isCoveredByWikiGlob}, and by {@link endsOfPart} for a choice.
 *
 * @param parts - The parts, in order.
 * @param starts - The places in the path where the first one may begin, in order.
 * @param path - The path.
 * @returns The places where the last one may end, in order.
 * @example endsOf([{ kind: 'text', text: 'ab' }], [0, 1], 'abc') // => [2]
 */
function endsOf(
  parts: readonly GlobPart[],
  starts: readonly number[],
  path: string,
): readonly number[] {
  let ends = starts
  for (const part of parts) ends = endsOfPart(part, ends, path)
  return ends
}

/** Follows one part of a glob ({@link endsOf}). @example endsOfPart({ kind: 'one', isTaken: isInName }, [0], 'abc') // => [1] */
function endsOfPart(
  part: GlobPart,
  starts: readonly number[],
  path: string,
): readonly number[] {
  if (part.kind === 'many') return endsOfRuns(part.isTaken, starts, path)
  if (part.kind === 'text')
    return starts
      .filter((at) => path.startsWith(part.text, at))
      .map((at) => at + part.text.length)
  if (part.kind === 'one')
    return starts
      .filter((at) => at < path.length && part.isTaken(path.charAt(at)))
      .map((at) => at + 1)
  const ends = part.choices.flatMap((choice) => endsOf(choice, starts, path))
  return [...new Set(ends)].sort((one, other) => one - other)
}

/** Follows any number of characters of a kind, none included ({@link endsOf}). @example endsOfRuns(isInName, [0], 'ab/c') // => [0, 1, 2] */
function endsOfRuns(
  isTaken: (sign: string) => boolean,
  starts: readonly number[],
  path: string,
): readonly number[] {
  const ends: number[] = []
  for (const start of starts) {
    // The run from an earlier place came by here already.
    if (start <= (ends.at(-1) ?? -1)) continue
    let at = start
    ends.push(at)
    while (at < path.length && isTaken(path.charAt(at))) ends.push((at += 1))
  }
  return ends
}

/** Tells whether a character is in a set of a glob, as `a-z_` lists it. Called for the set of a {@link GlobPart}. @example isInSet('a-z', 'q') // => true */
function isInSet(members: string, sign: string): boolean {
  for (let at = 0; at < members.length; at += 1) {
    const first = members.charAt(at)
    // A hyphen at either end of the set stands for itself.
    if (members[at + 1] === '-' && at + 2 < members.length) at += 2
    if (first <= sign && sign <= members.charAt(at)) return true
  }
  return false
}

/** Reads a token of a glob that is no sign of its braces. Called by {@link globPartsOf}. @example partOf(['ab']) // => { kind: 'text', text: 'ab' } */
function partOf([token, negation, members]: RegExpMatchArray): GlobPart {
  return members === undefined
    ? (PART_OF_SIGN.get(token) ?? { kind: 'text', text: token })
    : {
        kind: 'one',
        isTaken: (sign) =>
          isInName(sign) && isInSet(members, sign) === (negation === ''),
      }
}

/** Reads closed braces: a choice, or, around a single one, braces that stand for themselves, as in a shell. Called by {@link globPartsOf}. */
const partsOfBraces = (choices: GlobPart[][]): GlobPart[] =>
  choices.length > 1
    ? [{ kind: 'choice', choices }]
    : [
        { kind: 'text', text: '{' },
        ...choices.flat(),
        { kind: 'text', text: '}' },
      ]

/** The braces that a reader of a glob stands in, or the whole glob: their choices, the last of which takes the next part, and what is around them. */
type Braces = {
  choices: GlobPart[][]
  last: GlobPart[]
  around: Braces | undefined
}

/** Opens braces with one empty choice. Called by {@link globPartsOf} for the glob itself, and by {@link bracesAfter}. */
function openBraces(around?: Braces): Braces {
  const last: GlobPart[] = []
  return { choices: [last], last, around }
}

/** Takes the next token of a glob. Called by {@link globPartsOf}. @returns The braces that the token after it stands in. */
function bracesAfter(token: RegExpMatchArray, braces: Braces): Braces {
  const { around } = braces
  if (token[0] === '{') return openBraces(braces)
  if (around && token[0] === '}') {
    around.last.push(...partsOfBraces(braces.choices))
    return around
  }
  if (around && token[0] === ',') braces.choices.push((braces.last = []))
  else braces.last.push(partOf(token))
  return braces
}

/**
 * Reads a glob: {@link PART_OF_SIGN}, `{a,b}` is a choice, and `[a-z]` or `[!a-z]` a set; every other character stands for itself.
 * Called by {@link partsOfExclusion}.
 * @returns The parts; `undefined` for braces that do not pair.
 * @example globPartsOf('a{b') // => undefined
 */
function globPartsOf(glob: string): readonly GlobPart[] | undefined {
  let braces = openBraces()
  for (const token of glob.matchAll(GLOB_TOKEN))
    braces = bracesAfter(token, braces)
  return braces.around ? undefined : braces.last
}

/**
 * Reads an entry of a Wiki's `excludedPaths`.
 * Called by {@link isCoveredByWikiGlob} and {@link areWikiExclusionsReadable}.
 * @returns
 * - A glob: its parts
 * - A path: none
 * - An entry that cannot be read, a glob of another form ({@link UNREAD_GLOB}, {@link globPartsOf}) or one of more than {@link WIKI_EXCLUSION_LIMIT_CHARS} characters: `undefined`
 * @example partsOfExclusion('+(a|aa)b') // => undefined
 */
function partsOfExclusion(entry: string): readonly GlobPart[] | undefined {
  if (entry.length > WIKI_EXCLUSION_LIMIT_CHARS) return undefined
  if (!GLOB_SIGN.test(entry)) return []
  return UNREAD_GLOB.test(entry) ? undefined : globPartsOf(entry)
}

/**
 * Tells whether an exclusion is a glob that matches a path or a folder above it.
 * Called by {@link matchesWikiExclusion}; the bundled renderer reads an entry the same way (`stepsOfExclusion` of `skills/codebook/render-wiki.mjs`), which a test compares.
 *
 * @param path - A repository path.
 * @param entry - The exclusion, without a slash at its end.
 * @returns `false` also for a path and for an entry that cannot be read, which {@link areWikiExclusionsReadable} tells.
 * @example isCoveredByWikiGlob('packages/web/dist/app.js', 'packages/*\/dist') // => true
 */
export function isCoveredByWikiGlob(path: string, entry: string): boolean {
  const parts = partsOfExclusion(entry) ?? []
  return (
    parts.length > 0 &&
    endsOf(parts, [0], path).some(
      (end) => end === path.length || path[end] === '/',
    )
  )
}

/**
 * Tells whether a Wiki's exclusions can be read, so that somebody can say what it leaves out. The publisher refuses any other list, so a Wiki that holds one comes from an earlier version or from somebody else.
 * Called by {@link inspectDeepWikiFreshness} before it looks for added files, and by {@link createWikiConversationRoutes} before a question chooses files.
 * @param excludedPaths - The manifest's `excludedPaths`.
 * @returns `false` when an entry cannot be read ({@link partsOfExclusion}), or when all have more than {@link WIKI_EXCLUSIONS_LIMIT_CHARS} characters together.
 * @example areWikiExclusionsReadable(['dist', '+(a|aa)b']) // => false
 */
export const areWikiExclusionsReadable = (
  excludedPaths: readonly string[],
): boolean =>
  excludedPaths.every((entry) => partsOfExclusion(entry) !== undefined) &&
  excludedPaths.reduce((sum, entry) => sum + entry.length, 0) <=
    WIKI_EXCLUSIONS_LIMIT_CHARS
