import {
  CHROME_EXTENSION_HISTORY_HEADER_FORMATS,
  VIEWPORT_API,
  VIEWPORT_STUDY_VERSION,
} from './constants'
import { packageRootAnchor } from './nextHelp'
import {
  DEFAULT_PAGE_SIZE,
  PAGE_HEIGHT_LIMITS_PX,
  PAGE_WIDTH_LIMITS_PX,
} from './runtimeSupport/constants'

/** The ordinary size of a run's page, as every text for the chat names it. */
const ORDINARY_SIZE = `${DEFAULT_PAGE_SIZE.width} × ${DEFAULT_PAGE_SIZE.height}`
/** The limits of a declared size. */
const SIZE_LIMITS = `whole numbers, width ${PAGE_WIDTH_LIMITS_PX.min} to ${PAGE_WIDTH_LIMITS_PX.max}, height ${PAGE_HEIGHT_LIMITS_PX.min} to ${PAGE_HEIGHT_LIMITS_PX.max}`

/** Tells a chat, before it writes its first selector, for which layout it writes it. Stands beside the rule on selectors on the start page of every browser adapter; those pages have little room left, so the section `pageSize` says the rest. */
export const PAGE_SIZE_RULE = `The page is ${ORDINARY_SIZE} px, or as viewport: { width, height } declares.`

/** The same for an extension run, on its start page. */
export const EXTENSION_PAGE_SIZE_RULE = `A page (not a popup) is ${ORDINARY_SIZE} px, or as viewport: { width, height } declares.`

/** The same in full, for an extension, whose popup has a size of its own. Part of the limits of `codebook://help/chrome-extension`. */
export const EXTENSION_PAGE_SIZE_HELP = `viewport: { width, height } (MCP API ${VIEWPORT_API}; ${SIZE_LIMITS}): the size of an extension page or of the page of a content script, ${ORDINARY_SIZE} without it. It sets the size alone: no touch, no device. A popup refuses it, because a popup is as large as its own content makes it. A wider page can show more, and so can the recorded pictures: they show what the page shows, a secret in plain text too. A run that declares it is saved as history format ${CHROME_EXTENSION_HISTORY_HEADER_FORMATS.declaredPageSize}, which a Codebook older than API ${VIEWPORT_API} lists as recorded by a newer one.`

/**
 * Builds the `pageSize` section of `codebook://help/repository-browser`: how large the page of a run is, when to declare another size, and what a refusal of a hidden control means for the next start.
 * Why it exists: an application lays itself out by the width it finds, so a selector from the source can name a control that this size does not show. Called by the resource reader for the repository-browser help; the Laravel help names its address.
 * @returns The key `pageSize` to spread into the help object.
 * @example pageSizeHelp().pageSize.minimumApi // => '1.85'
 */
export function pageSizeHelp() {
  return {
    pageSize: {
      anchor: packageRootAnchor('page-size'),
      minimumApi: VIEWPORT_API,
      summary: `The page of a run is ${ORDINARY_SIZE} CSS pixels, about as in an ordinary browser window, and has that size before its first script runs. viewport: { width, height } gives it another for the whole run (configuration version 3, every adapter; ${SIZE_LIMITS}).`,
      whenToDeclare:
        'When the learner asks about a phone, a tablet or a window of another size, or when what they see in their own browser stands at another place than in the run: take the size they name, or ask for the width of their window. The source tells from which width on a layout shows (a media query, a class such as md:flex, matchMedia, innerWidth). Leave it out otherwise. Tell the learner the size when you declare one.',
      example: { viewport: { width: 390, height: 844 } },
      whatItSets:
        'The size of the page and of its screen alone: no touch, no device name, a pixel ratio of 1. One size for a run; the pictures and the replay have it too.',
      hiddenControl:
        'A refusal that says "The control exists but is not visible at the run\'s page size" is about a control that stands in the page and is not drawn. It names no cause: another layout, a closed menu or the state of the app can hide it. Read the source for what shows it. A button that opens it is an operation of its own; a control that does the same at this size goes into correctedSelector. When it belongs to another layout, stop the run and start again with viewport.',
      anotherStart:
        'The same key of a start with another size is another start and is refused (IDEMPOTENCY_CONFLICT): take a new key.',
      studies: `What is saved is what was declared: a run without viewport says nothing of it and keeps its format. A run that declares it is saved as study format ${VIEWPORT_STUDY_VERSION} (.study.v${VIEWPORT_STUDY_VERSION}.json) with every field and rule of the format it would otherwise take. A Codebook older than API ${VIEWPORT_API} lists it as saved by a newer Codebook and does not open it.`,
    },
  }
}
