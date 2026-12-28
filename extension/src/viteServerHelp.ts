import {
  VITE_REQUEST_STAMP_HEADER,
  VITE_SERVER_STOP_MINIMUM_API,
  VITE_SERVER_STOP_MINIMUM_MAJOR,
  VITE_SERVER_STUDY_VERSION,
} from './constants'
import { packageRootAnchor } from './nextHelp'
import { VITE_SERVER_NOT_REACHED_POSSIBILITIES } from './utils/routeHandlerWording'

/**
 * A complete version 3 `vite-dev` configuration with one stop in the page and one in the server code of the same click, generic on purpose: every identity, hash, line and selector is a placeholder.
 * The help serves it as `viteServerStops.configuration`, and a test parses it with the public schema so it cannot drift from the schema.
 */
export const VITE_SERVER_STOP_CONFIGURATION = {
  version: 3,
  adapter: 'vite-dev',
  book: {
    bookId: 'my-article',
    revision: 1,
    nodeId: 'my-node',
    anchorIndex: 0,
  },
  participant: 'browser',
  afterOperation: 2,
  source: {
    path: 'src/routes/items/+page.svelte',
    hash: '0000000000000000000000000000000000000000000000000000000000000000',
    line: 12,
    column: 5,
  },
  inspections: [{ mode: 'value', path: 'name', required: true }],
  additionalStops: [
    {
      participant: 'server',
      afterOperation: 2,
      anchorIndex: 1,
      source: {
        path: 'src/routes/items/+page.server.ts',
        hash: '0000000000000000000000000000000000000000000000000000000000000000',
        line: 20,
        column: 5,
      },
      inspections: [{ mode: 'value', path: 'name', required: true }],
    },
  ],
  before: [{ kind: 'visible', selector: '#item-name' }],
  operations: [
    {
      kind: 'text',
      title: 'Type the name',
      selector: '#item-name',
      text: 'Example',
    },
    { kind: 'click', title: 'Save the item', selector: '#save-item' },
  ],
  after: [{ kind: 'visible', selector: '#saved' }],
} as const

/**
 * Builds the `viteServerStops` section of `codebook://help/repository-browser`: when a `vite-dev` run can pause server code, how to declare the stop, what the pause says and what is refused.
 *
 * Why it exists: in SvelteKit, SolidStart, TanStack Start and other frameworks on Vite half of a click runs inside the dev server, and a chat must know that it can stop there, which code it cannot reach, and what to say about the request. Called by {@link viteHelp}; the Vite quick start names it in one line.
 * @returns The JSON-serializable section.
 * @example viteServerStopsHelp().minimumApi // => '1.67'
 */
export function viteServerStopsHelp() {
  return {
    anchor: packageRootAnchor('vite-server-stops'),
    minimumApi: VITE_SERVER_STOP_MINIMUM_API,
    whenToDeclare: `A question about a click, a submitted form or a link that reaches the server ("what happens from my click to the saved note?") takes one run with stops on both sides. Declare participant "server" on a line the Vite dev server runs in its own process: a server function ("use server"), a form action, a load or query function on the server, an API route, or a module they call. It needs no other declaration, configuration version 3 and API ${VITE_SERVER_STOP_MINIMUM_API}; an older Codebook refuses it. For an API that runs as its own Node process beside Vite, read viteApiServer instead.`,
    configuration: VITE_SERVER_STOP_CONFIGURATION,
    declare: [
      'afterOperation is the operation whose request runs the line, 1 or more. The server render of the entry page is not paused: to observe a load function, start on another page and declare a click on the link that leads to it.',
      'Declare any link or form. One that loads a new document (a form without JavaScript, for example) has to be the last operation: its server stops pause, and so do its page stops in the document it opens.',
      'Put the stop inside the function that serves the request, never on a top-level line: those run once, when the module loads.',
      'A JavaScript or TypeScript file anywhere in the repository, never in node_modules. A file with a server function may hold a page stop and a server stop; each pauses on its own side.',
      'Order the stops as they run: the page code that sends the request, the server code, then the page code that takes the answer.',
      'A component that only the server renders (a root document, a layout without page code) is no page stop: the page never loads its file. Stop in a function it calls, with participant "server".',
      'Several server stops may follow one operation: the function, then the store it calls.',
      'Not together with library or apiServer in one run.',
    ],
    request: `Every such pause carries apiRequest, which says which request of the page it belongs to. State attributed (basis server-request): the code ran for this request of the page, sent after the operation and not answered yet; code that works for several requests at once (a batch, a data loader) names the one that started it, so do not say that it served no other. State unattributed (basis timing): the pause only came after the operation in time, because nothing ties the code to one request of the page (a timer, a worker, another tab, the server's own call, or an answer that is already under way, such as an open event stream): explain its values, and never say that the click caused it. A request the page sent before the operation is resumed and not shown. To know a request on both sides, the run's browser adds a one-time header (${VITE_REQUEST_STAMP_HEADER}) to the page's document, fetch and event-stream requests to its own server, and the server's launcher takes it off before any code of the app runs.`,
    whileItPauses:
      'The Vite dev server answers nothing while its code is paused, so the page waits: explain, then continue.',
    proof:
      'The stop is shown only when the script the server ran carries an inline source map whose text is the cited file, shifted by exactly the lines Vite put before the module, and the line that ran holds the words of the line shown. Otherwise the run ends with VITE_SEAL_FAILED (details.participant viteServer): source-drift when the server ran another version of the file, source-unverifiable when nothing proves which line ran, as on a line of markup (JSX), which becomes other code: stop in the function around it.',
    refused: [
      'VITE_UNSUPPORTED with details.reason server-code-outside-vite: the app runs its server code outside the Vite process, named in details.runtimes: Nitro (SolidStart 2 and TanStack Start with nitro/vite) in a worker thread, the Cloudflare plugin in workerd. Nothing listened. Explain that code from its source, say it was not observed, and pause the page side of the click.',
      `VITE_UNSUPPORTED with details.reason server-stop-vite-version: the app's Vite is older than ${VITE_SERVER_STOP_MINIMUM_MAJOR}, and Codebook cannot prove which line of its server code ran. Nothing listened. Pause the page side of the click, and explain the server code from its source as not observed.`,
      'VITE_UNSUPPORTED with details.reason server-stop-path-with-space: the path of details.file has a space in it (often in the name of the folder that holds the repository), and the debugger cannot place a stop in server code from such a path. Nothing was started. Page stops work there: pause the page side of the click, or let the learner open a copy of the repository in a folder without a space.',
      'afterOperation 0 on a server stop, a server stop in a file that is no JavaScript or TypeScript (a .svelte or .vue file too), and one beside library (INVALID_CONFIGURATION names the field).',
    ],
    notReached: `The run goes on without the stop, and stopsNotReached names it with serverRender.viteServer (goesOnWithout). ${VITE_SERVER_NOT_REACHED_POSSIBILITIES}`,
    studies: `A run with such a stop is saved as study format ${VITE_SERVER_STUDY_VERSION} (.study.v${VITE_SERVER_STUDY_VERSION}.json), whatever else it declares, with every field and rule of the format it would otherwise take. A Codebook older than API ${VITE_SERVER_STOP_MINIMUM_API} lists it as saved by a newer Codebook and does not open it. A run of page stops only keeps the format it takes today.`,
  }
}
