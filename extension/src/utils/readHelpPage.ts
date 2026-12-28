import {
  CHAT_ANSWER_LIMIT_BYTES,
  REPOSITORY_BROWSER_PROFILE,
} from '../constants'
import { StudyError } from '../errors'
import {
  adapterPageAddressOf,
  BROWSER_ADAPTER_PAGES,
  BROWSER_QUICK_START_RULES,
  HELP_SECTION_TOPICS,
  HELP_START_PAGES,
  type HelpPassage,
  type HelpStartPage,
} from '../helpStartPages'

import { answerBytesOf, foldToFit } from './foldToFit'
import { memberAt } from './memberAt'

/** What follows a help's address when the whole help is read, for a program; a chat reads the start page and the sections. */
const WHOLE_HELP_SUFFIX = '/all'

/** Says which values of a start page's example are replaced; {@link HelpStartPage.exampleChanges} says what else changes for another runner. */
const EXAMPLE_USE =
  'Replace each value in <…>, and the paths, lines, names, ports, selectors and inspections, which are only examples. Keep profile, version and every mode.'

/** Ends {@link EXAMPLE_USE} on the page of a profile whose runs all take the example's adapter. */
const ONE_ADAPTER = 'Keep the adapter too.'

/** How an example names the article its stops are cited in. */
const ARTICLE_PLACEHOLDERS = {
  bookId: '<bookId from codebook_publish_book>',
  revision: '<revision from codebook_publish_book>',
  nodeId: '<id of the published node that cites every stop>',
}

/** The members of an example that hold a file's hash, each with the member beside it that names the file. */
const HASHED_BY: Readonly<Record<string, string>> = {
  hash: 'path',
  testHash: 'testFile',
}

/** The members of a section that a chat needs before its details, which give way last when the section is folded. */
const FIRST_NEEDED_MEMBERS: ReadonlySet<string> = new Set([
  'summary',
  'routerChoice',
  'selectionRule',
  'configuration',
  'configurationNested',
  'example',
  'copyFrom',
  'callOrder',
])

/** What the learner hears first on each browser adapter's start page, by the section that is that page. */
const ADAPTER_DUTIES: ReadonlyMap<string, readonly string[]> = new Map(
  Object.values(BROWSER_ADAPTER_PAGES).flatMap((page) =>
    'section' in page
      ? [[page.section, page.tellTheLearnerFirst] as const]
      : [],
  ),
)

/** Says how a chat chooses among the places that carry one anchor. */
const SHARED_ANCHOR_USE =
  'Several sections carry this anchor. Take the entry of the adapter that ran.'

/** The longest text of a section that says nothing a list of sections should offer: a version, an adapter's name. */
const SECTION_WORD_LIMIT_CHARS = 64

/** The longest list of names a refusal of an unknown section repeats. */
const SECTION_NAMES_LIMIT_CHARS = 1_500

/**
 * Gives a passage of a help as it stands there.
 * @param help - The whole help.
 * @param passage - The section, and how the entry of a list section begins.
 * @returns The section, or that one entry.
 * @throws When the help has no such section, or not exactly one such entry: the start page then names a text that was reworded or moved.
 * @example helpPassageOf({ stops: ['A stop belongs to its line.', 'Each stop pauses once.'] }, { from: 'stops', beginning: 'Each stop' }) // => 'Each stop pauses once.'
 */
function helpPassageOf(help: unknown, passage: HelpPassage): unknown {
  const { from, beginning } = passage
  const section = memberAt(help, from.split('.'))
  if (section === undefined) throw new Error(`The help has no section ${from}.`)
  if (beginning === undefined) return section
  const entries = Array.isArray(section)
    ? section.filter(
        (entry) => typeof entry === 'string' && entry.startsWith(beginning),
      )
    : []
  if (entries.length !== 1)
    throw new Error(
      `The help's section ${from} has ${entries.length} entries that begin with "${beginning}".`,
    )
  return entries[0]
}

/** Lists the texts of a start page, a list section entry by entry. @example textsOf(help, ['Read first.', { from: 'confirmation' }]) // => ['Read first.', 'Before the command starts, …', …] */
function textsOf(help: unknown, texts: HelpStartPage['rules']): unknown[] {
  return texts.flatMap((text) =>
    typeof text === 'string' ? text : helpPassageOf(help, text),
  )
}

/**
 * Marks what an example of a help leaves open the same way on every start page: the article it names and each hash read as the answer they are copied from.
 * @param value - The example, or a part of it.
 * @returns A copy with `book` and every hash as placeholders.
 * @example markedExampleOf({ source: { path: 'src/a.ts', hash: '000…' } }) // => { source: { path: 'src/a.ts', hash: '<hash from codebook_source of src/a.ts>' } }
 */
function markedExampleOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(markedExampleOf)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([name, member]) => {
      if (name === 'book')
        return [name, { ...ARTICLE_PLACEHOLDERS, anchorIndex: 0 }]
      const hashed = HASHED_BY[name]
      return [
        name,
        hashed === undefined
          ? markedExampleOf(member)
          : `<hash from codebook_source of ${String(Reflect.get(value, hashed))}>`,
      ]
    }),
  )
}

/** Completes a configuration example to a whole `codebook_start`. @example completeStartOf('rust-test', configuration).key // => '<a new key for this start>' */
function completeStartOf(profile: string, configuration: unknown) {
  return {
    instanceId: '<instanceId from codebook_status>',
    profile,
    key: '<a new key for this start>',
    configuration,
  }
}

/**
 * Lists the sections of a help that hold more than its start page, with a few words on each and the address they are read at.
 * @param uri - The help's address.
 * @param help - The whole help.
 * @param shown - The sections the start page gives whole, or names elsewhere.
 * @returns The address pattern, then each section by name; a new section without a topic is listed by its name alone.
 * @example sectionsOf('codebook://help/swift-test', { limits: {}, adapter: 'swiftc-command' }, new Set()) // => { readAt: 'codebook://help/swift-test/<section>', limits: 'times, sizes and what does not run' }
 */
function sectionsOf(uri: string, help: object, shown: ReadonlySet<string>) {
  const listed = Object.entries(help).filter(
    ([name, section]) =>
      !shown.has(name) &&
      !(
        typeof section === 'string' &&
        section.length <= SECTION_WORD_LIMIT_CHARS
      ),
  )
  return {
    readAt: `${uri}/<section>`,
    ...Object.fromEntries(
      listed.map(([name]) => [name, HELP_SECTION_TOPICS[name] ?? '']),
    ),
  }
}

/** Names the sections a start page gives whole. @example wholeSectionsOf(page) // => Set { 'example', 'entry', 'testSelection' } */
function wholeSectionsOf(page: HelpStartPage): string[] {
  return [
    page.example,
    ...[
      ...page.rules,
      ...page.tellTheLearnerFirst,
      ...page.callsToFirstStop,
    ].flatMap((text) =>
      typeof text === 'string' || text.beginning !== undefined ? [] : text.from,
    ),
  ]
}

/** Names each browser adapter's start page. @example browserAdapterPages()['vite-dev'].readAt // => 'codebook://help/repository-browser/viteQuickStart' */
function browserAdapterPages() {
  return Object.fromEntries(
    Object.entries(BROWSER_ADAPTER_PAGES).map(([adapter, page]) => [
      adapter,
      { when: page.when, readAt: adapterPageAddressOf(page) },
    ]),
  )
}

/** Gives the whole `codebook_start` that a start page shows, with the profile it is of: a help can stand for one adapter of a profile, and its example is then the configuration alone. Called by {@link startPageOf}. */
function shownStartOf(
  page: HelpStartPage,
  help: object,
  profile: string,
): { profile: string; example: unknown } {
  const example = markedExampleOf(helpPassageOf(help, { from: page.example }))
  if (!page.completes) return { profile, example }
  const { profile: completed } = page.completes
  return { profile: completed, example: completeStartOf(completed, example) }
}

/**
 * Builds a profile's start page: which question it answers, one complete `codebook_start`, the rules that refuse most often, what the learner hears before the start, the calls to the first stop, and the address of every section of the help.
 * @param profile - The profile whose help it is.
 * @param help - The whole help.
 * @param uri - The help's address.
 * @returns The page; a help without an entry in {@link HELP_START_PAGES} (a small one, or that of a new profile) answers itself, folded to fit.
 */
function startPageOf(profile: string, help: object, uri: string): unknown {
  const page = Object.hasOwn(HELP_START_PAGES, profile)
    ? HELP_START_PAGES[profile]
    : undefined
  if (!page) return foldToFit(help, uri)
  const shown = shownStartOf(page, help, profile)
  const isBrowser = profile === REPOSITORY_BROWSER_PROFILE
  return foldToFit(
    {
      profile: shown.profile,
      chooseWhen: page.chooseWhen,
      ...(isBrowser && {
        adapters: browserAdapterPages(),
      }),
      example: shown.example,
      exampleUse: `${EXAMPLE_USE} ${page.exampleChanges ?? ONE_ADAPTER}`,
      rules: textsOf(help, page.rules),
      tellTheLearnerFirst: textsOf(help, page.tellTheLearnerFirst),
      callsToFirstStop: textsOf(help, page.callsToFirstStop),
      sections: sectionsOf(
        uri,
        help,
        new Set([
          ...wholeSectionsOf(page),
          ...(isBrowser ? ADAPTER_DUTIES.keys() : []),
        ]),
      ),
    },
    uri,
  )
}

/**
 * Answers one section of a help, or a member of it, folded to fit; an adapter's quick start with the rules every browser start needs and what the learner hears first beside it.
 * @param help - The whole help.
 * @param uri - The help's address.
 * @param path - The steps from the help to the member.
 * @returns The member under its own name.
 * @throws `NOT_FOUND`, naming what the last known step holds, for a path that names nothing.
 */
function helpSectionOf(
  help: object,
  uri: string,
  path: readonly string[],
): unknown {
  const member = memberAt(help, path)
  if (member === undefined)
    throw new StudyError('NOT_FOUND', describeUnknownSection(help, uri, path))
  const address = [uri, ...path.map(encodeURIComponent)].join('/')
  const name = path.at(-1) ?? ''
  const tellTheLearnerFirst =
    path.length === 1 ? ADAPTER_DUTIES.get(name) : undefined
  if (tellTheLearnerFirst) {
    const beside = { rules: BROWSER_QUICK_START_RULES, tellTheLearnerFirst }
    const quickStart = foldToFit(
      member,
      address,
      CHAT_ANSWER_LIMIT_BYTES - answerBytesOf(beside),
      FIRST_NEEDED_MEMBERS,
    )
    return Object.assign({}, quickStart, beside)
  }
  return {
    [name]: foldToFit(
      member,
      address,
      CHAT_ANSWER_LIMIT_BYTES - answerBytesOf({ [name]: '' }),
      FIRST_NEEDED_MEMBERS,
    ),
  }
}

/** Words the refusal of a help address that names nothing, with the names that do exist where the path went wrong. @example describeUnknownSection({ limits: {} }, 'codebook://help/x', ['limit']) // => 'codebook://help/x has no section "limit". It has: limits.' */
function describeUnknownSection(
  help: object,
  uri: string,
  path: readonly string[],
): string {
  const known = path.findIndex(
    (_, index) => memberAt(help, path.slice(0, index + 1)) === undefined,
  )
  const parent = memberAt(help, path.slice(0, known))
  const names =
    typeof parent === 'object' && parent !== null
      ? Object.keys(parent).join(', ')
      : ''
  const parentUri = [uri, ...path.slice(0, known)].join('/')
  return `${parentUri} has no section "${path[known]}". ${names.length > 0 && names.length <= SECTION_NAMES_LIMIT_CHARS ? `It has: ${names}.` : `Read ${parentUri} for the sections it has.`}`
}

/**
 * Finds every entry that carries an address as its `anchor`, as refusals and helps write it (`…#LIBRARY_BUILD_UNSUPPORTED`).
 * @param value - The help, or the member searched.
 * @param uri - The whole address with its anchor.
 * @returns The steps to each entry, in the help's order.
 * @example anchorPathsOf({ limits: { anchor: 'codebook://help/x#a' } }, 'codebook://help/x#a') // => [['limits']]
 */
function anchorPathsOf(value: unknown, uri: string): string[][] {
  if (typeof value !== 'object' || value === null) return []
  if (Reflect.get(value, 'anchor') === uri) return [[]]
  return Object.entries(value).flatMap(([name, member]) =>
    anchorPathsOf(member, uri).map((below) => [name, ...below]),
  )
}

/** Finds the first member of a help that has the name an anchor gives, for an anchor no entry carries. @example namedPathOf({ viteLibrary: {} }, 'viteLibrary') // => ['viteLibrary'] */
function namedPathOf(value: unknown, name: string): string[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  if (Object.hasOwn(value, name)) return [name]
  for (const [step, member] of Object.entries(value)) {
    const below = namedPathOf(member, name)
    if (below) return [step, ...below]
  }
  return undefined
}

/** Names the browser adapter a section of the repository-browser help belongs to, `undefined` for one that every adapter shares. @example adapterOfSection('vitePackageRoot') // => 'vite-dev' */
function adapterOfSection(section: string): string | undefined {
  return Object.entries(BROWSER_ADAPTER_PAGES).find(([, page]) =>
    page.sectionPrefixes.some((prefix) => section.startsWith(prefix)),
  )?.[0]
}

/** Labels a place that carries a shared anchor with its section, the adapters that section belongs to and the text itself. */
type AnchorPlace = {
  path: readonly string[]
  label: { adapters?: string[]; section: string | undefined }
  entry: unknown
}

/** Lists the places that carry an anchor; one whose text another place has too stands once, with the adapters of both. */
function anchorPlacesOf(
  help: object,
  paths: readonly (readonly string[])[],
): AnchorPlace[] {
  const places = new Map<string, AnchorPlace>()
  for (const path of paths) {
    const entry = memberAt(help, path)
    const text = JSON.stringify(entry)
    const [section] = path
    const place = places.get(text) ?? { path, label: { section }, entry }
    const adapter = adapterOfSection(section ?? '')
    if (adapter)
      place.label = {
        adapters: [...(place.label.adapters ?? []), adapter],
        section: place.label.section,
      }
    places.set(text, place)
  }
  return [...places.values()]
}

/**
 * Answers an anchor with every place of the help that carries it. Several places are told apart by the adapter and the section they belong to: a Next and a Vite run name the same anchor for refusals whose recoveries differ.
 * @param help - The whole help.
 * @param uri - The help's address.
 * @param anchor - What follows the `#`.
 * @param paths - The steps to each place.
 * @returns The place, or the list of them, under the anchor's name; an adapter's quick start as its own address answers it; places too long to stand whole together are folded to an equal share each.
 */
function anchorAnswerOf(
  help: object,
  uri: string,
  anchor: string,
  paths: readonly (readonly string[])[],
): unknown {
  const [first] = paths
  // An adapter's quick start is its start page at its anchor too, with the rules and what the learner hears first.
  if (first?.length === 1 && ADAPTER_DUTIES.has(first[0] ?? ''))
    return helpSectionOf(help, uri, first)
  const places = anchorPlacesOf(help, paths)
  const answerWithin = (share: number) => {
    const entries = places.map(({ path, label, entry }) => {
      const address = [uri, ...path.map(encodeURIComponent)].join('/')
      if (places.length === 1) return foldToFit(entry, address, share)
      const room = share - answerBytesOf(label)
      return Object.assign({}, label, foldToFit(entry, address, room))
    })
    return entries.length === 1
      ? { [anchor]: entries[0] }
      : { use: SHARED_ANCHOR_USE, [anchor]: entries }
  }
  const whole = answerWithin(Infinity)
  if (answerBytesOf(whole) <= CHAT_ANSWER_LIMIT_BYTES) return whole
  const frame = answerBytesOf({ use: SHARED_ANCHOR_USE, [anchor]: [] })
  return answerWithin(
    Math.floor((CHAT_ANSWER_LIMIT_BYTES - frame) / places.length),
  )
}

/**
 * Answers a help address so that a chat reads it whole and at once: the start page of a profile at its help's own address, one section or member at the address below it, or the place an anchor names.
 *
 * Why it exists: the helps hold 20 to 420 KB, of which a start needs a few fields; chats got them as files and searched them with 5 to 18 shell commands before each start. Every text stays in the one help it is written in, and the pages are cut from it. Called by {@link readResource} before any other resource.
 * @param uri - The address read.
 * @param readWhole - Reads the whole help at its address with {@link WHOLE_HELP_SUFFIX}.
 * @returns The page; `undefined` for an address that is no help, or the whole help's own.
 * @throws `NOT_FOUND` for an unknown help, section or anchor.
 * @example
 * await readHelpPage('codebook://help/swift-test', readWhole) // the start page
 * await readHelpPage('codebook://help/errors/BUSY', readWhole) // => { BUSY: '…' }
 */
export async function readHelpPage(
  uri: string,
  readWhole: (uri: string) => Promise<object>,
): Promise<unknown> {
  const route =
    /^(codebook:\/\/help\/([a-z-]+))((?:\/[^/#]+)*)(?:#([^#]+))?$/.exec(uri)
  const [, helpUri, profile, below = '', anchor] = route ?? []
  if (!helpUri || !profile || below === WHOLE_HELP_SUFFIX) return undefined
  const help = await readWhole(`${helpUri}${WHOLE_HELP_SUFFIX}`)
  if (anchor !== undefined) {
    const places = anchorPathsOf(help, uri)
    if (places.length > 0) return anchorAnswerOf(help, helpUri, anchor, places)
    const named = namedPathOf(help, anchor)
    if (named) return helpSectionOf(help, helpUri, named)
    throw new StudyError(
      'NOT_FOUND',
      `Nothing in this help carries the anchor #${anchor}. Read ${helpUri} for its sections.`,
    )
  }
  const path = below.split('/').slice(1).map(decodeURIComponent)
  return path.length === 0
    ? startPageOf(profile, help, helpUri)
    : helpSectionOf(help, helpUri, path)
}
