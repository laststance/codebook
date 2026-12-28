import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

import type { OneBasedLine } from './domainTypes'
import type { PhpRunningCopies, PlaceInFile } from './phpDebugTypes'
import { isInsideFolder } from './utils/isInsideFolder'
import { isBladeTemplate, phpBlockOfTemplate } from './utils/phpBlockOfTemplate'
import { phpRegionsOf } from './utils/phpRegionsOf'
import type { NamedValue } from './utils/readPhpEnvFileValues'

/** Where Laravel writes what it makes of the views, below the application's folder, unless a setting names another folder. */
const COMPILED_VIEWS = 'storage/framework/views'
/** Where Livewire 4 writes the classes it cuts out of components, below the compiled views. */
const CLASSES_FOLDER = 'livewire/classes'
/** How much of the hash of a component's place Livewire takes for the name of its copy. */
const COPY_NAME_LENGTH = 8
/** The setting by which an application names another folder for them. */
const COMPILED_VIEWS_SETTING = 'VIEW_COMPILED_PATH'
/** The mark that Livewire's own command puts before a component's name; the class file goes without it. */
const LIVEWIRE_MARK = /⚡[\uFE0E\uFE0F]?/gu
/** A comment, as Livewire reads one. */
const COMMENT = /\/\/[^\n]*|\/\*[^]*?\*\//g
/** What Livewire takes for the beginning of the class. */
const NEW = /\bnew\b/
/** The same where the code returns it already. */
const RETURNED_NEW = /\breturn\s+(?=new\b)/
/** A class without a name, where the code makes one; a comment in between stands as slashes. */
const CLASS =
  /new[\s/]+(?:#\[[^]*?\][\s/]*)?(?:(?:final|readonly)[\s/]+)*class\b/iy

/**
 * Lists the folders that a project's settings files name for compiled views.
 * Called by {@link planLaravelRun} and {@link readPhpProjectSettings}: each counts, because nobody knows before the run which file is in force.
 * @param settings - What the settings files and the declaration set; a path that is not absolute depends on where PHP runs and is left out.
 * @example compiledViewFolders([{ name: 'VIEW_COMPILED_PATH', value: '/tmp/views' }]) // => ['/tmp/views']
 */
export function compiledViewFolders(settings: readonly NamedValue[]): string[] {
  const folders = settings
    .filter(({ name }) => name === COMPILED_VIEWS_SETTING)
    .map(({ value }) => value)
    .filter((folder) => isAbsolute(folder))
  // A settings file is read in more than one way, so one value comes several times.
  return [...new Set(folders)]
}

/** Reads a text that may not exist, or not yet. */
function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** Whether a file is the class of a component that has a folder of its own: `counter/counter.php`, or `⚡counter/counter.php`, beside its template. */
function isClassOfFolderComponent(path: string): boolean {
  const name = basename(path, '.php')
  const folder = dirname(path)
  return (
    basename(folder).replaceAll(LIVEWIRE_MARK, '') === name &&
    existsSync(join(folder, `${name}.blade.php`))
  )
}

/** Finds where Livewire writes `return ` so that a component's file gives its class back: before the first `new`, unless one stands there. @returns -1 when it writes none. */
function placeOfReturn(code: string): number {
  const newAt = code.search(NEW)
  const returned = RETURNED_NEW.exec(code)
  const isReturned =
    returned !== null && returned.index + returned[0].length === newAt
  return isReturned ? -1 : newAt
}

/** Lists what Livewire can make of a component's code without changing what it does. Read in `Parser::ensureAnonymousClassHasReturn`: 4.4 passes over comments, 4.0 and 4.1 did not. */
function copiesMadeOf(written: string): string[] {
  const withSlashes = written.replace(COMMENT, (comment) =>
    '/'.repeat(comment.length),
  )
  return [withSlashes, written].flatMap((read) => {
    const place = placeOfReturn(read)
    if (place === -1) return [written]
    const kind = phpRegionsOf(written).find(
      ({ start, end }) => start <= place && place < end,
    )?.kind
    CLASS.lastIndex = place
    // One `return ` more changes nothing that runs in a comment and before the class.
    return kind === 'comment' || (!kind && CLASS.test(withSlashes))
      ? [`${written.slice(0, place)}return ${written.slice(place)}`]
      : []
  })
}

/**
 * Whether a copy was made of a component's code as it stands today: everything up to the last brace of its class, before which Livewire puts methods of its own.
 * @param written - The code up to that brace.
 */
function holds(copy: string, written: string): boolean {
  return copiesMadeOf(written).some((made) => copy.startsWith(made))
}

/** Finds the line of a component's file at which the copy of its class begins. @returns Nothing for a copy that holds other code, and for a place in what Livewire added. */
function classLineBehind(
  source: string,
  { path, line }: PlaceInFile,
): OneBasedLine | undefined {
  const block = phpBlockOfTemplate(readIfThere(source) ?? '')
  if (!block) return undefined
  const written = block.text.slice(0, block.text.lastIndexOf('}'))
  if (written === '' || line > written.split('\n').length) return undefined
  return holds(readIfThere(path) ?? '', written) ? block.first : undefined
}

/**
 * Knows which file PHP runs in place of a Livewire component's own.
 *
 * Why it exists: Livewire 4 cuts the class out of a component's file and runs a copy of it below the compiled views, so a breakpoint on the line somebody reads would never pause, and a pause would show a file nobody wrote. The copy holds the class as it stands in the component, so each line has one on the other side; a copy that holds other code is left as what it is.
 * Made for each run of PHP; {@link PhpBreakpoints} sets breakpoints in the copies too, and {@link PhpSessionServer} shows their frames. Volt runs a component's own file, which needs none of this.
 *
 * @example
 * const copies = new LivewireClassCopies('/shop')
 * copies.copiesOf('/shop/resources/views/components/⚡cart.blade.php', 12) // => [{ path: '/shop/storage/framework/views/livewire/classes/1f3870be.php', line: 12 }]
 * copies.sourceOf({ path: '/shop/storage/framework/views/livewire/classes/1f3870be.php', line: 12 }) // => { path: '/shop/resources/views/components/⚡cart.blade.php', line: 12 }
 */
export class LivewireClassCopies implements PhpRunningCopies {
  /** The component each copy belongs to that somebody asked for, by the copy's name. PHP can tell its folder by another spelling. */
  private readonly sourceOfName = new Map<string, string>()
  /** The folders Laravel can write its compiled views to. */
  private readonly compiledViews: ReadonlySet<string>

  /**
   * @param applicationRoot - The application's real folder, the one with `artisan`.
   * @param others - Folders that the application's settings name for compiled views ({@link compiledViewFolders}).
   */
  constructor(
    private readonly applicationRoot: string,
    others: readonly string[] = [],
  ) {
    this.compiledViews = new Set([
      join(applicationRoot, COMPILED_VIEWS),
      ...others,
    ])
  }

  /**
   * Finds where Livewire 4 would run a line of a component. The copy need not exist: Livewire can write it in the very request that runs it.
   * @returns One place for each folder of compiled views; none for a file that is no component, and for a line above its class.
   */
  copiesOf(path: string, line: OneBasedLine): PlaceInFile[] {
    const named = this.namedByLivewire(path)
    const block =
      named === undefined
        ? undefined
        : phpBlockOfTemplate(readIfThere(path) ?? '')
    if (named === undefined || !block || line < block.first) return []
    const hash = createHash('md5').update(named).digest('hex')
    const name = `${hash.slice(0, COPY_NAME_LENGTH)}.php`
    this.sourceOfName.set(name, path)
    return [...this.compiledViews].map((folder) => ({
      path: join(folder, CLASSES_FOLDER, name),
      line: line - block.first + 1,
    }))
  }

  /** Gives the place in the component for one in its copy, and every other place as it is. */
  sourceOf(place: PlaceInFile): PlaceInFile {
    const source = this.sourceOfName.get(basename(place.path))
    if (source === undefined) return place
    const first = classLineBehind(source, place)
    return first === undefined
      ? place
      : { path: source, line: place.line + first - 1 }
  }

  /** What Livewire makes the name of the copy from: the component's file, or its folder, from the application's folder on. */
  private namedByLivewire(path: string): string | undefined {
    if (!isInsideFolder(this.applicationRoot, path)) return undefined
    const component = isBladeTemplate(path)
      ? path
      : isClassOfFolderComponent(path) && dirname(path)
    return component
      ? `/${relative(this.applicationRoot, component).split(sep).join('/')}`
      : undefined
  }
}
