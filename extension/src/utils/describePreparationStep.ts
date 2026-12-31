import {
  NEXT_SETUP_STEPS,
  VITE_SETUP_STEPS,
  type NextSetupStep,
  type ViteSetupStep,
} from '../constants'

const SERVER_STARTS = 'The development server is starting.'
const SERVES_PAGE = 'Codebook is serving the page.'
const OPENS_BROWSER = 'Codebook is opening the browser.'
const FINDS_STOPS = 'Codebook is finding the stops in the compiled code.'
const READS_PROJECT = 'Codebook is checking the project.'

/** What the learner reads for each step whose sentence names no page. A record, so a new step cannot be added without its words. */
const STEP_WORDS: Record<
  Exclude<
    ViteSetupStep | NextSetupStep,
    typeof VITE_SETUP_STEPS.loadingEntryPage
  >,
  string
> = {
  [VITE_SETUP_STEPS.validatingProject]: READS_PROJECT,
  [VITE_SETUP_STEPS.resolvingConfig]:
    "Codebook is reading the project's Vite configuration.",
  [VITE_SETUP_STEPS.startingVite]: SERVER_STARTS,
  [VITE_SETUP_STEPS.startingReactScripts]: SERVER_STARTS,
  [VITE_SETUP_STEPS.startingExpo]: SERVER_STARTS,
  [VITE_SETUP_STEPS.bundlingExpo]:
    'The development server is bundling the application.',
  [VITE_SETUP_STEPS.waitingForFirstCompile]:
    'The development server is compiling the application.',
  [VITE_SETUP_STEPS.waitingForServer]: SERVER_STARTS,
  [VITE_SETUP_STEPS.sealingStops]: FINDS_STOPS,
  [VITE_SETUP_STEPS.openingBrowser]: OPENS_BROWSER,
  [VITE_SETUP_STEPS.settlingPage]:
    'Codebook is waiting until the page stops loading.',
  [VITE_SETUP_STEPS.writingInputs]: 'Codebook is setting the first stop.',
  [NEXT_SETUP_STEPS.startingNext]: SERVER_STARTS,
  [NEXT_SETUP_STEPS.provingReverseProxy]:
    'Codebook is checking the way over the declared proxy.',
  [NEXT_SETUP_STEPS.readingManifests]:
    'Codebook is reading which file of the project serves the page.',
  [NEXT_SETUP_STEPS.waitingForRouter]:
    'The page is starting its router in the browser.',
  [NEXT_SETUP_STEPS.writingInputs]:
    'Codebook is filling in the declared inputs.',
  [NEXT_SETUP_STEPS.armingFirstStop]: 'Codebook is setting the first stop.',
}

/**
 * Says in one sentence what a run that is still preparing waits for, for the Application view before the first picture and for the run resource's `message`.
 *
 * Why it exists: a start takes from seconds to minutes, and until the page stands there the learner saw nothing of it.
 * Called by {@link ConfiguredBrowserRun} for its view.
 * @param step - The setup step reached.
 * @param path - The entry page's path, masked and cut.
 * @param request - Whether the server owes the answer for that page, and whether its output says that it compiles; absent while it owes none.
 * @param isPlainPage - Whether the run opens a plain page, whose files Codebook serves itself.
 * @returns The sentence. A compile is only named as what the server's output says: Next does not print when one ends.
 * @example
 * describePreparationStep('waiting for the server to answer the entry page', '/shop', { isCompiling: true }) // => 'The development server has not answered /shop yet; its output says that it compiles.'
 */
export function describePreparationStep(
  step: ViteSetupStep | NextSetupStep,
  path: string,
  request?: { isCompiling: boolean },
  isPlainPage = false,
): string {
  if (isPlainPage && step === VITE_SETUP_STEPS.waitingForServer)
    return SERVES_PAGE
  const asksForPage =
    step === VITE_SETUP_STEPS.waitingForServer ||
    step === VITE_SETUP_STEPS.loadingEntryPage
  if (request && asksForPage)
    return request.isCompiling
      ? `The development server has not answered ${path} yet; its output says that it compiles.`
      : `The development server has not answered ${path} yet.`
  // The first compile of react-scripts belongs to its start.
  if (request?.isCompiling && step === VITE_SETUP_STEPS.startingReactScripts)
    return STEP_WORDS[VITE_SETUP_STEPS.waitingForFirstCompile]
  return step === VITE_SETUP_STEPS.loadingEntryPage
    ? `The browser is loading ${path}.`
    : STEP_WORDS[step]
}
