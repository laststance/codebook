import type * as vscode from 'vscode'

import {
  CAPTURE_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
  RUNNING_PAGE_CAPTURE_TIMEOUT_MS,
  V8_BASELINE_TIER_OFF_FLAG,
} from './runtimeSupport/constants'

/**
 * The version of the MCP API this build serves: `codebook_status`, the connection descriptor, the server's instructions and the repository-browser help report it, and the package's build metadata records it.
 * 1.7 removed a member: `codebook_source`, and `codebook_read_resource` for a book's cited source, answer the source's lines as `numberedText` and no longer as `text` (1.6 answered both); an MCP resource read of a cited source still answers its exact text. No request states a version, so a client written for 1.6 gets the 1.7 answers.
 * 1.71 changed two answers: `codebook_playback` `open` answers once the replay is on the screen (1.69 answered at once, with `readiness: "loading"`), and `codebook://<instance>/library` lists eight recordings a page. An `open` takes the `runId` of an ended run of this window in place of its `studyId` and needs no `expectedRevision`; the ended run holds that call as `openReplayArguments`. It waits for a recording that is still being written and then for the screen; one that is not there in time has a `nextStep` and goes on by itself. A run that has not ended is refused (`BUSY`), by either name, and a load that fails is an error (`PLAYBACK_UNAVAILABLE`) where 1.69 left both to the playback resource. The library's entries hold `title`, `savedAt`, `outcome`, `recordingStatus` and `reason` in place of `study` and `recording`, `workspaceKey` is gone, and `total` and `nextUri` are new. The rest is additive: `codebook_explain` accepts `explainers` beside `learningSummary`, so the summary of a browser run is saved with figures too. A record cites a pause by its number (1 for the first one the run made). Figures without a learning summary are refused (`INVALID_REFERENCE`) and nothing is saved then; a summary without the field keeps the figures of the run's last one, and `[]` takes them away. The answer's `explainers` say what each figure shows. Both save tools draw five more kinds: `state-machine-replay`, `place-your-bets`, `scenario-switch`, `operation-state-chain` and `flow-dots`; their records carry version 2, so 1.65 to 1.69 show “this figure needs a newer Codebook” in their place. The figures of a browser study stand beside its archive as `<studyId>.explainers.v1.json`; an older Codebook shows the study without them and leaves that file behind when it removes the study.
 * 1.78 is additive: a run of the same kind follows a path over another site that leads back by itself, such as a sign-in service that knows the visitor (the next operation names its page or opens an address). A stop on the application's server can pause while the other site still stands. Nothing of that site is recorded; `withheldImages` gains `anotherSite`, and a stop's `withheldReason` can read `another-site`.
 * 1.85 is additive but for one meaning: a run with a page may declare `viewport: { width, height }`, the size of that page in CSS pixels (320 to 1920 by 480 to 1080; a configuration of version 3 and a `chrome-extension` one, except for a popup), and a page whose run declares none is 1280 × 800, where 1.83 always drew it at 720 × 640. The page has its size before its first script runs. A refusal of a control that is in the page and not visible names the page's size. A `repository-browser` run that declares it is saved as study format 36, a `chrome-extension` run as history format 8.
 * 1.83 is additive but for one meaning: a `next-dev-webpack` run starts Next with the bundler of the application's own `dev` script, Turbopack for most applications from Next 16 on, where 1.82 always took webpack. A form that Codebook follows on webpack alone keeps webpack while Next has it. `nextBundler` (`bundler`, `reason`) says which and why: in the run resource, and in `codebook_status` for the root and for each Next application below it. The adapter keeps its name, and saved studies keep their formats.
 * 1.82 is additive but for one meaning: in the stop of a test (`node-stops/<index>`, `source.line`) and of an extension (`chromeExtension.stops.captured[].line`), `line` is where the program stood, and `declaredLine` beside it is the declared one where the debugger moved the stop within its statement. Every stop of one operation of a version 3 run is watched from its input on: `observations` and `recordedStops` come in the order in which the code ran, `declaredIndex` names each, and a stop that never runs costs no other. While a run is `preparing`, `message` says what it waits for and `waitedSeconds` for how long; the wait for a development server that compiles has a limit of its own (`limits.serverAnswerTimeoutMs`), so `deadlineAt` and `preparationDeadlineAt` stand later while it works. The playback resource names a replay that waits for the learner's press (`waitsForPress`: `studyId`, `button`, `note`). `BUSY` names the run that was not released.
 * 1.81 changed one answer: `codebook_status` answers `booksListed` and `revisionsPerBook` in place of `booksPerWorkspace`, since a library holds any number of books. The rest is additive: an action of a chrome-extension run may be a right click (`contextmenu`), a drag (`drag`, `selector` and `to`) or a press of the extension's button when it has no popup (`toolbar`); `valueNotes` also says what the page did not get of one. A run in which no stop paused is saved once it performed an operation, and a step of an explanation may cite an operation. `codebook://<instance>/library` lists a recording of a newer Codebook as such. A run saves as history format 7.
 * 1.80 is additive: a chrome-extension run may start the extension's own Node server (`apiServer`) and pause in its routes (`stops[].context: "api-server"`); `servesRequest` at such a pause tells which request of the extension the server was answering, `chromeExtension.apiServer` how the server stands, and `stopsMissed` can read `server-ended`. A text or a choice that the app changes (`valueCheck` reads `failed`), or that a number field's limits do not allow, ends no run any more: `conditionNotes` of a page run and `valueNotes` of an extension run say so. `seed.secrets` names storage keys whose values the learner types in the editor. A run with a server saves as history format 6.
 * 1.79 is additive: a chrome-extension run of a popup or an extension page opens it under the debugger, from the first statement of the page and of its service worker on. `stops[].afterClick` names the operation a stop belongs to (0 is the opening), `tab` puts a page behind the popup, `stopsMissed` says why a stop was not reached, and `requests` tells what the popup or page and the service worker sent, at each stop and in each operation. Such a run saves as history format 5.
 * 1.77 is additive: an operation of a `repository-browser` run may open an address (`kind: "open"`), a server stop may stand in the project's proxy or middleware (`runsIn: "proxy"`, `execution: "proxy"`), and `operations[i].redirects` tells where the application's answers sent a visit.
 * 1.76 is additive: a `repository-browser` run follows several pages of an application (configuration version 3). An operation may declare `page` (`next-dev-webpack` and `vite-dev`), the page it acts on: Codebook waits until the browser shows that page and the operation's own control stands there, and a full page load before it is part of the path instead of the end of the run; it waits 10 seconds, and longer, up to 2 minutes, while the server has not answered the page, and `OPERATION_PAGE_NOT_SHOWN` answers when the page does not come. A stop may declare `page` (`next-dev-webpack`, `afterOperation` 1 or more), the page whose code holds it, for the page's client modules, its server render and data functions and its server actions; `NEXT_PAGE_NOT_FOUND` answers a page the application has no file for. Up to 16 operations instead of 8. `codebook_continue` with `answer: "next"` also answers `ready`, once the run waits for its next operation, instead of only at the end of its wait. In such a run `observations[].page` tells the page of each pause and how Codebook knows it (`basis`), and each operation record its `page`; the run is saved as format 34 ({@link SEVERAL_PAGES_STUDY_VERSION}). Before every press of a key or a mouse button Codebook asks once more whether the document is the one it found the control in (`OPERATION_DOCUMENT_CHANGED`).
 * 1.75 is additive: the adapter `laravel-dev` of the `repository-browser` profile (`codebook://help/laravel-dev`, a help of its own with its configuration schema; macOS and Linux) runs a page of a Laravel application in a version 3 configuration of its own: `entryPath`, `signInPaths`, `session`, `devServer` for Vite, `assets: "built"` for the scripts of the last build in place of a dev server, `phpServer.env` for PHP, operations, and up to 8 stops, of which one with `participant: "server"` lies in a `.php` file and follows an operation. The editor asks the learner once before the application starts (`laravel.state` `confirming`; `LARAVEL_NOT_CONFIRMED`), Codebook starts PHP's own web server and, where the application's pages use one, the project's Vite, and PHP pauses only for a request that the page sent after the stop's operation, named in `apiRequest`. The run resource has the block `laravel`; `codebook_status` lists `laravel-dev` in a repository that holds a Laravel application, and there `vite-dev` no longer offers that folder; its short answer holds the `notes` of a readiness too, such as that no stop in PHP can work without Xdebug. New errors: `LARAVEL_REFUSED`, `LARAVEL_NOT_CONFIRMED`, `LARAVEL_SERVER_FAILED`. The run is saved as study format 33, which 1.74 lists as saved by a newer Codebook. A snapshot of a pause in PHP serves its source as `text/x-php` and has no compiled script and no source map. `codebook_explain` takes the path of a PHP value without `value:` too.
 * 1.74 is additive. In `chrome-extension` the adapter `project-build` runs a script of the project's own package.json (`build: { folder, script?, arguments? }`), whatever its bundler, loads the folder it wrote and finds the original files through its source maps, `webpack://` names included; a stop of a built extension may stand in any source file of the repository; `wxt-build` builds every installed WXT line, and `wxtProjects[]` no longer holds `supported`. A run declares up to 8 actions and 8 stops, and an action may be `{ kind: "text", selector, text }`, `{ kind: "choose", selector, value }` or `{ kind: "press", key, selector? }`. `seed.calls` runs declared `chrome.*` calls in the extension's own page before the surface opens. A run of the new adapter, or with more than four stops, is saved in history header format 4. While a build runs the status bar names the script or the WXT version. `node-test` takes `adapter: "jest"` and `adapter: "mocha"`, which run a test on the project's own runner (`config`, `packageRoot` and `nodeOptions` for both, `project` for Jest), and `nodeOptions.flags` takes `--experimental-vm-modules`; its prerequisites list the folders of each runner found as `jest`, `mocha` and `otherRunners`, with `testRunnersNote` when folders are missing from them. Such a history has header version 8, which an older Codebook skips. In `repository-browser` and `node-script` a `library` is built and packed with pnpm, npm, Yarn or Bun, by whatever script builds it, may be reached through another package, and its build ends after 5 silent minutes or 20 in all; a study of a Yarn or Bun build does not open in an older Codebook. `supportedMajors` holds Vite 4 to 8, Expo SDK 51 to 59 and react-scripts 3 to 5 (an app on another major has the gap `react-scripts-version`, called `react-scripts-5` before); a server stop with a Vite older than 6 is refused as `server-stop-vite-version`. A `static-page` entry may hold `notChecked`, and its library may come from any known CDN (new causes `imports-by-name` and `integrity`). Every adapter reads scripts of up to 32 MiB and maps of up to 64 MiB, and a run has 300 s to get ready. While the editor window is behind another one, a page run waits for it within that time, and a Chrome extension run for a minute before it goes on without its view. `next-dev-webpack` runs Next 13.5 and later and refuses earlier ones before the start. `swift-test` takes `adapter: "swift-package"` with `packageRoot` and the name `swift test list` prints, for XCTest and Swift Testing; its new reasons are `package-root`, `test-not-found`, `xcode-needed`, `platform-unsupported` and `bundle-missing`, and such a history has header version 2, which an older Codebook skips. `php-test` takes `adapter: "pest"` for Pest 1, 2.2.1 and later, and `testName` may be a title of up to 1,000 characters. Every text file that Git tracks is citable source, up to 1 MiB in every language, except names that can hold a secret, installed packages, lockfiles and generated files; `codebook_status` therefore names no extensions, folders or sizes per language any more. Its searches for applications, pages, WXT projects and tests take every depth, nearest to the root first, and a list that was cut says why (`notes`, `wxtProjectsNote`). An explanation is complete when it is saved: `learningCoverage` is `none` or `saved`, a replay is no longer partial because a stop is not explained, and the numbers of steps and participants have no limit besides the 128 KiB of a summary. An explanation beyond the earlier limits (8 participants, 64 steps, fewer and shorter entries in a figure) is written under the same format versions, so an older Codebook calls the study, the explanation or the figure unreadable instead of newer; its files stay. The explain tools say of each text that the learner reads it in their own language. A Wiki's page data has version 4, which holds the reason and the condition of each part of a figure; pages of version 2 and 3 are read as before.
 * 1.73 is additive: the `php-test` profile (`adapter: "phpunit"`, `codebook://help/php-test`, macOS and Linux) runs one PHPUnit test of the repository once with the project's own PHPUnit and the learner's PHP and Xdebug: the learner confirms in the editor (`confirming` state; `PHP_TEST_NOT_CONFIRMED`), Codebook's own debugger (`codebook-php`) pauses it at up to 8 declared lines, and the run is saved in `php-tests.v1/` as a PHP test replay (`codebook_explain_node_history`; the `phpTest` block of the run resource). `.php` files are citable sources, up to 1,048,576 bytes. The playback resource names `waitingOpen` while an open of the chat waits for the learner's press and the replay before it still stands, and `withdrawnOpen` when the learner ended an open of the chat, by closing its notice or by choosing something newer while it waited, and the replay before it stands again. An older Codebook lists no PHP test replay and names one that is read by its address as a history of a newer Codebook.
 * 1.72 is additive, for a node-server run alone. A stop may declare `hold: "record"`: its values are recorded and the server goes on by itself, listed in `nodeServer.recordedStops` once its request is answered or over; while something else is stopped or the learner asked for a pause it stays held, and `pause.heldBecause` says why. The events are `node-server.stop-recorded` and `node-server.recorded-stop-kept`. `response.heldMs` and `requestFailure.heldMs` say how long stops held the server while that request waited, and after 3 s or more of it `response.heldNotice` (an answer of 500 or more) or the failure's `message` says so. A request of `additionalRequests` may declare `carries.values` (up to four, each `name`, `request` and `field`), whose values go where its path or its JSON body says `{{name}}`; the request the run reports has its real path and `carriedValues`, and a value that is missing or looks like a secret fails it with `REQUEST_VALUE_MISSING`, unsent. A history of a run that declares one of the two has header format 10 (11 with `signIn`), which 1.71 names as a history of a newer Codebook; any other run gets that format only when an answer of 500 or more followed 3 s or more of holding.
 * 1.70 is additive: a node-server configuration accepts `request.headers`, `env`, `additionalRequests` (up to seven, each its own `http-request`, the next one also while an earlier one is open; also beside `signIn`), `carries` on one of them (the cookies of earlier answers, with the number of a request when only its answer is waited for, or a token one of them holds), `signIn.token` for a sign-in that answers a token, and `afterRequest` on a stop; the run resource gains `nodeServer.requests` (each with the state of its attempt: `not-sent`, `prepared`, `written`, `headers`, `ended` or `broken`), `nodeServer.nextRequest` (with `waitsForRequest` while it needs an earlier answer), `nodeServer.stopsHitByOtherRequests`, `carried` on a request that took something along, `pause.requestNumber` or `pause.openRequests`, and the receipt of such a run's action `requestNumber`. A response reads `headers` (a fixed list, `SHOWN_RESPONSE_HEADERS`) and, while the server has not ended it, `stillOpen` with what has arrived: the run reads `responded` 2 s of running time after its headers, where 1.69 answered `REQUEST_TIMEOUT` after 30 s. A run with several requests of which one may change data asks the learner once, for the whole list, before the first goes out. `REQUEST_VALUE_MISSING` is a new request failure: the answer a request needs a token from holds none, so it was not sent. `citableEvents` of a history's own page name the request of each event. A history of a run with one of the new fields has header format 8 (9 with `signIn`), whose events name their request; `SERVER_HISTORY_REQUEST_NOT_SENT` is a new partial reason.
 * 1.69 is additive: a `text` operation of configuration version 3 may declare `typing: { everyMs }` (30 to 1,000), and its text is then typed key by key at that pace (key down, `keypress`, `beforeinput`, `input`, key up) instead of inserted at once: up to 40 characters and 10 s, never a secret, no line break. A pause holds the typing. At a stop of such an operation the observation holds `typedCharacters` (how many characters the page had received) and `typedSoFar` says it in words; `operations[i].typedCharacters` counts on. A field that reads something else once everything was typed reads `valueCheck` `failed` and the run goes on. Such a study is saved as study format 32.
 * 1.68 is additive: a `repository-browser` run goes on without what it declared and did not get, as long as nothing it says becomes untrue. A required value that cannot be read leaves its stop paused, with the reason in `unavailableValues`; an operation before the last whose own `after` does not hold in time is `done` with `afterNotMet`, and the run is `ready` for the next one; a stop an acknowledged operation (configuration version 3) does not reach while nothing is paused is listed in `stopsNotReached` (`declaredIndex`, `afterOperation`, `stop`, `reason`, and for a server render, route handler or API stop the facts of `serverRender`), and the run checks the operation's `after` and its result. `unmetDeclarations` holds one sentence for each, and the outcome is then at most `partial`; `terminalReference` and `save-learning-summary` are offered all the same once the result was observed. A value a proxy reports for its own property is captured and named by its index in `reportedByProxy`. A stop the debugger cannot place during an earlier pause is given up the same way, in a `repository-browser` and in a `node-test` run (`nodeTest.stopsNotReached`: `declaredIndex`, `stop`, `reason`), and the run goes on to the stop after it or to its end. A declared result that is not seen after the last operation ends the run as `completed` with `finalOutcome` `not-demonstrated`, the last picture and `afterNotMet` on that operation, instead of `failed` with `OPERATION_AFTER_NOT_MET`. The first or the last picture of the page that comes too late, and a picture the Application pane does not show in time, cost that picture alone (`captures[].error`; `terminalReference` needs the last one). An operation refused for its target before anything was sent leaves the run `ready` with `operationRefused` (`operationIndex`, `code`, `reason`, `path`, `message`, `sent`, `next`), and `codebook_action` takes `correctedSelector` for it; a run with the saved session and an ask-learner operation end as before. A control with `opacity: 0` is operated, and counts as visible, when a click at its middle meets it or its label. Such a study is saved as study format 31, such a test history with header 7. `SERVER_STOP_NOT_REACHED` stays for the entry render, a program that stood paused elsewhere and a Pages stop whose resumed hits reached the limit.
 * 1.67 is additive: a server stop (`participant: "server"`, configuration version 3, `afterOperation` 1 or more) of a `vite-dev` run without `apiServer` pauses server code the Vite dev server runs in its own process (a server function, a form action, a load function, an API route, a module they call). Its pause carries `apiRequest`: attributed with `basis: "server-request"` when the code serves a request the page sent after the operation, known by a one-time header, else unattributed with `basis: "timing"`; its study is saved as format 30. An app whose server code runs elsewhere (Nitro's worker thread, workerd) is refused with `VITE_UNSUPPORTED` and `details.reason: "server-code-outside-vite"`, a stop in a file whose path holds a space with `details.reason: "server-stop-path-with-space"`; 1.66 and older refuse every such stop.
 * 1.66 is additive: `rust-test` and `rust-bin` accept `cargoFolder` (the folder below the repository root Cargo runs in), `features`, `allFeatures` and `noDefaultFeatures`, and `rust-bin` accepts `example` in place of `bin`; a stop may stand in a package of the repository that the chosen target compiles as a path dependency or through a `[patch]` in use, whatever Cargo workspace it belongs to; while Cargo builds, the `rustTest` or `rustBin` block of the run resource holds `buildState` (`Compiling 143 of 390`), and `rustBin.targetKind` reads `example` for a run of one. `RUST_TEST_SOURCE_REFUSED` and `RUST_BIN_SOURCE_REFUSED` add the reason `cargo-folder-invalid`, and `RUST_TEST_BUILD_FAILED` and `RUST_BIN_BUILD_FAILED` add `required-features` with `details.features`, the list to declare (Cargo judges the features; a binary's `required-features` were a reason of `RUST_BIN_SOURCE_REFUSED` before); `breakpoint-unbound` names in `details.stops[].package` a package Cargo did not compile; `outside-package` and a package that was not found name `details.cargoFolder` when the code belongs to another Cargo workspace of the repository. `RUST_BIN_FAILED` adds `cargo-folder-changed`: the folder Cargo runs in or a `Cargo.toml` changed while the learner was asked. Of the declared `args` of `rust-bin` and `node-script`, only a value whose flag's name or own shape says secret still reads `[masked]`; every other one now reads plainly in values, output and replays. It also changes a time limit: a Cargo build may take 20 minutes in all and is ended after 5 minutes in which Cargo wrote nothing (before: 180 s for a test, 300 s for a binary), `timeout` names which in `details.limit` with `details.buildState`, and a Rust run may take 30 minutes in all (before: 10).
 * 1.65 is additive: `codebook_explain_node_history` accepts `explainers`, the figures of the saved explanation: a list of records of the kinds `trace-table` and `carry`, whose formats stand in the bundled skill's `references/explainer-recorded.md`. A record names stops and facts and never a value; one refusal (`INVALID_REFERENCE`) names every place to correct and what the stop holds, and nothing is saved then. A save without the field keeps the figures the replay has, and `[]` takes them away. The answer's `explainers` say what each figure shows, and the `learning-material` resource gives the saved records. An older Codebook refuses the field, shows a replay that has figures without them and keeps its file `explainers.r<revision>.json`. A history's own page (`codebook://node-history/<studyId>`) gives in `figureDraft` a `trace-table` record of the inspected values that changed from stop to stop, without its words, and in `figureNote` what to do with it; both are left out when no inspected value changed.
 * 1.64 is additive: the `bash-script` profile (`adapter: "bash"`, `codebook://help/bash-script`, macOS and Linux) runs one Bash script of the repository once with the Bash its first line names (3.2 or later): the learner confirms in the editor (`confirming` state; `BASH_SCRIPT_NOT_CONFIRMED`), Codebook's own debugger (`codebook-bash`) pauses it at up to 8 declared lines, and the run is saved in `bash-scripts.v1/` as a Bash script replay (`codebook_explain_node_history`; `BASH_SCRIPT_SOURCE_REFUSED`, `BASH_SCRIPT_FAILED`; the `bashScript` block of the run resource). Bash files are citable sources, by the extension `.sh` or `.bash` or by their first line, up to 1,048,576 bytes; `codebook_source` answers one above 262,144 bytes only with `startLine` and `endLine`, and `codebook_read_resource` refuses one that an article cites. A history's own page (`codebook://node-history/<studyId>`, every profile) lists what a saved step cites besides output: `citableEvents` (each stop hit, the end or result, a server's request and response: `sequence`, `type`, `elapsedMs`, and for a stop `declaredStopIndex`, `hit`, `path`, `line`, `sourceHash`, for a Chrome extension's stop also `context`), `outputEvents` (`count`, `firstSequence`, `lastSequence`), and `citableEventsNote` when stops past the first 64 are left out. A run whose sealed history holds a stop says in `beforeAnswering` (run resource and the answer of `codebook_stop`, every kind that is saved from a history) that its explanation is saved before the answer, with `explainArguments` (`studyId`, `expectedRevision`, `content.steps[].reference` of the events without a step), until every event is explained. While a dialog or an input box of the editor waits for the learner, the run resource says in `whileAsking` that the chat waits with the next read, and a read with `waitSeconds` after one that showed it answers only once they decided. A stop of a `node-test` run (run resource, `node-stops/<index>`, saved history) says in `timeoutNote` what became of the test's own timeout, and one that counts only because it ran while the test ran has `attribution: "timing"` and `attributionNote`; a history with either is saved with header version 6. The answer of `codebook_explain_node_history` names in `openReplay` how the learner opens the replay ({@link OPEN_SAVED_REPLAY_HELP}).
 * 1.63 moved a member: the first answer of a recorded stop (`node-stops/<index>` of a node-test run, and `events/<sequence>` of a stop or an extension capture in a saved history) holds its facts, `frames`, `locals` and `limitations` by name, for a test also the declared inspections without a fact with their reasons (`unavailable`) and, when no test owns the pause, why (`unattributed`), and `debuggerSnapshotUri`, always in one page: a fact too long for it is named in `factsLeftOut`; it no longer holds `debuggerSnapshot` (nor, in `node-stops/<index>`, `variables`). `debuggerSnapshotUri` answers the whole earlier entry with its values first. A page of any resource holds as much content as keeps the answer under the editors' limits ({@link RESOURCE_JSON_PAGE_BYTES}); a page address an older build returned stays valid while the content is the same. `codebook_status` answers in short: per profile its readiness, what is missing and its `helpUri`; the whole status and each part of it stand at `codebook://<instance>/status` and below. `codebook://help/<profile>` answers a start page (one complete configuration, the rules that refuse most often, what the learner hears before the start, the calls to the first stop, the sections), `codebook://help/<profile>/<section>` one section, `codebook://help/errors/<code>` one error's recovery, an address with an `#anchor` the entry it names (one per browser adapter where their recoveries differ), and `codebook://help/<profile>/all` the whole help that the plain address answered before; each of these answers but the last takes at most {@link CHAT_ANSWER_LIMIT_BYTES} and names in `more` what it left out; a single text of the status that is longer stands in pages. An error's `docs` is the address of its own recovery. `codebook_source` takes `startLine` and `endLine`: it answers those lines with their own numbers, and the hash and line count of the whole file. It also says how a project starts where its own command says it: a Vitest `project` may hold parentheses and other punctuation (`unit (1/4)`), and a test file of several projects is refused with their names; a `dev` or `start` script of `vite-dev` and `react-scripts-dev` that joins statements with `&&` starts from its last one (`devScript.skippedStatements`, `startScript.skippedStatements` and `notes` in the readiness, `startNotes` in the run resource), and a version 3 configuration may declare `devServer: { command?, env? }` (`start-command-not-needed`; saved as study format 29); `node-server`, `node-script` (without `library`) and `node-test` with `adapter: "node-native"` accept `nodeOptions: { imports?, conditions?, flags? }` (`NODE_SCRIPT_SOURCE_REFUSED` reason `node-options`, `nodeOptions` in the start event and the test run's manifest; saved as node-script header format 5, node-server formats 6 and 7, node-test header version 5), and `node-server` accepts `loader: "node"` for a TypeScript entry. A condition whose selector compares `[value="…"]`, `[checked]` or `[selected]` of a form field is judged by what the field holds now, and the run resource's `conditionNotes` names it. No request states a version, so a client written for an older API gets the 1.63 answers and follows the addresses in them.
 * 1.62 is additive: `codebook_read_resource` takes `waitSeconds` (1 to 45), with which the read of a run answers once the run pauses, ends, is ready or asks the learner something, at the latest after that time; and the `swift-test` profile (`adapter: "swiftc-command"`, `codebook://help/swift-test`, macOS only) runs one Swift test of a program that holds its own tests, built by a command of the project that calls bare `swiftc`: the learner confirms in the editor (`confirming` state; `SWIFT_TEST_NOT_CONFIRMED`), the command is read with a recorder in place of `swiftc`, the program is compiled once with `-g -Onone` outside the repository and runs under `codebook-lldb` with its stops kept to the declared test (`swiftTest.testFunction`), and the run is saved in `swift-tests.v1/` as a Swift test replay (`codebook_explain_node_history`; `SWIFT_TEST_SOURCE_REFUSED`, `SWIFT_TEST_BUILD_FAILED`, `SWIFT_TEST_FAILED`; the `swiftTest` block of the run resource).
 * 1.61 is additive: `expo-web-dev` widens supported Expo SDK majors to 57 and 58 (`supportedMajors: [57, 58]` on `expo-web-dev` readiness in `codebook_status`, and `supportedMajors: [57, 58]` beside legacy `supportedMajor: 57` on `EXPO_WEB_UNSUPPORTED` / `expo-version` refusals) by flattening Metro's ECMA-426 Section 5 indexed source maps (`{ version: 3, sections: [...] }`) under the Expo limits profile (enforcing aggregate input and flattened output bounds, unmapped section-boundary guards, and exact generated-line verification in `createBundleVerifier`); `node-test` (`adapter: "vitest-node"`) lowers its minimum Vitest major from 4 to 3 (supporting Vitest 3.0+, discovering `vitest.workspace.*` and `vitest.projects.*` files for workspace roots and config-identity drift checks, refusing numeric or quote-wrapped explicit `--project` names on Vitest `< 3.0.8` before `removeQuotes()`, and verifying live Vitest pause identity via `__vitest_worker__.current` so hook pauses are skipped and colliding-title or unconfirmed pauses are never attributed, keeping Vitest history header version 2 and all saved study/history formats unchanged).
 * 1.60 is additive: `vite-dev` seals browser stops in inline `.svelte` and `.vue` single-file components (app source and unpacked workspace libraries, keeping the maximum study format unchanged at 28), accepts `@sveltejs/vite-plugin-svelte`'s dev-mode `' *{}'` insertion only at a confirmed top-level `<style>...</style>` closing tag when it does not shift executable columns in the stop's citation range, scopes declaration analysis, breakpoint placement, break-location fallback, and pause verification strictly to each stop's SFC block (refusing stops inside `<style>`, external `<script src>`, or unsupported split sub-modules such as `?vue&type=script&lang.tsx`), and skips virtual SFC CSS sub-modules (`?svelte&type=style` / `?vue&type=style`) during workspace-library module walks.
 * 1.59 is additive: `vite-dev` accepts standalone `appType: "custom"` servers (`server.middlewareMode: false`, browser stops only unless `apiServer` is declared, verifying HTTP 200 non-empty `text/html` without redirects at `entryPath`, refusing non-HTML or redirected responses with `VITE_UNSUPPORTED` carrying `details.reason: "custom-app-not-html"`, `details.entryPath`, `details.status`, and `details.sideEffects: "unknown"`, and refusing unknown `appType` values) and seals unmodified direct plain-JS modules (`.js`, `.mjs`, `.cjs` in both app source and unpacked workspace libraries where the served real file equals the stop file) whose Vite synthetic identity source map differs from disk exclusively in single-line ESM module specifier rewrites verified by the owned Vite launcher's pre-`vite:import-analysis` AST observer (`transform: { order: 'post' }` with a plain-`RegExp` `transform.filter.id` on Vite `>= 6.3.0`, legacy hook order on Vite `< 6.3.0`) and complete identity `mappings` check (refusing changed specifiers from the stop line through the end of its citation, keeping packed libraries and built modules strict exact-match, adding `details.cause: "unverified-transform"` for unverified direct raw-JS library transforms, aligning `?import` cache-busting query policy, and filtering comment-interior boundary mappings).
 * 1.58 is additive: `vite-dev` widens supported Vite majors from 8 only to 6, 7, and 8 (`supportedMajors: [6, 7, 8]` beside `supportedMajor: 8` on readiness) and supports `vite-plus` (`vp dev` scripts, `@voidzero-dev/vite-plus-core` using validated `bundledVersions.vite` for effective Vite major/version, and repository-contained `vite-plus` Vite resolution with command-aware precedence); `node-test` (`vitest-node`) resolves repository-owned Vitest (`>= 4`) bundled through `node_modules/vite-plus` (`vp test`) and recognizes `vite-plus/test` as a Vitest test-runner module alongside `vitest` (while keeping `node-native` refusals and `static-page` non-exclusion for tooling-only `vite-plus` packages).
 * 1.57 is additive: `chrome-extension` supports Chrome MV3 `content_scripts` for both `chrome-mv3-unpacked` and `wxt-build` (`surface: { kind: "content-script", pagePath? }` served on an ephemeral loopback host page, `context: "content-script"` stops with top-frame isolated-world attribution and WXT source maps, `{ kind: "reload" }` actions, open Shadow DOM piercing for clicks/inputs/text observation, conditional dual-attach extension-origin `manifest.json` helper for cross-origin `service-worker` stops, TZ2 storage observation through a shared helper lease, `content_scripts[].matches` included in `acknowledgedPermissions`, explicit refusal of `world: "MAIN"` and `all_frames: true`, and Extension history header format 3 with `documentGeneration` tracking across reloads).
 * 1.56 is additive: `node-script` accepts explicit `loader: "bun"` (requiring Bun 1.5.0+, using a temporary CDP `0:0` entry gate with an isolated ESM preload `bunScriptBootstrap.mjs`, `on Bun` confirmation dialog, optional bounded CLI `args`, explicit refusal of combining `library` with `loader: "bun"`, and history header format 4 while keeping legacy formats 1–3 strictly `tsx`/`node`); `node-server.started` exposes `scriptArgCount` when non-empty.
 * 1.55 is additive: `node-test` adds `adapter: "node-native"` for Node's built-in test runner (`node --test` on Node 24+, using synchronous `AsyncLocalStorage` + `registerHooks` ESM/CJS preload stop attribution, private `0700` `O_NOFOLLOW` NDJSON report verification, space-joined anchored `^…$` title matching, `Waiting for the debugger to disconnect` auto-detach, and history header version 4 with `unattributedStops` parity) and adds explicit Vitest `config`, `project`, and `packageRoot` (bypassing `claimFromRoot` with per-invocation config identity checks, strict literal `project` grammar, and exact single-entry match) plus Vitest-only `test.ts`/`test-ssr.ts` filename relaxation; `node-script` adds explicit Node 24 native TypeScript (`loader: "node"` on `.ts`/`.mts`/`.cts`, including with `library` hooks, without requiring `tsx`) and optional bounded CLI `args` (up to 32 strings, 1,024 chars each, 8,192 UTF-8 bytes total, no NUL/ASCII control chars) passed verbatim after `<entry>` with `shell: false`, shown redacted in the Run once? dialog (Cancel/timeout creates zero `node-scripts.v1/` folder), masked before spawn across output/locals/errors/events, omitted from manifests and replay headers (history format 3 storing `argCount >= 1` only; plain no-args runs keep format 1/2), and excluded from raw `configurationHash`.
 * 1.54 is additive: the `rust-bin` profile (`adapter: "cargo-bin"`, `codebook://help/rust-bin`) compiles one Cargo workspace binary (`cargo build --package <pkg> --bin <name> --message-format=json`, 300 s build budget, full unstripped debug information for stop packages), asks the learner for explicit editor confirmation naming package, binary, working directory and redacted arguments before compiling or launching (`confirming` state; `RUST_BIN_NOT_CONFIRMED` with `sideEffects: "none"` on cancel/timeout), checks Cargo config hierarchy for unsupported workspace runners and non-host `build.target`, re-verifies working directory and binary filesystem identities, and runs the binary with bounded `args` and inside-workspace `cwd` under Codebook's built-in `codebook-lldb` debugger beside a left-column **Codebook · Binary output** terminal (bottom panel closed). After learner confirmation, Codebook records the run in `rust-bins.v1/` (omitting raw positional arguments from disk while keeping `argCount` and one-way `configurationHash`), seals it on binary exit (0 or non-zero exit code as an observed end), stop, failure or run deadline, saves explanations through `codebook_explain_node_history`, offers **Save learning replay** (2A) and Learning Library listing, and opens offline synchronized Rust binary replays in `codebook-replay`. Refusals add `RUST_BIN_SOURCE_REFUSED`, `RUST_BIN_NOT_CONFIRMED`, `RUST_BIN_BUILD_FAILED`, and `RUST_BIN_FAILED`.
 * 1.53 is additive: a `rust-test` run is saved as a Rust test replay. Codebook records its history in `rust-tests.v1/` (what Cargo resolved and built, the test's output lines, each stop's executed source, its stack and the stopped function's values as the debugger listed them, and libtest's verdict or how the run ended), seals it when the test exits, the run fails or is stopped, or the whole-run deadline passes (then `failed` with `run-deadline`, whatever arrives later), and lists it in the Learning Library. `codebook_explain_node_history` accepts a Rust test history's material (steps citing a stop with its `sourceHash`, an output with its `channel`, or the end); the run resource's `rustTest` block gains `history`, `historyUri`, `historyIssue` and, once sealed, `learningCoverage`, `learningMissing`, `captureMissing` and `materialRevision`; `nextActions` offers `save-node-learning`; `codebook://node-history/<id>` serves the history; and `codebook://help/rust-test` has a `save` section. A step of a script or Rust test explanation that cites an entry kind such a history does not hold (a node-test `result`) is refused with `INVALID_REFERENCE` instead of `RUNTIME_FAILED`. It also changes these `rust-test` answers: a test target that sets `harness = false` in its package's `Cargo.toml` is refused with `RUST_TEST_SOURCE_REFUSED` and `details.reason` `harness-false` before anything of it is built or run (1.52 built it, ran its `main` once to list its tests and answered `RUST_TEST_NOT_FOUND`), and a `Cargo.toml` that cannot be read, is larger than 1 MiB or does not parse is refused the same way with `manifest-unreadable`; a stop whose variables the debugger does not list within 20 s is published with its values unavailable and `rustTest.pause.unavailableReason` (1.52 failed the run with `RUST_TEST_FAILED` and `pause-failed`), while a stack the debugger does not give within 20 s still fails it that way; `RUST_TEST_BUILD_FAILED` with `environment-capture-failed` names `details.step` `recorder-compile` when Codebook's environment recorder did not compile and `private-folder` when its folder in Cargo's target directory could not be created; and `RUST_TEST_FAILED` with `binary-changed` also comes when the test binary changed while Codebook hashed it, or after the debugger started and before the test was let start.
 * 1.52 is additive: the `rust-test` profile (`adapter: "cargo-test"`, `codebook://help/rust-test`) runs one declared Rust crate test (`cargo test --no-run --message-format=json`, exact `--list --format terse` check, and Codebook's built-in owner-gated `codebook-lldb` adapter wrapping `lldb-dap` with `rustc` sysroot pretty-printers when present). Stops pause natively in Run and Debug with left-column `Codebook · Test output` beside the `.rs` source on the right (bottom panel closed), inspect declared local/argument paths with redaction, disarm reached stops before continuing so macro expansions do not double-stop, and report coherent `libtest` verdicts (`passed`, `failed`, `ignored`, `unverified`). `rust-test` is live-only in API 1.52 (durable `rust-tests.v1/` replay saving follows in Part 2 of Cycle 0176). Refusals add `RUST_TEST_SOURCE_REFUSED`, `RUST_TEST_BUILD_FAILED`, `RUST_TEST_NOT_FOUND`, and `RUST_TEST_FAILED`.
 * 1.51 is additive: a learner secret typed later in a run, or in another run of the same window, no longer breaks later checkpoints of the run when it collides with an earlier saved explanation, cited fact, learning summary or failed-image reason (Cycle 0172, Issue #432). A study that holds a redacted citation (`{ inspectionIndex, redacted: true }`), an indexed observation key (`inspection:<index>`), a redacted `type:` fact, a withheld HTTP method (`[masked]`), a hash-withheld capture (`hashRedacted: true`) or a redacted terminal reference (`captureHashRedacted: true`) is saved as format 28 ({@link REDACTED_CITATION_STUDY_VERSION}), which Codebook older than API 1.51 lists as saved by a newer Codebook; `codebook_explain` also accepts `inspection:<index>` references and hash-free terminal references (`captureHashRedacted: true`).
 * 1.50 is additive: a server stop of a browser run with operations (`repository-browser`, configuration version 3) whose page had drawn nothing of the requested page when its image timed out (the server paused after the page's document committed and before the browser drew anything of it, for example after it sent the headers or the head, so the browser made no frame; Cycle 0170, Task 11) has its image `absent` with {@link SERVER_STOP_PAGE_NOT_DRAWN_TEXT}, owes no image and leaves the run's outcome as its other evidence decides, instead of `failed` and partial; its observation carries `pageDrawn: false`, and a study that holds one is saved as format 27 ({@link PAGE_NOT_DRAWN_STUDY_VERSION}), which a Codebook older than API 1.50 lists as saved by a newer Codebook. A server stop image that times out on a page that had drawn, or whose paint entries could not be read in an isolated world of the main frame's document when the server paused (in the entry load, the document the entry's own navigation named, also when the browser reported its commit only after the pause; a stop before the requested page's document committed, or a document committed since), stays `failed` and the run partial, as before.
 * 1.49 is additive: a study saved from a browser run with operations (`repository-browser`, configuration version 3) keeps each pause's `pageRequests` on its observation, key for key, as study format 26 ({@link PAGE_REQUESTS_STUDY_VERSION}), and its replay shows the fact's sentence with the selected Observed moment; in a format 26 study a moment whose pause carried no fact reads "Page requests were not recorded at this moment.", and a study saved by an older Codebook holds none and shows no such line. A study none of whose observations holds the fact keeps its earlier format, and a Codebook older than API 1.49 lists a format 26 study as saved by a newer Codebook. The live fact's own minimum stays {@link PAGE_REQUESTS_MINIMUM_API}. From 1.49 both request facts, `pageRequests.requests[].path` and `apiRequest.path`, keep a path only exactly as the page sent it in plain characters and read `/[masked]` otherwise, never a path in part, by the rule of the repository-browser help's `pageRequests` section; `apiRequest` reads the request's URL with its fragment, so a learner secret that runs on into the fragment is found.
 * 1.48 is additive: each pause of a browser run with operations (`repository-browser`, configuration version 3) carries `pageRequests`, a live fact of the requests Codebook observed the page send to the application since the last operation's input (since the entry load was requested, before the first operation): `{ available, sinceOperation, requests[], omitted, settled, basis, sentence }`, where a request is `{ method, path, type, sentAfterMs, state, status?, answeredBy? }` with no query, header or body (`answeredBy` is present only when the browser's cache or a service worker gave the answer), and `sentence` is the wording the chat relays as it is. It lists the window's first eight requests sent at or before the pause's own time, and says that none was observed, never that none was sent; `available: false` means Codebook could not observe the page's requests in that editor. The fact is in the run resource's `observations[]`, the inspection resource and the snapshot resource; API 1.48 does not save it with the study, so a replay of a study it saved does not show it. `codebook://help/repository-browser` documents it as `pageRequests`.
 * 1.47 is additive: a `node-test` configuration accepts `adapter: "bun-test"`, which runs the cited test with Bun's test runner (`bun test`, on the Bun a `loader: "bun"` server run finds, 1.4.4 or later): Codebook preloads a test bootstrap that opens Bun's `node:inspector` endpoint and holds the test until its stops are armed, reads the test's result from Bun's JUnit report, and saves the Test replay with history header version 3, which an older Codebook skips and keeps on disk. A run whose stops Codebook cannot attribute to the cited test (its report cannot confirm that exactly the cited test ran, or the run withdrew the attribution at a pause) seals its history partial with its stops attributed to no test: the seal holds `unattributedStops { reason }`, `nodeTest.captureMissing` lists `{ kind: "stop-attribution", reason }`, the learning asks no step for those stops, and `codebook_explain_node_history` refuses a step that cites one with `INVALID_REFERENCE`. `codebook://help/node-test` documents the adapter, its working folder, its refusals and its limits.
 * 1.46 is additive: a `node-server` configuration accepts `loader: "bun"`, which runs the entry on the Bun runtime (Bun 1.4.4 or later, the first `bun` on the PATH or `~/.bun/bin/bun`): Codebook preloads a bootstrap that opens Bun's `node:inspector` endpoint, attaches the native JavaScript debugger with the package root mapped for Bun's source maps, and arms the stops once the declared port listens, before any request. A missing or older Bun is refused with `NODE_SERVER_SOURCE_REFUSED` before anything is launched, and `codebook://help/node-server` documents the loader, its prerequisite and the module-scope limit (a stop in code that runs only while a module loads is not reached on Bun).
 * 1.45 is additive: a browser stop of a `next-dev-webpack` run (configuration version 3) may declare `afterOperation: 0`, a line of the app's own client code that runs while the entry page loads. Codebook arms it before the first navigation, accepts the pause with no input sent and labels it `attribution: "entry-load"`; a server stop of the entry load is declared before its browser stops, and a pause in the server's copy of a client component that holds such a stop is resumed (`breakpoint.server-copy-resumed`) and never recorded. A stop the page never reaches fails the run 20 s after the page finished loading with an uncoded sentence that names the declared browser stop (never `SERVER_STOP_NOT_REACHED`); other adapters still refuse `afterOperation: 0` on a browser stop. A run that declares such a stop is saved as format 25 ({@link ENTRY_BROWSER_STUDY_VERSION}), whatever else it declares, and a Codebook older than API 1.45 lists it as saved by a newer Codebook.
 * 1.44 is additive: the `SERVER_STOP_NOT_REACHED` error of an API stop (a `participant: "server"` stop of a run that declares `apiServer`) gains `details.apiProcess`, what the run measured of the API process when the not-reached deadline ran out: `{ state: "paused" | "not-paused" | "unknown", at?: { path, line } }`. `paused` means js-debug returned a stack frame for the API thread (`at` is that frame's repository-relative path and one-based line, present only when it maps to a repository file); `not-paused` means js-debug answered that the thread is not paused, so the API process was running, not paused at any breakpoint (a request that reached the API may be waiting inside the app, or no request reached the line); `unknown` means nothing was read within {@link API_PROCESS_PROBE_MS} (a failure to read is never `not-paused`). The failure text names the measured state before its possibilities. Live feature: `details.apiProcess` needs a Codebook that serves this API.
 * 1.43 is additive: a stop of a version 3 configuration may declare `hold: "record"` (top-level stop and `additionalStops` entries; `"explain"` or no field keeps today's hold). A recorded stop commits its observation as a held stop does, then the run resumes at once through the same path `codebook_continue` takes, without a chat call and without ever publishing `paused-browser` or `paused-server`, so a request the app bounds with its own deadline is not held while the chat explains. The run resource of a version 3 run gains `recordedStops`: the zero-based declared stop indexes recorded without a hold, in recording order (the top-level stop is 0, `additionalStops[i]` is i + 1), always present and empty when none. `hold: "record"` on a stop with `afterOperation: 0` is refused with the `hold` field's configuration path; versions 1 and 2 still refuse `hold` as an unknown field. `codebook_continue` with the arguments of a recorded stop is refused `STALE_PAUSE` (stale, foreign or unverified pause), also while a later held stop is paused, which stays paused. A recorded stop is saved as an ordinary observation, but a configuration in which any stop declares `hold` (`"explain"` or `"record"`) is saved as format 24 ({@link HOLD_STUDY_VERSION}), which an older Codebook lists as saved by a newer Codebook; a configuration without `hold` keeps its earlier format. Live feature: `hold: "record"` needs a Codebook that serves this API.
 * 1.42 is additive: a plain HTML page is ready under the new `static-page` adapter of the `repository-browser` profile (a version 3 configuration only; `codebook_status` lists pages at the repository root, in `examples/*` and in `apps/*`, and a `packageRoot` declared elsewhere is judged when the run starts). Codebook serves the page's folder from its own loopback static server on a port the operating system picks, never runs the Example's scripts or installs anything, and treats the page as ready when the entry page answers HTML and every same-origin `<script src>` answers JavaScript. A page whose scripts or stylesheets name a file that does not exist in its folder, or whose inline or same-origin module script imports a bare specifier, needs a bundler and is listed not ready with the gap `needs-bundler`. `codebook_status` gains `profiles[].prerequisites.adapters["static-page"]` with `ready`, `missing` (`no-entry-page`, `needs-bundler`, `entry-unreadable`), `packages` (entries `{ packageRoot, ready, missing, entry }`), `packagesTruncated` and `packagesTruncatedReason`. The refusals gain `STATIC_PAGE_UNSUPPORTED` (`no-entry-page`, `needs-bundler`, `entry-unreadable`, `not-a-static-page`), `STATIC_PAGE_SERVER_FAILED` (`listen-failed`, `not-ready`), `STATIC_PAGE_SEAL_FAILED` (`outside-package`, `node-modules`, `not-in-page-script`, `ambiguous-source`, `unmapped-line`, `map-limit`, `map-unreadable`, `library-build-stale`, `library-not-in-build`, `library-build-unmapped`) and `REPOSITORY_BROWSER_LIBRARY_REFUSED` (`library-path-absent`), each with `details.reason` and `details.sideEffects`. A browser stop in the entry page's inline `<script>` or in a same-origin `.js` file the page loads is sealed against the served bytes. A `static-page` configuration may declare `library: { packageRoot }` (the pack route): Codebook builds and packs the checked-out library and, through the run's browser, serves the packed build in place of the page's import of that package from unpkg or jsDelivr (`https://unpkg.com/<name>@<version>/<path>`, `https://cdn.jsdelivr.net/npm/<name>@<version>/<path>`), with the build's source map inlined so a stop in the library's checked-out source is sealed; a path the packed build lacks ends the run with `REPOSITORY_BROWSER_LIBRARY_REFUSED`. A page that imports from a CDN without `library` runs on the published copy, and the run says so. A `static-page` run is saved as study format 23 (`.study.v23.json`, retained configuration), which an older Codebook lists as saved by a newer Codebook; a run that declares `library` keeps its library facts in that format. A client that finds an older API tells the learner to update Codebook and does not run a plain page by another route.
 * 1.41 is additive: a Create React App app on react-scripts 4 is ready under `react-scripts-dev` (a version 3 configuration declares the same adapter as for react-scripts 5; react-scripts 3 and older stay refused as `react-scripts-version`). On Node 17 or later Codebook adds `--openssl-legacy-provider` to the `NODE_OPTIONS` of the app's own process only, after the learner's own value (the start script's `NODE_OPTIONS=` assignment, else the editor's environment); when the Node that runs react-scripts 4 reports no readable version the start is refused as `REACT_SCRIPTS_UNSUPPORTED` with reason `node-version-unreadable`. The sealing reader now reads every same-origin script of the entry page (react-scripts 4 serves a runtime and chunks), and `REACT_SCRIPTS_SEAL_FAILED` gains three reasons: `script-off-origin`, `too-many-scripts` and `script-too-large`; a file named by two served scripts' maps is refused `ambiguous-source`. A `library` declaration (the pack route, API 1.35) works on react-scripts 4 as well: the redirect to the packed library counts as applied only when the compile report names the packed library among its modules, and otherwise the start stops with `library-redirect-not-applied` before the browser opens. A saved study gains no field: a react-scripts 4 run is saved as format 11, or format 17 with `library`, as a react-scripts 5 run is. A client that finds an older API tells the learner to update Codebook and does not run a react-scripts 4 app by another route.
 * 1.40 is additive: a version 3 `next-dev-webpack` configuration may declare `reverseProxy: { origin, upstreamPort }`, for a Next app the learner opens through their own local reverse proxy (nginx, Caddy or Traefik) at a host name instead of directly at the dev server's localhost address. Codebook starts the dev server itself on `upstreamPort`, resolves the origin's host (every address must be a loopback address), proves with one keyed request that the origin reaches the server it started, checks with a throwaway browser that a browser reaches the same address, and opens the entry at the origin; certificates are never bypassed. A refusal answers `REVERSE_PROXY_REFUSED` with one of {@link REVERSE_PROXY_REFUSAL_REASONS} as its `details.reason`; a run saved with the declaration is saved as format 22 ({@link REVERSE_PROXY_STUDY_VERSION}).
 * 1.39 is additive: a version 3 configuration may declare an operation `{ kind: "press", title, key, selector?, after }`, one key press (optionally with Control, Alt, Shift or Meta, spelled `Control+k`) sent to the page in the browser run, for an app that opens a screen from a keyboard shortcut. The press is refused, nothing sent, when the key would go to a secret control (always, with or without a `selector`), to a frame, or to a text entry (only without a declared `selector`; naming a text input as the `selector` sends the key to it), when a declared `selector` is not a focusable target, and when its `after` condition already holds; a run saved with a press is saved as format 21 ({@link PRESS_STUDY_VERSION}). A failed press reports one of {@link OPERATION_PRESS_REASONS} as the `reason` of its `INPUT_NOT_ACCEPTED` error.
 * 1.38 is additive: a version 3 `vite-dev` configuration may declare the same `apiServer` (plus the optional `proxyPaths`, the request prefixes the dev server forwards to the API), for a Vite app whose page reaches the repository's own Node API; Codebook starts the API beside the dev server, a server stop in the API pauses during the request the page sends (directly or through the dev server's proxy), the attribution sentence names the route, and the run is saved as format 20 ({@link VITE_API_SERVER_STUDY_VERSION}). A failed operation reports the API's output tail as `apiOutputTail`, and the refusals gain `api-port-conflict` and `api-folder-nesting` (`VITE_UNSUPPORTED`) and `VITE_SEAL_FAILED` for the API's source. A root run may also sign in within the run with `session: "fresh"`.
 * 1.37 is additive: a version 3 `expo-web-dev` configuration may declare `apiServer: { packageRoot, entry, loader?, port }`, the app's own Node API server. Codebook starts it beside Metro (`node` with an inspector and the repository's tsx), attaches the run's server participant to it, and a server stop in the API pauses during the request a page operation sends; every other adapter and version refuses the key as unknown. Such a study is saved as format 19 ({@link EXPO_WEB_API_SERVER_STUDY_VERSION}), whose server observations carry the `apiRequest` fact.
 * 1.36 is additive: a version 3 `next-dev-webpack` configuration with a nested `packageRoot` may declare `library: { packageRoot }` (the same shape as `node-script`'s since 1.33, `vite-dev`'s since 1.34 and `react-scripts-dev`'s since 1.35), for a Next Example below the repository root; such a study is saved as format 18 ({@link NEXT_LIBRARY_STUDY_VERSION}), which may hold the module-evaluation, preparation, route-handler and API-route evidence of formats 12 to 14. A root Next app that declares `library` is refused.
 * 1.35 is additive: a version 3 `react-scripts-dev` configuration may declare `library: { packageRoot }` (the same shape as `node-script`'s since 1.33 and `vite-dev`'s since 1.34), for a Create React App Example below the repository root; such a study is saved as format 17 ({@link REACT_SCRIPTS_LIBRARY_STUDY_VERSION}). The library facts may also carry `reachedThrough` and `reachedThroughCount` when the Example reaches the library through an installed direct dependency instead of listing it.
 * 1.34 is additive: a version 3 `vite-dev` configuration with a nested `packageRoot` may declare `library: { packageRoot }` (the same shape as `node-script`'s since 1.33); Codebook builds and packs the checked-out library with the repository's package manager and the Example's imports of that package are served from the packed copy by an inline Vite plugin, so the Example runs on the checked-out library and not on its installed copy. The run resource's library facts reuse the `node-script` vocabulary (`package`, `packageRoot`, `prepared`, `version`, `revision`, `dirty`, `packageManager`, `buildMs`, `packMs`, `tarballSha256`, `installedVersion`, `observation`, `loaded`, `loadCount`, `publishedCopyLoaded`, `publishedCopyPath`, `cleanup`), where `loaded` means a module of the packed copy was served to the page. `LIBRARY_BUILD_UNSUPPORTED` gains `details.reason` `library-optimize-include`, `library-aliased` and `library-dedupe` (a Vite run only; nothing was built or started), and `INVALID_CONFIGURATION` gains `details.reason` `library-needs-package-root` for a `library` without a nested `packageRoot`. A `vite-dev` run that declares `library` is saved as study format 16 (`.study.v16.json`). An older Codebook refuses `library` under `vite-dev` as an unknown key and lists a format 16 study as saved by a newer Codebook. Live feature: a Vite library run needs a Codebook that serves this API.
 * 1.33 is additive: a `node-script` configuration may declare an optional `library: { packageRoot }` naming the opened repository's own library package; Codebook then builds it with the repository's package manager (pnpm or npm), packs it into the run's private folder and resolves the Example's imports of that package to the packed build, so the Example runs on the checked-out library and not on its installed copy. The refusals gain two codes, each with `details.reason`: `LIBRARY_BUILD_UNSUPPORTED` (nothing started) and `LIBRARY_BUILD_FAILED` (the build or pack started and the script did not). A run without `library` lists `repositoryPackageCopies` in its run resource: each direct dependency of the Example installed from outside the repository's source with `correspondence: "unverified"`. A Script replay of a run with `library` is recorded with history header format 2.
 * 1.32 is additive: the `chrome-extension` profile accepts a second adapter, `wxt-build`, for a WXT 0.21 project. `extensionRoot` names the project folder and each stop's `path` is a source file under it. Codebook builds the project with the repository's own WXT and source maps into the run's private folder, loads that build as an unpacked extension and resolves each stop through the build's source maps. The refusals are `EXTENSION_BUILD_UNSUPPORTED` and `EXTENSION_BUILD_FAILED`; an Extension replay of such a run is recorded with history header format 2.
 * 1.31 is additive: a `node-server` configuration may declare an optional `signIn` object `{ path, fields, secretField, secret: "ask-learner" }`; Codebook asks the learner for the password in its own masked box, signs in with one POST, keeps the session cookie in memory only and sends the declared request with it. An older Codebook refuses the field as INVALID_CONFIGURATION.
 * 1.30 is additive: the `expo-web-dev` adapter of the `repository-browser` profile runs an Expo SDK 57 web app (Metro) at the repository root or below it, in a version 3 configuration only. Codebook starts the app's own `expo start --web` on the port its web script declares (it sets `CI=1`, `BROWSER=none` and `EXPO_NO_TELEMETRY=1`), treats the app as ready when Metro serves the entry bundle and its source map, and pauses at browser stops in the app's own source that the entry bundle includes. The refusals are `EXPO_WEB_UNSUPPORTED`, `EXPO_WEB_LAUNCHER_FAILED`, `EXPO_WEB_PORT_UNAVAILABLE`, `EXPO_WEB_SETUP_DEADLINE` and `EXPO_WEB_SEAL_FAILED`, `codebook_status` gains `profiles[].prerequisites.adapters["expo-web-dev"]`, `codebook://help/repository-browser` gains `expoWebQuickStart`, and a study of an Expo run is saved as format 15 (`.study.v15.json`) with its `expoVersion`.
 * 1.29 is additive: a Next Pages Router server stop with `afterOperation` of 1 or more in a file under the Pages folder's `api/` (`pages/api` or `src/pages/api`) pauses in the API-route handler that answers the browser's own request after that operation: the pause reports `execution: "api-route"`, `attribution: "after-operation"`, `operationIndex` and `apiRoute { method, route, path }`, read from the paused request object; a study with such a pause is saved as format 14 (`.study.v14.json`). A stop with `afterOperation: 0`, in a version 2 configuration or in a route whose exported config declares the edge runtime is refused with `NEXT_STOP_NOT_SEALED` (`details.reason` `api-route-before-operation` or `api-route-edge-runtime`); `_document` keeps `NEXT_SERVER_ONLY_STOP`.
 * 1.28 is additive: a Next App Router server stop with `afterOperation` of 1 or more in a route handler file (`route.ts`, `route.js`, `route.tsx` or `route.jsx` under `app/` or `src/app/`) pauses in the handler that answers the browser's own request after that operation: the pause reports `execution: "route-handler"`, `attribution: "after-operation"`, `operationIndex` and `routeHandler { method, route, path }`; the refusals are `NEXT_STOP_NOT_SEALED` with `details.reason` `route-handler-before-operation`, `route-handler-edge-runtime` or `route-handler-not-app-source`, `SERVER_STOP_NOT_REACHED` gains `details.routeHandler` and route-handler `resumedHits` reasons, `codebook://help/repository-browser` gains `routeHandlerQuickStart` and `routeHandlerStops`, and a study with such a pause is saved as format 13.
 * 1.27 is additive: a Next App Router server stop with `afterOperation: 0` on code that runs when Next first evaluates a server module of the entry route (module scope of the page, its layout, or a module they import) pauses at that evaluation: the pause reports `scope: "module"`, and when the evaluation happens in a request Codebook made while preparing the run, `attribution: "preparation"` with the live `preparationRequest` (`readiness` or `warm-load`); such a study is saved as format 12 ({@link MODULE_EVALUATION_STUDY_VERSION}). A preparation pause before any page could be drawn reads capture status `absent` with {@link STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT}: no image is owed, so the run can still complete.
 * 1.26 is additive: the `node-script` profile runs one repository-owned Node script once under the debugger, in a version 1 configuration `{ version, adapter: "node-script", book, packageRoot?, entry, loader?, source, inspections, additionalStops? }` with no port, request, environment, node option or argument. `codebook_status` gains `profiles['node-script']` with `ready` and `missing` (Node, `ps` and a supported system, not native Windows; no listener tool). The learner confirms one run in the editor before anything is spawned; the script runs, pauses at declared stops in the package's own source (never `node_modules`) and ends with `nodeScript.end` (`kind` exited, signal, stopped or limit; `exitCode`, `signal`, `exitUnknown`, `limit` running-time, run-deadline, pause-hold or exit-deadline; `stopsReached`, `stopsNeverReached`, `captureBudgetExhausted`, `stopsNotObserved`; `output` with `tail` and `truncated`). The refusals gain two codes, each with `details.reason` and `details.sideEffects`: `NODE_SCRIPT_SOURCE_REFUSED` (`package-root`, `entry`, `stop-file`, `tsx-missing`, `outside-package`, `node-modules`, `source-refused`) and `SCRIPT_NOT_CONFIRMED`; `codebook://help/node-script` holds the walkthrough, three samples, the script selection rule, the end fields and one anchor per code. A script run is saved as a Script replay in its own history store, which an older Codebook never reads. Live feature: a script run needs a Codebook that serves this API.
 * 1.25 is additive: the `react-scripts-dev` adapter of the `repository-browser` profile runs a Create React App app (react-scripts 5) at the repository root or below it, in a version 3 configuration only (the adapter enum of versions 1 and 2 is unchanged). Codebook starts the app's own `react-scripts` on a loopback port (it sets `CI=true`, `HOST`, `PORT` and `BROWSER` itself, overriding the start script's assignments of the same names, and reads only the script's `PORT=` assignment as the port), treats the app as ready after its first compile and pauses at browser stops in the app's own source, which the native debugger shows. The `react-scripts-dev` readiness under `profiles[].prerequisites.adapters` gains `ready`, `missing` (`react-scripts-installed`, `react-scripts-5`, `start-script`, `prestart-script` or `not-a-react-scripts-app`), `rootIsApp`, `packages` (entries `{ packageRoot, installed, ready, version?, missing, startScript }`), `packagesTruncated` and `packagesTruncatedReason`. The refusals gain five codes, each with `details.reason` and `details.sideEffects`: `REACT_SCRIPTS_UNSUPPORTED` (`not-installed`, `react-scripts-version`, `start-script-not-react-scripts`, `prestart-script`, `https`, `env-file-unreadable`, `not-a-react-scripts-app`), `REACT_SCRIPTS_LAUNCHER_FAILED` (`compile-failed`, `exited`; `exited` carries `exitCode` and `signal`), `REACT_SCRIPTS_PORT_UNAVAILABLE` (`port-in-use`), `REACT_SCRIPTS_SETUP_DEADLINE` (`setup-deadline`) and `REACT_SCRIPTS_SEAL_FAILED` (`outside-package`, `ambiguous-source`, `node-modules`, `unmapped-line`, `map-limit`, `map-unreadable`; `outside-package` and `node-modules` carry `sideEffects` `none` when found before the start and `partial` when found after the server started); `codebook://help/repository-browser` gains `reactScriptsQuickStart` with one anchor per code. A `react-scripts-dev` run is saved as study format 11 (`.study.v11.json`, retained configuration), which an older Codebook lists as saved by a newer Codebook. Live feature: a react-scripts run needs a Codebook that serves this API.
 * 1.24 is additive: a server stop under `next-dev-webpack` with a nested `packageRoot` (configuration version 3) of an App Router app may lie in the checked-out source of a workspace library that the app reaches through links inside the repository, under the rules of the App Router browser library stop of 1.23 (a current build whose maps carry `sourcesContent`, and a module in the entry route's server code, the `(rsc)` layer; the library `details.reason` values of 1.19 apply under `NEXT_STOP_NOT_SEALED` with `details.router: "app"`, and a saved study gains no field). The pause happens in the server render of the entry route and the native debugger shows the checked-out library file with the library's values. The server and the client-component render on the server may run the same library file: a pause in another copy of the module, or at a line only a browser stop declares, is resumed and not recorded. A library stop of an app with both routers, of a root app and of a version 2 configuration stay refused as before.
 * 1.23 is additive: a browser stop under `next-dev-webpack` with a nested `packageRoot` (configuration version 3) of an App Router app may lie in the checked-out source of a workspace library that the app reaches through links inside the repository, under the rules of the Pages browser library stop of 1.22 (a current build whose maps carry `sourcesContent`, and a module among the `.js` chunks of the route's client-reference manifest; a module loaded later is refused as `library-not-in-build`; the library `details.reason` values of 1.19 apply, a refusal of an App Router app carries `details.router: "app"`, `library-not-in-build` carries `details.mapSource` when the module's map does not name the checked-out file, and a saved study gains no field). The native debugger shows the checked-out library file with the library's values. A server stop in a workspace library of an App Router app stayed refused as `outside-package` until 1.24, and a library stop of an app with both routers still is.
 * 1.22 is additive: a browser stop under `next-dev-webpack` with a nested `packageRoot` (configuration version 3, a Pages app) may lie in the checked-out source of a workspace library that the app reaches through links inside the repository (directly or through other workspace libraries), as a server stop may since 1.19; An App Router app keeps refusing a library stop as `outside-package`; a root app (`packageRoot` absent or `"."`) has no files outside the app and a version 2 configuration cannot carry `packageRoot`, so the app readers refuse such a stop as not in the code the page loads at start. Codebook freezes the library's build before any process starts and seals the one module `(pages-dir-browser)/<runtimePath>` of the route's and `_app`'s entry chunks; the native debugger shows the library's built file while the chat, the recorded source and the replay use the library source. The refusals reuse the five `details.reason` values of 1.19 (`library-not-in-build` also covers a library module the page loads later or never loads, and differing copies; `library-build-changed` also covers, for a browser stop only, bytes that differ at arming, a rebuild or hot update announced under a new script id, and bytes that differ at the pause; the server-stop description of 1.19 is unchanged), and a saved study gains no field. A browser stop declares `afterOperation` from 1, so library code that runs only at the entry load is observed through a server library stop or after a client navigation.
 * 1.21 is additive: a browser stop under `vite-dev` with a nested `packageRoot` (configuration version 3) may lie in the checked-out source of a workspace library that the app reaches through links inside the repository (directly or through other workspace libraries); a root `vite-dev` run keeps refusing a stop outside its root. Codebook asks the owned Vite server which library modules the entry page reaches, seals the one served module whose map names the stop file, and never builds the library. `VITE_SEAL_FAILED` gains `details.reason` `library-build-stale`, `library-build-unmapped` (with `details.cause` `bound`, `deadline`, `prebundled`, `no-map`, `malformed`, `no-content` or `no-line`) and `library-not-in-build`, each with `details.library`, `details.file`, `details.packageRoot` and `details.sideEffects: "none"` before the browser opens; during the run, a library module that the operation loads lazily ends it before the operation is sent with `library-build-unmapped` and the new `details.cause` `lazy-import`, and a library module that differs from its sealed bytes at arming or at the pause (a hot update included) ends it with `library-build-changed` (`details.sideEffects: "unknown"`); `library-place-ambiguous` does not occur under `vite-dev`. A saved library stop keeps study format 10 with no new field. Live feature: a library stop needs a Codebook that serves this API.
 * 1.20 is additive: a Vite app below the repository root runs from the repository root (`vite-dev`, configuration version 3 only). A version 3 `vite-dev` configuration may declare `packageRoot` (a repository-relative folder, absent or `"."` for the repository root); configuration versions 1 and 2 still refuse it. The `vite-dev` readiness gains `rootIsApp`, `packages` (entries `{ packageRoot, installed, ready, version?, missing }`), `packagesTruncated` and `packagesTruncatedReason` (`limit`, `manifest-cap`, `deadline`, `skipped-path` or `git-failed`), as `next-dev-webpack` does since 1.18; a Vite app is a tracked `package.json` that declares `vite` and holds an `index.html` or a `dev` script Codebook accepts. The refusals gain `details.field`, `details.packageRoot`, `details.reason` (`outside-repository`, `link-leaves-repository`, `not-a-folder`, `missing`, `unreadable`, `not-a-vite-app`) and `details.suggestions`, and `VITE_SEAL_FAILED` gains `details.reason` `outside-package` (with `details.files` and `details.packageRoot`); the run resource of a nested Vite run reports `savedSessionSkipped: "package-root"`; a nested Vite run is saved as study format 10 (`.study.v10.json`, retained configuration with `packageRoot`), while a root Vite run keeps the format it takes today (5 to 7). An older Codebook refuses `packageRoot` under `vite-dev` as an unknown key and lists a format 10 study as saved by a newer Codebook. Live feature: a nested Vite run needs Codebook 0.2.78.0 with this API.
 * 1.19 is additive: a server stop in the checked-out source of a workspace library that a nested Next Pages app reaches through links inside the repository (directly or through other workspace libraries) runs when the library's build carries source maps with `sourcesContent` equal to the checked-out source. The refusals gain five `details.reason` values: `library-build-stale`, `library-build-unmapped` (with `details.cause`), `library-not-in-build`, `library-place-ambiguous` (each `NEXT_STOP_NOT_SEALED`) and `library-build-changed` (`RUNTIME_FAILED`), and `codebook://help/repository-browser` gains one anchor per reason. A saved study keeps its run's format and gains no field.
 * 1.18 is additive: a Next app below the repository root runs from the repository root (`next-dev-webpack`, configuration version 3 only). A version 3 configuration may declare `packageRoot` (a repository-relative folder, absent or `"."` for the repository root); the `next-dev-webpack` readiness gains `rootIsApp`, `packages` (entries `{ packageRoot, routerKind, installed, ready, version?, missing }`), `packagesTruncated` and `packagesTruncatedReason` (`limit`, `manifest-cap`, `deadline`, `skipped-path` or `git-failed`); the refusals gain `details.field`, `details.packageRoot`, `details.reason` (`outside-repository`, `link-leaves-repository`, `not-a-folder`, `missing`, `unreadable`, `not-a-next-app`) and `details.suggestions`, `NEXT_STOP_NOT_SEALED` gains `details.reason` `outside-package` (with `details.files` and `details.packageRoot`) and `SIGN_IN_REQUIRED` gains `details.reason` `package-root-fresh-session`; the run resource of a nested run reports `savedSessionSkipped: "package-root"` (a run below the root never loads the repository's saved sign-in session); `SERVICE_WORKER_NOT_ATTACHED` carries `details.workerStartSends` and `details.wakeBoundMs`; a nested run is saved as study format 9 (`.study.v9.json`, retained configuration with `packageRoot`), while a root run keeps the format it takes today (3 to 8). An older Codebook refuses `packageRoot` as an unknown key and lists a format 9 study as saved by a newer Codebook.
 * 1.17 is additive: Pages Router data-function server stops (configuration version 3). A `participant: "server"` stop in the entry page's `getServerSideProps` or `getStaticProps`, or in a module they call, pauses the real Next server. The live pause names its data function in `observations[].dataFunction` (`getServerSideProps` or `getStaticProps`, no saved-study field). A Pages run that declares a server stop adds to the run resource `nextVersion` and `attributionSummary` (`{ taken: { frame, request }, unconfirmed, resumed: { <reason>: count } }`: the pauses taken by their evidence, where `request` stays 0 because the browser's request alone never takes a pause, the pauses labelled `unconfirmed`, and the resumed hits by reason `other-route`, `outside-data-function` or `unattributed-resumed`). Every Next run adds `readinessRequest` (`{ state: "open", sentAtMs }`, then `{ state: "closed", sentAtMs, status }` or `{ state: "closed", sentAtMs, outcome }` with `outcome` `timeout`, `aborted` or `connection-lost`) for Codebook's own readiness request, which runs the entry page's server code once unobserved and is journaled as `readiness.entry-request`; a readiness check that fails with an error of its own after the request was sent (no answer, or in an App Router run an answer that is not OK) fails the run with `RUNTIME_FAILED`, `details.sideEffects` `unknown` and `details.readinessRequest`, and a setup deadline after the request was sent (`NEXT_SETUP_DEADLINE`, or `RUNTIME_FAILED` with the uncoded deadline text) carries `details.sideEffects` `unknown` and `details.readinessRequest` too (closed with `outcome` `timeout` when the deadline came before an answer), `details.router` `pages` once the entry resolved as a Pages route, and a recovery that asks the learner before another start. The journal gains `breakpoint.outside-data-function`, `breakpoint.unconfirmed` (`reason`, `cause`, `logId`) and `pages.renderer-unrecognised`, and Pages hits also use `breakpoint.other-route` and `breakpoint.unattributed-resumed`. The failure details gain `router` (`pages` on every refusal of a stop in a Pages run, on `ENTRY_LOAD_TIMEOUT` and on a Pages entry refusal after the readiness request), `resumedHits`, `attributionMode` (`async-chain`) and `nextVersion` (on `SERVER_STOP_NOT_REACHED` of a Pages run) and `requiredVersion` (on the refusal of a version 2 Pages server stop); a Pages run's failures after the readiness request report `sideEffects` `unknown`. `NEXT_SERVER_ONLY_STOP` and `NEXT_STOP_NOT_SEALED` also answer the Pages server-stop refusals. The journal also gains a `seal.evidence` entry (`client-mapping-unverified`) for a server stop on a page-component line whose client mapping Codebook could not read within its size limit, the run resource's `message` names the reason of an unconfirmed pause, and `serverRenderQuickStart.supportedCode` is an object `{ app, pages }` and was a string in 1.16 (a change of the help's shape). Saved studies: format 8 is unchanged and gains no field, so every Codebook that opens format 8 opens and replays a Pages server run. Live features: a Pages server stop needs Codebook 0.2.74.0 with this API.
 * 1.16 is additive: Next App Router server-render stops (`participant: "server"` with `afterOperation: 0`, `operations` omitted), run pauses reporting `execution`, `attribution`, `operationIndex`, `declaredIndex` and `executionIndex`, `firstExecutionObserved`, and the codes `SERVER_STOP_NOT_REACHED` and `ENTRY_LOAD_TIMEOUT`; `NEXT_STOP_NOT_SEALED` also answers a server stop in a client component.
 * 1.15 is additive: saved-session web app runs, their confirmation and withheld images. Lane A: `codebook_status.savedSession` is `{ available, state, setupAt? }`, with `state` one of `none`, `setup-open`, `saved`, `unconfirmed` or `unusable`; the codes `SIGN_IN_REQUIRED`, `SIGN_IN_IN_PROGRESS`, `SIGN_IN_PROFILE_IN_USE` and `SIGN_IN_PROFILE_UNUSABLE` and `BUSY` with reason `profile-in-use` are added, and `BUSY` details carry `heldBy`.
 * 1.15, lane B: version 3 configurations accept `signInPaths` (1 to 4 paths) and `session: "fresh"`; the run resource of a version 3 run reports `session`, `appState` and `savedSession`; `SIGN_IN_REQUIRED` carries `details.reason`; the run-start refusals gain `runUri`, `sideEffects`, `retry` and `logId`; `SIGN_IN_ORIGIN_REFUSED` is new.
 * 1.15, lane C: the run resource's `confirmation` (`not-needed`, `awaiting-learner`, `declined`, `confirmed`) and `confirmationSetting` (`off`) for a version 3 run; `OPERATIONS_NOT_CONFIRMED` also answers a declined saved-session confirmation, and its details gain `question` (`secret` or `saved-session-operations`) and `confirmation`; `BUSY` with reason `awaiting-confirmation` also answers another key while that dialog is open.
 * 1.15, lane D: the run resource `captures[].status` gains `withheld` with `withheldReason` (`cross-origin-frame` or `secret-not-verified`); `observations[].imageWithheldReason` names a withheld stop image; `withheldImages { crossOriginFrame, secretNotVerified }` counts withheld images and appears only when one is withheld. A withheld image has no image resource, and the run does not fail for it. Once a secret was sent, every image in which a frame from another origin is drawn on screen is withheld.
 * 1.14 adds configuration version 3 to the `repository-browser` profile (up to 8 ordered `operations` of kind `text`, `choose` or `click`, each stop declaring `afterOperation`), the `repository-operation` action (one `codebook_action` per operation, answering an acceptance receipt with `operationIndex` and `accepted`), the run resource's `operations` records (`state`, `ack`, `valueCheck`, `effect`), a secret `text` operation declared as `secret: "ask-learner"` (the learner types it in the editor), and the codes `OPERATIONS_NOT_CONFIRMED`, `OPTION_NOT_AVAILABLE`, `INPUT_NOT_ACCEPTED`, `CONTROL_KIND_NOT_SUPPORTED`, `SECRET_INPUT_FROM_CHAT`, `SECRET_INPUT_VISIBLE`, `NAVIGATION_BEFORE_LAST_OPERATION`, `NAVIGATION_NOT_SETTLED`, `OPERATION_AFTER_NOT_MET` and `RUN_FAILED_UNEXPECTEDLY`; `BUSY` gains `reason`, `expected`, `sent` and a retry rule. It also changes two behaviours of version 1 and 2 runs: a prepared secret text reads `[masked]` (an unresolved one `[pending]`) in the run resource, the saved study and the configuration hash, and a failed `repository-browser` run answers `isError: true` with the run state, as node-server and chrome-extension runs do.
 * 1.13 is additive: a chrome-extension run is saved as an Extension replay. `codebook_explain_node_history` accepts a chrome-extension history's material (steps citing a captured stop with its sourceHash and context, a pause or the result), the run resource gains `chromeExtension.history`, `historyUri`, `historyIssue`, `learningCoverage`, `learningMissing`, `materialRevision` and `captureMissing`, `nextActions` offers `save-node-learning`, and a save while the history records is refused with `HISTORY_STILL_RECORDING`.
 * 1.12 is additive: Next Pages Router pages on the `next-dev-webpack` adapter (the `next-dev-webpack` readiness gains `routerKind`, `preparation` and `notes`, the repository-browser profile names its `nextRouters`, the resource of a Next run in a workspace with a Pages folder names its `nextRoute` (not a Next run in a workspace without one), the `NEXT_*` refusal codes and `SOURCE_CHANGED` for a Pages module replaced during the run, and `codebook://help/repository-browser` gains `startHere`, the Next quick start, the Pages support table and the Next refusal anchors). It also changes the click of every `repository-browser` run, App Router and Vite runs included: a click target whose centre lies outside the viewport is first scrolled to the middle of the viewport, where 1.11 read it as obscured (`click-target-obscured`); App Router and Vite runs are otherwise unchanged.
 * 1.11 is additive: the `vite-dev` adapter of the `repository-browser` profile (the adapter enum of the configuration, `codebook_status` adapter readiness under `profiles[].prerequisites.adapters`, the optional `viteVersion` of a Vite run manifest and resource, the `ADAPTER_MISROUTE` and `VITE_*` refusal codes, the Vite quick start and refusal anchors of `codebook://help/repository-browser`); a Vite study is saved in study format 5.
 * 1.10 is additive: the `chrome-extension` profile (the `extension-click` action, the `extension` participant of `codebook_continue`, the `chromeExtension` block and `claimable` of the run resource, `codebook://help/chrome-extension`); a chrome-extension run is live only at 1.10 (API 1.13 saves it).
 * 1.9 is additive: a node-server run is saved as a Server replay. `codebook_explain_node_history` accepts a server history's material (steps citing the request, a stop, output, the response or the request failure), the server run resource gains `nodeServer.history`, `historyUri`, `historyIssue`, `learningCoverage`, `learningMissing` and `captureMissing`, `nextActions` offers `save-node-learning`, and `codebook://help/node-server` has a save section.
 * 1.8 changed node-test outcomes: a passing test whose history sealed complete reads `demonstrated` in `finalOutcome`, `studyOutcome` and `recordedStudyOutcome` (1.7 stopped at `partial`), its sealed history is a test replay (`recordingAvailable` and `replayAvailable`), and `nodeTest` adds `testResult`, `learningCoverage` and `learningMissing`. A node-test start's deterministic refusals arrive as the run's `error` before its first stop, a failed history seal makes `codebook_stop` answer `HISTORY_SEAL_FAILED`, and `codebook_playback` refuses a test replay with `PLAYBACK_PROFILE_UNSUPPORTED`.
 */
/** The MCP API that first accepts `viewport`, the size of a run's page, and the current one: a later version takes its own number here and leaves this one. */
export const VIEWPORT_API = '1.85'
export const API_VERSION = VIEWPORT_API
/** The MCP API that first accepts `page` on a stop and on an operation, and more than eight operations. */
export const SEVERAL_PAGES_API = '1.76'
/** The API version from which an operation can open an address (`open`) and a stop can stand in the project's `proxy` or `middleware` file. */
export const GUARDED_VISIT_API = '1.77'
/** The API version from which a run follows a path over another site that leads back by itself. */
export const OTHER_SITE_API = '1.78'
/** The first MCP API whose Next runs start with the bundler of the application's own `dev` script. */
export const NEXT_BUNDLER_API = '1.83'
/** The API since which a popup or an extension page is followed from its opening on, with the requests it sends. */
export const EXTENSION_OPENING_API = '1.79'
/** The API from which the operations of a chrome-extension run stand in its history, so that a run in which no stop paused is kept too. */
export const EXTENSION_OPERATION_ENTRIES_API = '1.81'
/** The first MCP API whose chrome-extension runs start the extension's own server and take values that the learner types. */
export const EXTENSION_SERVER_API = '1.80'
/** The first MCP API whose chrome-extension runs press the right button, drag, and press the extension's button in the toolbar. */
export const EXTENSION_GESTURE_API = '1.81'
/** The API from which a history's own page lists what a saved explanation cites ({@link listCitableEvents}). */
export const CITABLE_EVENTS_MINIMUM_API = '1.64'
/** How many stops that list holds; a history with more names the events list for the rest. */
export const CITABLE_STOPS_LISTED_LIMIT = 64
/** What a chat says at a stop, in the walkthrough of each run it explains by itself: the learner sees the line and the values in the editor, so repeating them tells nothing. */
export const EXPLAIN_A_STOP =
  "say in the chat what this place is for in the learner's question and which value decides what happens next; a stop that only leads to the next one needs one sentence"
/** Stands beside the arguments that continue a stop the chat explains by itself (`beforeContinuing`): a chat that read the rule only at the start of its work went through the stops of a run without a word, and the learner saw them pass. */
export const EXPLAIN_STOP_BEFORE_CONTINUING =
  'The learner is looking at this stop now and sees the line and its values. First say in the chat what they do not see: what this place is for in their question, and which value here decides what happens next. Then send continueArguments.'
/** Stands in the run resource while a dialog or an input box of the editor waits for the learner (`whileAsking`): a chat whose second read answered at once asked the learner in the chat whether they had chosen Run once (Copilot Chat with MAI Code 2, 2026-12-25). */
export const WHILE_EDITOR_ASKS =
  'The editor asks the learner now. Tell them so once, in one sentence, then read runUri again with waitSeconds: 45: it answers when they have decided. Do not ask them in the chat.'
/** The run resource's `message` while a run waits for the editor window of its project, because the editor shows the application only in the window in front. */
export const WINDOW_AWAITED_MESSAGE =
  'Waiting for the editor window of this project to come to the front, because the editor shows the application only there.'
/** Stands in `whileAsking` during that wait: the learner often looks at another window, reads nothing but "preparing" in the chat, and the run ends before they come back. */
export const WHILE_WINDOW_AWAITED =
  'The run waits until the editor window of this project is in front. Tell the learner once, in one sentence, to come back to that window, then read runUri again with waitSeconds: 45: it answers when the run went on and has something to tell.'
/** The longest `waitSeconds` of `codebook_read_resource`: under the 60 s after which an MCP client gives a call up by default. */
export const RUN_NEWS_MAX_WAIT_SECONDS = 45
/** How often a waiting read looks at its run ({@link waitForRunNews}). */
export const RUN_NEWS_POLL_MS = 300

/** The API that first accepts Vitest project names with parentheses and the like, a declared start script and environment for `vite-dev` and `react-scripts-dev`, and `nodeOptions` with a TypeScript server on plain Node (Cycle 0198). */
export const START_OPTIONS_API = '1.63'

/** The MCP API version from which `node-test` takes `adapter: "jest"` and `adapter: "mocha"`. */
export const PACKAGE_TEST_RUNNER_API = '1.74'

/** What `startableWith` reads in the readiness of a Vite or react-scripts app whose only gap is its own script: the declaration that starts it ({@link startableWithOf}). */
export const DEV_SERVER_STARTABLE_WITH = 'devServer.command'
/** What `startableWith` reads in the `vite-dev` readiness of a folder that holds a Laravel application: Vite serves the scripts of its pages and PHP the pages, so another adapter starts it ({@link readLaravelReadiness}). */
export const LARAVEL_STARTABLE_WITH = 'adapter: "laravel-dev"'

/** The one start of an app that `codebook_status` lists as not ready: the readiness knows no declaration, so an app whose script only wraps its server stays not ready although `devServer.command` starts it. Part of the rules that tell a chat which app to choose. */
export const DEV_SERVER_READY_EXCEPTION = `One exception (API ${START_OPTIONS_API}): an app whose only gap is its own dev or start script reads startableWith ${DEV_SERVER_STARTABLE_WITH} and is started all the same, with that declaration (see devServer).`

/** What the run-level `after` of a browser run must show: a native run was lost to a link that its page held from the start. Stands where `after` is declared: on the start page of each browser adapter, in the sections on operations, and at the field of the published schema. */
export const RESULT_CONDITION_RULE =
  'after must not hold already before the last operation (unless it opens an address), or the run ends without sending it. Name what only the result shows, no link or list the page may hold before.'

/** Makes a chat that reads the first page of a browser run, or of the Vite or react-scripts adapter, look for `devServer`; what it holds stands in the section named. */
export const DEV_SERVER_LOOK_UP = `When the app's own dev or start script wraps its server (concurrently, a file that spawns it), or its command sets a variable that the app's config reads (NAME=value), read codebook://help/repository-browser/devServer: devServer names the command and the variables, and starts an app that reads startableWith ${DEV_SERVER_STARTABLE_WITH} although it is not ready (API ${START_OPTIONS_API}).`

/** The start options of Node a `nodeOptions` declaration may name beside `--import` and `--conditions`: each changes how modules load or are mocked, none moves the debugger, reads a file or takes a value. */
export const NODE_OPTION_FLAGS = [
  '--no-experimental-require-module',
  '--experimental-test-module-mocks',
  '--experimental-vm-modules',
] as const
/** Why a script run cannot declare `library` and `nodeOptions` together, and what to do: the refusal's text, which the help repeats. */
export const LIBRARY_WITH_NODE_OPTIONS_MESSAGE =
  'nodeOptions cannot be combined with library: Node start options can load another copy or another build of the library than the one Codebook watches, so Codebook could not say which one ran. Leave out one of the two: library to run the command with its options on the installed copy, or nodeOptions to run the script on the checked-out library.'
/** The most imports, and the most conditions, one `nodeOptions` declaration may name. */
export const NODE_OPTION_LIST_LIMIT = 4
/** The longest `--import` specifier of a `nodeOptions` declaration. */
export const NODE_OPTION_IMPORT_LIMIT_CHARS = 256
/** The longest `--conditions` name of a `nodeOptions` declaration. */
export const NODE_OPTION_CONDITION_LIMIT_CHARS = 64

/** The API that first supports Vitest 3 (including `vitest.workspace.*` / `vitest.projects.*` discovery and live worker test-identity checks) in `node-test` (Cycle 0191). */
export const VITEST_3_MINIMUM_API = '1.61'

/** The API that first supports `.svelte` and `.vue` single-file component browser stops in `vite-dev` (Cycle 0190). */
export const VITE_SFC_STOP_MINIMUM_API = '1.60'

/** The API that first supports standalone `appType: "custom"` HTML servers and launcher-verified direct plain-JS import-rewrite sealing in `vite-dev`. */
export const VITE_CUSTOM_APP_TYPE_MINIMUM_API = '1.59'

/** The API that first supports Vite 6–8 and `vite-plus` (`vp dev` / `vp test`, Cycle 0187). */
export const VITE_PLUS_MINIMUM_API = '1.58'

/** The API that first accepts `loader: "bun"` in a `node-script` configuration (Cycle 0185). */
export const NODE_SCRIPT_BUN_MINIMUM_API = '1.56'

/** The oldest Bun release a `loader: "bun"` `node-script` run accepts, matching the Cycle 0185 CDP entry-gate E1 evidence; `node-server` and `bun-test` keep {@link BUN_MINIMUM_VERSION}. */
export const NODE_SCRIPT_BUN_MINIMUM_VERSION = '1.5.0'

/** Maximum milliseconds `VscodeNodeServerDebugger.prepareBunScriptGate` waits after the first DAP `stopped` event for a corresponding CDP `Debugger.paused` event already in flight over the proxy WebSocket before failing closed. */
export const BUN_SCRIPT_CDP_PAUSE_SETTLE_MS = 250

/** The API that first serves the `php-test` profile (`adapter: "phpunit"`, Cycle 0224): live run, saving and replay. */
export const PHP_TEST_API = '1.73'

/** The first extension version that offers the `php-test` profile, for `codebook_status`. */
export const PHP_TEST_MINIMUM_EXTENSION_VERSION = '0.2.202'

/** The API that first serves the `bash-script` profile (`adapter: "bash"`, Cycle 0195): live run, saving and replay. */
export const BASH_SCRIPT_API = '1.64'

/** The first extension version that offers the `bash-script` profile, for `codebook_status`. */
export const BASH_SCRIPT_MINIMUM_EXTENSION_VERSION = '0.2.195'

/** The API that first serves the `swift-test` profile (`adapter: "swiftc-command"`, Cycle 0194): live run, saving and replay. */
export const SWIFT_TEST_API = '1.62'

/** The first extension version that offers the `swift-test` profile, for `codebook_status`. */
export const SWIFT_TEST_MINIMUM_EXTENSION_VERSION = '0.2.193'

/** The API that first serves the `rust-bin` profile (`adapter: "cargo-bin"`, Cycle 0180). */
export const RUST_BIN_API = '1.54'

/** The first extension version that offers the `rust-bin` profile, for `codebook_status`. */
export const RUST_BIN_MINIMUM_EXTENSION_VERSION = '0.2.177'

/** The API that first accepts `cargoFolder`, `features`, `allFeatures` and `noDefaultFeatures` in both Rust profiles and `example` in `rust-bin`, and lets a stop stand in a path dependency (Cycle 0202). */
export const RUST_CARGO_OPTIONS_API = '1.66'

/** The API that first serves the `rust-test` profile (`adapter: "cargo-test"`, Cycle 0176 Part 1). */
export const RUST_TEST_API = '1.52'

/** The API that first saves a `rust-test` run as a Rust test replay and accepts its explanation through `codebook_explain_node_history`. */
export const RUST_TEST_HISTORY_API = '1.53'

/** The first extension version that offers the `rust-test` profile, for `codebook_status`. */
export const RUST_TEST_MINIMUM_EXTENSION_VERSION = '0.2.172'

/** The API that first accepts `loader: "bun"` in a node-server configuration (Cycle 0152). */
export const BUN_LOADER_API = '1.46'

/** The API that first accepts `adapter: "bun-test"` in a node-test configuration (Cycle 0156). */
export const BUN_TEST_API = '1.47'

/** The API that first gives each pause of a browser run with operations the `pageRequests` fact (Cycle 0166). */
export const PAGE_REQUESTS_MINIMUM_API = '1.48'

/** The oldest Bun release a `loader: "bun"` node-server run accepts: the oldest one the Cycle 0152 inspector probes (E1-M1, M2) passed on; an older Bun is refused before launch. */
export const BUN_MINIMUM_VERSION = '1.4.4'

/** How long the identity read (`bun -e`, printing Bun's release and executable) may take when a `loader: "bun"` run resolves its Bun, in milliseconds; a Bun that does not answer in time is refused as not answering. */
export const BUN_VERSION_READ_TIMEOUT_MS = 5_000

/** The most output (bytes) the Bun identity probe may print before it is ended; its real answer is one short line. */
export const BUN_VERSION_READ_MAX_OUTPUT_BYTES = 1_048_576

/** The most characters of the release a Bun's identity answer may name; a longer one reads as an unreadable release, so a `bun` wrapper on the PATH cannot carry a huge text into `codebook_status`, a run manifest or a journal. A real release, a canary's suffix included, is far shorter. */
export const BUN_VERSION_MAX_CHARS = 64

/** The name prefix of the private, empty working folder the Bun identity read runs in (created inside the OS temp folder, removed after the read). */
export const BUN_PROBE_FOLDER_PREFIX = 'codebook-bun-identity-'

/** The API that first accepts a `press` operation in a version 3 configuration. */
export const PRESS_MINIMUM_API = '1.39'

/** The API that first accepts `reverseProxy: { origin, upstreamPort }` in a version 3 `next-dev-webpack` configuration. */
export const REVERSE_PROXY_MINIMUM_API = '1.40'

/**
 * Why Codebook refuses a declared `reverseProxy` (`REVERSE_PROXY_REFUSED`, its `details.reason`), in the order the recovery text and the help table list them.
 * The first three are decided before anything starts, the `proof-*` and `certificate-*` ones by the proof request, the two `browser-*` certificate ones and `browser-address-mismatch` by the throwaway browser's check.
 */
export const REVERSE_PROXY_REFUSAL_REASONS = [
  'not-resolved',
  'not-loopback',
  'same-socket',
  'proof-unreachable',
  'proof-wrong-server',
  'proof-redirected',
  'proof-timeout',
  'proof-unclassified',
  'certificate-untrusted',
  'certificate-expired',
  'certificate-host-mismatch',
  'certificate-invalid',
  'browser-certificate-untrusted',
  'browser-certificate-rejected',
  'browser-address-mismatch',
] as const
/** One reason of {@link REVERSE_PROXY_REFUSAL_REASONS}. */
export type ReverseProxyRefusalReason =
  (typeof REVERSE_PROXY_REFUSAL_REASONS)[number]

/** The states a run's `reverseProxy` block reports; `refused` is terminal. */
export const REVERSE_PROXY_STATES = [
  'resolving',
  'proving',
  'proved',
  'refused',
] as const

/** The `applicationPortSource` of a run that declares `reverseProxy`: the port is the declared `upstreamPort`, not the dev script's. */
export const REVERSE_PROXY_PORT_SOURCE = 'declared by reverseProxy.upstreamPort'

/** The path prefix the identity preload answers in place of the app; the proof request is `GET <prefix><challenge>`. */
export const REVERSE_PROXY_PROOF_PATH_PREFIX = '/__codebook_proof__/'

/** The environment variable that carries one run's identity secret to the development server's process; without it the identity preload is inert. */
export const REVERSE_PROXY_PROOF_SECRET_ENV = 'CODEBOOK_PROOF_SECRET'

/** How long the resolution of the declared host may take before it is `not-resolved`. Measured on macOS 26 with Node 24: `dns.promises.lookup(host, { all: true, verbatim: true })` for a host only the hosts file maps took 5006 to 5010 ms (the AAAA query waits for its 5 s timeout), so the bound sits well above that; resolve, proof and probe bounds together stay below {@link REPOSITORY_SETUP_TIMEOUT_MS}. */
export const REVERSE_PROXY_RESOLVE_TIMEOUT_MS = 15_000
/** How long the proof request, handshake and body included, may take before it is `proof-timeout`. */
export const REVERSE_PROXY_PROOF_TIMEOUT_MS = 10_000
/** How long the throwaway browser's address check may take before it is `proof-timeout`. */
export const REVERSE_PROXY_PROBE_TIMEOUT_MS = 10_000
/** How long the read of the operating system's certificate store may take. */
export const REVERSE_PROXY_SYSTEM_CERTIFICATES_TIMEOUT_MS = 5_000
/** The most body bytes of the proof answer that are read (a 64-character hex digest needs 64). */
export const REVERSE_PROXY_PROOF_BODY_LIMIT_BYTES = 128
/** What kind of failure a `proof-unreachable` refusal names in its reason sentence: `connection refused`, `no route` or `connection reset`. */
export const REVERSE_PROXY_UNREACHABLE_KINDS = [
  'refused',
  'no-route',
  'reset',
] as const
/** One kind of {@link REVERSE_PROXY_UNREACHABLE_KINDS}. */
export type ReverseProxyUnreachableKind =
  (typeof REVERSE_PROXY_UNREACHABLE_KINDS)[number]
/** How often the browser address check looks for Chrome's `DevToolsActivePort` file and for the first page target. */
export const REVERSE_PROXY_PROBE_POLL_MS = 50
/** How long the end of the throwaway Chrome's process group may take before the browser address check stops waiting for it. */
export const REVERSE_PROXY_PROBE_CLEANUP_BOUND_MS = 5_000
/** How long the WebSocket to the throwaway Chrome may take to open (also capped by what is left of {@link REVERSE_PROXY_PROBE_TIMEOUT_MS}). */
export const REVERSE_PROXY_PROBE_CONNECT_BOUND_MS = 5_000
/** How often the removal of the throwaway Chrome's profile folder is retried (Chrome may still write into it for a moment). */
export const REVERSE_PROXY_PROBE_PROFILE_REMOVE_RETRIES = 20
/** The pause between two retries of the profile folder removal. */
export const REVERSE_PROXY_PROBE_PROFILE_REMOVE_RETRY_DELAY_MS = 100
/** How long the `ps` query that binds the proof's answering process to the spawned process group may take. */
export const REVERSE_PROXY_PROCESS_QUERY_TIMEOUT_MS = 5_000
/** How many redirects of the root page {@link followOwnRedirects} follows by hand before it gives up: as many as `fetch` follows by itself. */
export const OWN_REDIRECT_HOP_LIMIT = 20
/** The room the child that prints the operating system's trust store gets for its output (a few hundred certificates are well under it). */
export const REVERSE_PROXY_SYSTEM_CERTIFICATES_MAX_BUFFER_BYTES =
  16 * 1024 * 1024

/** The kinds of operation a version 3 configuration may declare, the one list every union of operation kinds derives from. @example const kind: OperationKind = 'press' */
export const OPERATION_KINDS = [
  'text',
  'choose',
  'click',
  'press',
  'open',
] as const
/** One kind of operation, as {@link OPERATION_KINDS} lists it. */
export type OperationKind = (typeof OPERATION_KINDS)[number]

/** Longest attribute value of an element a press refusal names, in characters; a longer value is cut. */
export const ELEMENT_VALUE_LIMIT_CHARS = 64

/** Why a `press` operation is refused (`INPUT_NOT_ACCEPTED`), nothing sent: the target is not focusable, the focus is on a secret control, in a text entry, in a frame, or moved away from the declared target, or the press's own `after` condition already holds. */
export const OPERATION_PRESS_REASONS = [
  'press-target-not-focusable',
  'press-secret-control',
  'press-focus-in-text-entry',
  'press-focus-changed',
  'press-focus-in-frame',
  'press-after-already-holds',
] as const
/** One reason of {@link OPERATION_PRESS_REASONS}. @example const reason: PressRefusalReason = 'press-secret-control' */
export type PressRefusalReason = (typeof OPERATION_PRESS_REASONS)[number]
/** The longest `key` spelling a `press` operation may declare, in characters. */
export const PRESS_KEY_LIMIT_CHARS = 40
/** The longest a press waits for the page to acknowledge its `keyUp` release after a failure, in milliseconds; the release is tried once and never repeated. */
export const PRESS_RELEASE_TIMEOUT_MS = 2_000

/** The API that first accepts the `expo-web-dev` adapter in a version 3 configuration (skill 1.0.79). */
export const EXPO_WEB_MINIMUM_API = '1.30'

/** The API that first accepts `apiServer` in a version 3 `expo-web-dev` configuration. */
export const EXPO_WEB_API_SERVER_MINIMUM_API = '1.37'

/** The API that first accepts `apiServer` (with optional `proxyPaths`) in a version 3 `vite-dev` configuration. */
export const VITE_API_SERVER_MINIMUM_API = '1.38'

/** The API that first accepts a `participant: "server"` stop in a `vite-dev` run without `apiServer`: server code the Vite dev server runs in its own process (Cycle 0203). */
export const VITE_SERVER_STOP_MINIMUM_API = '1.67'

/** The API that first accepts the `wxt-build` adapter in a `chrome-extension` configuration (skill 1.0.81). */
export const WXT_BUILD_MINIMUM_API = '1.32'
/** The oldest MCP API that serves Chrome MV3 `content_scripts` in `chrome-extension` (`surface.kind: "content-script"`, `context: "content-script"`, `kind: "reload"`, history format 3). */
export const CONTENT_SCRIPT_MINIMUM_API = '1.57'

/** The oldest MCP API whose `chrome-extension` configurations accept the `project-build` adapter, 8 actions and 8 stops, the action kinds `text`, `choose` and `press`, and `seed.calls`. */
export const PROJECT_BUILD_MINIMUM_API = '1.74'

/** The adapters of a `chrome-extension` configuration: `chrome-mv3-unpacked` loads a folder as it is, `wxt-build` builds a WXT project with source maps before loading it (API 1.32), `project-build` runs the project's own build script, whatever its bundler, and loads the folder it wrote (API {@link PROJECT_BUILD_MINIMUM_API}). Read by the configuration schema. */
export const CHROME_EXTENSION_ADAPTERS = [
  'chrome-mv3-unpacked',
  'wxt-build',
  'project-build',
] as const

/** The most arguments a `project-build` declaration passes to the build script: a build takes a handful of flags, and a longer list is refused as INVALID_CONFIGURATION before anything starts. */
export const EXTENSION_BUILD_ARGUMENT_LIMIT = 20
/** The longest one argument of a `project-build` script may be; the same bound as a path, the longest thing such a flag names. */
export const EXTENSION_BUILD_ARGUMENT_LIMIT_CHARS = 1_000
/** The most script names a `script-missing` refusal of a `project-build` run lists from package.json. */
export const EXTENSION_BUILD_SCRIPT_NAMES_LIMIT = 30

/** The longest a build of the project's own that Codebook runs (a library with its pack, a browser extension) may take in all. It keeps a build that never ends from holding the run; its processes are ended and the refusal says how long it ran. Twenty minutes, because the first build of a large repository with cold caches takes many, and a build that hangs is ended long before by {@link PROJECT_BUILD_SILENCE_TIMEOUT_MS}. */
export const PROJECT_BUILD_TIMEOUT_MS = 1_200_000

/** The longest such a build may write nothing before it counts as hanging and is ended; the refusal says that it was silent. Five minutes, because a bundler or a type check of a large project works for minutes without a line. */
export const PROJECT_BUILD_SILENCE_TIMEOUT_MS = 300_000

/** The `details.reason` values of `LIBRARY_BUILD_UNSUPPORTED` that a `node-script` library run raises: the library route refused before any process started. */
export const NODE_SCRIPT_LIBRARY_UNSUPPORTED_REASONS = [
  'outside-repository',
  'not-a-package',
  'not-a-dependency',
  'inside-example',
  'no-build-script',
  'package-manager-unsupported',
  'package-manager-unknown',
  'package-manager-missing',
  'library-not-installed',
  'peer-not-installed',
  'node-version',
] as const

/** The `details.reason` values of `LIBRARY_BUILD_UNSUPPORTED` that only a `vite-dev` library run raises (API 1.34): the app's resolved Vite config would defeat the redirect to the packed copy, found before anything is built. A `node-script` run never raises them. */
export const VITE_LIBRARY_UNSUPPORTED_REASONS = [
  'library-optimize-include',
  'library-aliased',
  'library-dedupe',
] as const

/** The `details.reason` values of `LIBRARY_BUILD_UNSUPPORTED`: the library route refused before any process started. One source for the error recovery, the help and the tests; the `node-script` help lists {@link NODE_SCRIPT_LIBRARY_UNSUPPORTED_REASONS} and the Vite help adds {@link VITE_LIBRARY_UNSUPPORTED_REASONS}. */
export const LIBRARY_BUILD_UNSUPPORTED_REASONS = [
  ...NODE_SCRIPT_LIBRARY_UNSUPPORTED_REASONS,
  ...VITE_LIBRARY_UNSUPPORTED_REASONS,
] as const

/** The `details.reason` values of `LIBRARY_BUILD_FAILED`: the build or pack started and the script did not. One source for the error recovery, the help and the tests. */
export const LIBRARY_BUILD_FAILED_REASONS = [
  'build-error',
  'timeout',
  'pack-error',
  'source-changed',
  'tracked-file-changed',
  'tracked-files-unverified',
] as const

/** The `details.step` values of a `pack-error`: the pack process itself, the single tarball it leaves, its unpacking, its manifest, and the resolve hook that links the Example's imports to it. One source for the library package, the error recovery, the help and the tests. */
export const LIBRARY_PACK_ERROR_STEPS = [
  'build',
  'pack',
  'tarball',
  'unpack',
  'metadata',
  'link',
] as const

/** The only shape of a WXT version a `wxt-build` run quotes from the build's result file (a file the project's code could write); anything else reads as `unknown`. */
export const WXT_VERSION_PATTERN = /^[0-9A-Za-z.+-]{1,32}$/

/** The name prefix of the private folder a `wxt-build` run builds into, made beside the test Chrome profiles and removed with the run. */
export const EXTENSION_BUILD_FOLDER_PREFIX = 'codebook-extension-build-'

/** The name prefix of a `node-script` library run's private folder (tarball, unpacked package, hook, observation), made in the system's temporary folder, outside the repository. */
export const LIBRARY_RUN_FOLDER_PREFIX = 'codebook-library-run-'

/** The largest source map, in bytes, a `wxt-build` run reads; a larger map leaves its chunk's sources unlisted. */
export const EXTENSION_SOURCE_MAP_LIMIT_BYTES = 32 * 1024 * 1024

/** The last lines of WXT's output an `EXTENSION_BUILD_FAILED` refusal quotes, after masking. */
export const EXTENSION_BUILD_OUTPUT_LINES = 20

/** How long a `wxt-build` run waits for the build's process tree to end after SIGTERM, and again after SIGKILL. */
export const EXTENSION_BUILD_KILL_GRACE_MS = 5_000

/** How often the production spawner of a `wxt-build` run asks whether the build's process group is gone. */
export const EXTENSION_BUILD_TREE_POLL_MS = 50

/** How long the production spawner of a `wxt-build` run waits after the leader's exit for its output pipes to close, so the last output lines are flushed; a grandchild holding a pipe cannot delay the exit past it. */
export const EXTENSION_BUILD_OUTPUT_FLUSH_MS = 1_000

/** The longest one `git ls-files` call of a `wxt-build` run may take (the tracked-file snapshot and the `.wxt` check). */
export const EXTENSION_BUILD_GIT_TIMEOUT_MS = 30_000

/** The most bytes a tracked-file listing of a `wxt-build` run may print. */
export const EXTENSION_BUILD_GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024

/** The most characters of masked build output a `wxt-build` run keeps before it cuts to the last {@link EXTENSION_BUILD_OUTPUT_LINES} lines. */
export const EXTENSION_BUILD_OUTPUT_TAIL_CHARS = 65_536

/** How many tracked files a `wxt-build` run hashes at the same time. */
export const EXTENSION_BUILD_HASH_CONCURRENCY = 32

/** How long the private folder of a library run is waited for when its removal follows a failure or a stop; past it the removal continues in the background and reads `pending` (API 1.33). */
export const LIBRARY_CLEANUP_BOUND_MS = 10_000

/** The most bytes a library tarball may unpack to; a larger tarball is a `pack-error` with step `unpack` (API 1.33). */
export const LIBRARY_UNPACK_LIMIT_BYTES = 1024 * 1024 * 1024

/** The most entries a library tarball may hold; more is a `pack-error` with step `unpack` (API 1.33). */
export const LIBRARY_UNPACK_ENTRY_LIMIT_COUNT = 100_000

/** The most bytes of the observation file a library run reads; a larger file reads `incomplete` (API 1.33). */
export const LIBRARY_OBSERVATION_LIMIT_BYTES = 16 * 1024 * 1024

/** The most bytes of a react-scripts library run's compilation report that Codebook reads; a larger report reads `unreadable` (Cycle 0097). */
export const REACT_SCRIPTS_LIBRARY_REPORT_LIMIT_BYTES = 32 * 1024 * 1024

/** The most bytes one line of a react-scripts library run's compilation report may have; the generated preload writes a `truncated` line instead of a longer one, and the reader treats a longer line as `unreadable`. */
export const REACT_SCRIPTS_LIBRARY_REPORT_LINE_LIMIT_BYTES = 1024 * 1024

/** How long the run waits at its end for a trailing, still unterminated line of a react-scripts library run's compilation report before it judges the scripts it has (Cycle 0097). */
export const REACT_SCRIPTS_LIBRARY_REPORT_SETTLE_MS = 2000

/** The file names of a react-scripts library run's private folder: the generated preload, the compilation report it appends to, and the folder its caches go to (Cycle 0097). */
export const REACT_SCRIPTS_LIBRARY_PRELOAD_FILE_NAME = 'preload.cjs'
export const REACT_SCRIPTS_LIBRARY_REPORT_FILE_NAME = 'report.jsonl'
export const REACT_SCRIPTS_LIBRARY_CACHE_FOLDER_NAME = 'cache'

/** The webpack compilers a Next library run must see wrapped by the preload before its first request (Cycle 0098 D20). */
export const NEXT_LIBRARY_COMPILERS = [
  'client',
  'server',
  'edge-server',
] as const

/** How long a Next library run waits, after the server started, for the preload's `wrapped` line of every compiler (Cycle 0098 E1 addendum: the lines exist 0.76 s after Ready). */
export const NEXT_LIBRARY_WRAPPED_WAIT_MS = 5000

/** How often that wait looks at the report again. */
export const NEXT_LIBRARY_WRAPPED_POLL_MS = 50

/** How long the react-scripts library route waits after the first compile for the preload's compilation line before it refuses (the line is written at `emit`, so it normally exists already). */
export const REACT_SCRIPTS_LIBRARY_REDIRECT_WAIT_MS = 5000

/** The pause between two reads of the report while waiting for that line. */
export const REACT_SCRIPTS_LIBRARY_REDIRECT_POLL_MS = 50

/** The most project sources a `STOP_FILE_NOT_LOADED` refusal of a `wxt-build` run lists in `details.contextSources`. */
export const EXTENSION_CONTEXT_SOURCES_LIMIT = 20

/** The file names that make a folder a WXT project, in the order `codebook_status` looks for them. */
export const WXT_CONFIG_FILE_NAMES = [
  'wxt.config.ts',
  'wxt.config.mts',
  'wxt.config.js',
  'wxt.config.mjs',
] as const

/** Legacy single Expo SDK major kept for older readers of `details.supportedMajor`; authoritative multi-major list is {@link EXPO_WEB_SUPPORTED_MAJORS}. */
export const EXPO_WEB_SUPPORTED_MAJOR = 57

/** The Expo SDK majors the `expo-web-dev` adapter supports, judged from the installed `expo` package: each one paused a small app at the declared line with its real values. */
export const EXPO_WEB_SUPPORTED_MAJORS = [
  51, 52, 53, 54, 55, 56, 57, 58, 59,
] as const

/** Why another SDK is refused, as the refusal and the help say it. SDK 50 maps a line to one two lines above it; SDK 49 gives its bundle another address than the page asks for. */
export const EXPO_WEB_OTHER_MAJORS_REASON =
  'up to SDK 50 the source map or the address that comes with the web bundle does not fit the code the page runs, so a stop would pause on another line or never; a newer SDK than these has not been tried with Codebook'

/**
 * The selection rule for an Expo web question, shared word for word by the repository-browser help (`expoWebQuickStart`); the bundled skill paraphrases it and a test pins the key phrases.
 *
 * Why it exists: a hoisted `node_modules/expo` at the root makes the root look usable although the question is about an app below it, so the chat must choose the app the question is about, never "the one that is ready". The twin of {@link REACT_SCRIPTS_APP_SELECTION_RULE}.
 */
export const EXPO_WEB_APP_SELECTION_RULE =
  "Choose the Expo app the question is about: the repository root only when the expo-web-dev readiness reports rootIsApp true (the root package.json declares expo), otherwise the packages entry the question is about, started only when that entry is ready, in a version 3 configuration that declares its packageRoot (API 1.30 or later); a node_modules/expo at the root alone (a hoisted install) never makes the root the choice. When the app the question names is not listed (the list ends at a limit and a depth), declare packageRoot from the repository's files; the start checks it."

/** The MCP API that first pauses a stop in a Pages API route (Cycle 0088): the help, the migration table and the bundled skill name it as the minimum. */
export const API_ROUTE_MINIMUM_API = '1.29'

/** The Codebook version that first serves a Next app below the repository root (API 1.18, skill 1.0.67). */
export const NEXT_PACKAGE_ROOT_MINIMUM_EXTENSION = '0.2.75.0'
/** The API that first accepts `packageRoot` in a version 3 `next-dev-webpack` configuration. */
export const NEXT_PACKAGE_ROOT_MINIMUM_API = '1.18'

/** The Codebook version that first runs a Vite app below the repository root (API 1.20, skill 1.0.69). */
export const VITE_PACKAGE_ROOT_MINIMUM_EXTENSION = '0.2.78.0'
/** The API that first accepts `packageRoot` in a version 3 `vite-dev` configuration. */
export const VITE_PACKAGE_ROOT_MINIMUM_API = '1.20'

/** The API that first accepts a browser stop in a workspace library under a nested `vite-dev` run (skill 1.0.70). */
export const VITE_LIBRARY_STOP_MINIMUM_API = '1.21'

/**
 * The selection rule for a Vite question, shared word for word by the repository-browser help (`startHere`, `vitePackageRoot`) and the MCP initial instructions; the bundled skill paraphrases it for every app kind and a test pins the paraphrase.
 *
 * Why it exists: a hoisted `node_modules/vite` or `node_modules/vite-plus` at the root makes the root look usable although the question is about an app below it, so the chat must choose the app the question is about, never "the one that is ready".
 */
export const VITE_APP_SELECTION_RULE =
  "Choose the Vite app the question is about: the repository root only when the vite-dev readiness reports rootIsApp true (the root package.json declares vite and holds an index.html or an accepted dev script, or declares vite-plus and holds both an index.html and a Vite/vp dev script), otherwise the packages entry the question is about, started only when that entry is ready, in a version 3 configuration that declares its packageRoot (API 1.20 or later); a node_modules/vite or node_modules/vite-plus at the root alone (a hoisted install) never makes the root the choice. When the app the question names is not listed (the list ends at a limit and a depth), declare packageRoot from the repository's files; the start checks it. " +
  DEV_SERVER_READY_EXCEPTION

/** The API that first serves the `node-script` profile (skill 1.0.75). */
export const NODE_SCRIPT_MINIMUM_API = '1.26'
/** The API that first accepts `library.packageRoot` in a `node-script` configuration (skill 1.0.82). */
export const NODE_SCRIPT_LIBRARY_MINIMUM_API = '1.33'
/** The API that first accepts `library.packageRoot` in a nested version 3 `vite-dev` configuration. */
export const VITE_LIBRARY_MINIMUM_API = '1.34'
/** The first extension version that offers the node-script profile, for the profile entry of `codebook_status` (API 1.26, skill 1.0.75). */
export const NODE_SCRIPT_MINIMUM_EXTENSION_VERSION = '0.2.84'

/** The API that first accepts the `react-scripts-dev` adapter in a version 3 configuration (skill 1.0.74). */
export const REACT_SCRIPTS_MINIMUM_API = '1.25'
/** The API that first accepts `library.packageRoot` in a nested version 3 `react-scripts-dev` configuration. */
export const REACT_SCRIPTS_LIBRARY_MINIMUM_API = '1.35'

/** The API that first accepts the `static-page` adapter in a version 3 configuration (skill 1.0.85), with or without `library`. */
export const STATIC_PAGE_MINIMUM_API = '1.42'

/** The API that first accepts `library.packageRoot` in a nested version 3 `next-dev-webpack` configuration. */
export const NEXT_LIBRARY_MINIMUM_API = '1.36'

/**
 * The selection rule for a react-scripts (Create React App) question, shared word for word by the repository-browser help (`startHere`, `reactScriptsQuickStart`) and the MCP initial instructions; the bundled skill paraphrases it (root only with `rootIsApp`, else the ready `packages` entry with its `packageRoot`, a hoisted install never the root, a truncated list declared from the repository's files) and a test pins those key phrases in the skill.
 *
 * Why it exists: a hoisted `node_modules/react-scripts` at the root makes the root look usable although the question is about an app below it, so the chat must choose the app the question is about, never "the one that is ready". The twin of {@link VITE_APP_SELECTION_RULE}.
 */
export const REACT_SCRIPTS_APP_SELECTION_RULE =
  "Choose the react-scripts app the question is about: the repository root only when the react-scripts-dev readiness reports rootIsApp true (the root package.json declares react-scripts), otherwise the packages entry the question is about, started only when that entry is ready, in a version 3 configuration that declares its packageRoot (API 1.25 or later); a node_modules/react-scripts at the root alone (a hoisted install) never makes the root the choice. When the app the question names is not listed (the list ends at a limit and a depth), declare packageRoot from the repository's files; the start checks it. " +
  DEV_SERVER_READY_EXCEPTION

/**
 * The one sentence that states what running a Next app below the repository root covers and what it does not.
 *
 * Defined once: `codebook://help/repository-browser` serves it as `nextPackageRoot.envelope`, `extension/README.md` repeats it word for word, the CHANGELOG entry of the release repeats it, and a docs test holds help and README equal to this constant.
 */
export const NEXT_PACKAGE_ROOT_ENVELOPE_SENTENCE =
  "A Next app in a folder below the repository root runs from the repository root, not from the app's folder: its own code is runnable and learnable when Next resolves inside the repository and every stop lies in the app's own files, a server stop, and since API 1.22 a browser stop of a Pages app, in a workspace library the app reaches through links inside the repository (directly or through other workspace libraries) pauses when the library's build carries source maps with its checked-out source, any other stop outside the app's folder is refused before anything starts, and no saved sign-in session is used below the root, so an app that needs a sign-in cannot run there yet."

/**
 * The selection rule for a Next question, shared word for word by the repository-browser help (`startHere`, `nextQuickStart.callOrder`, `nextPackageRoot`) and the MCP initial instructions; the bundled skill paraphrases it and a test pins the paraphrase.
 *
 * Why it exists: a hoisted `node_modules/next` at the root makes the root look usable although the question is about an app below it, so the chat must choose the app the question is about, never "the one that is ready".
 */
export const NEXT_APP_SELECTION_RULE =
  "Choose the Next app the question is about: the repository root only when the next-dev-webpack readiness reports rootIsApp true (the root package.json names next and the root has a route folder), otherwise the packages entry the question is about, started only when that entry is ready, in a version 3 configuration that declares its packageRoot (API 1.18 or later); a node_modules/next at the root alone (a hoisted install) never makes the root the choice. When the app the question names is not listed (the list ends at a limit and a depth), declare packageRoot from the repository's files; the start checks it."
export const EXTENSION_VERSION = '0.2.217'
export const CONFIGURED_MINIMUM_EXTENSION_VERSION = '0.2.0'
export const NODE_TEST_MINIMUM_EXTENSION_VERSION = '0.2.12'
export const LOOPBACK_ADDRESS = '127.0.0.1'
/** The most of a `next dev` lock that is read for its server's process: Next writes about 110 bytes of JSON. */
export const NEXT_LOCK_LIMIT_BYTES = 4_096
/** The Node option that makes `localhost` resolve to IPv4 first, so that a development server told to listen on `localhost` listens on 127.0.0.1, the address of the owned origin. Without it the listener is `[::1]` and 127.0.0.1 does not answer (measured with Metro of Expo 57 and with Next 16 on Node 24). */
export const IPV4_FIRST_NODE_OPTION = '--dns-result-order=ipv4first'
export const DYNAMIC_PORT = 0
export const TOKEN_BYTES = 32
export const PRIVATE_DIRECTORY_MODE = 0o700
export const PRIVATE_FILE_MODE = 0o600
/**
 * The text of the module a debugged Next launch imports first ({@link NEXT_DEBUG_IMPORT_URL}). In every process that loads it, it turns V8's baseline compiler off ({@link V8_BASELINE_TIER_OFF_FLAG}). In the main thread of Next's server process, told by its entry script (`next/dist/server/lib/start-server`), it opens the inspector on a free loopback port, then erases its own `--import` from `process.env.NODE_OPTIONS` and from `process.execArgv`: every form Node reads (`--import=<url>`, `--import <url>`, the URL quoted or not) whose URL is exactly its own (`import.meta.url`); `NODE_OPTIONS` left with nothing else is removed.
 * Why the module opens the inspector: `next dev` has an `--inspect` option since 16.1 only, and passing Node's own `--inspect` to the CLI makes it choose the server's port as its own plus one, which can be taken. Every version forks the server with the CLI's Node options, so the module reaches the server in each of them.
 * Why only there: the CLI passes the module on to every server it forks, a restart included; the server erases it before Next or the application reads `NODE_OPTIONS`, so no program the server starts inherits it. A CommonJS program that inherited it would start through Node's asynchronous ESM start, where a promise callback runs before a top-level `process.nextTick`.
 * The URL is escaped character by character into the pattern: in a pattern without the `u` flag, a backslash before any character other than a letter or digit stands for that character.
 */
const NEXT_DEBUG_MODULE = [
  'import{setFlagsFromString}from"node:v8";',
  'import{open,url}from"node:inspector";',
  'import{isMainThread}from"node:worker_threads";',
  `setFlagsFromString(${JSON.stringify(V8_BASELINE_TIER_OFF_FLAG)});`,
  String.raw`if(isMainThread&&/[\\/]next[\\/]dist[\\/]server[\\/]lib[\\/]start-server(\.js)?$/.test(process.argv[1]??"")){`,
  `if(url()===undefined)open(0,${JSON.stringify(LOOPBACK_ADDRESS)});`,
  'const own=import.meta.url;',
  String.raw`const ownOption=new RegExp("(?<=^|\\s)--import(?:=|\\s+)(\"?)"+own.replace(/\W/g,"\\$&")+"\\1(?:\\s+|$)","g");`,
  'const options=process.env.NODE_OPTIONS;',
  'const kept=options?.replace(ownOption,"");',
  'if(kept!==options){',
  'if(kept.trim()==="")delete process.env.NODE_OPTIONS;',
  'else process.env.NODE_OPTIONS=kept.trim()',
  '}',
  'const argv=process.execArgv;',
  'for(let index=argv.length-1;index>=0;index-=1){',
  'if(argv[index]==="--import="+own)argv.splice(index,1);',
  'else if(argv[index]===own&&argv[index-1]==="--import"){argv.splice(index-1,2);index-=1}',
  '}',
  '}',
].join('')
/**
 * The module a debugged Next launch imports first (`node --import <this> …`, {@link nextLaunchArguments}): {@link NEXT_DEBUG_MODULE}, which opens the server's inspector and turns V8's baseline compiler off before any application code runs, so a stop inside a callback pauses. A launch nobody debugs has none. A node or tsx launch requires its switch as a file instead ({@link BASELINE_TIER_OFF_PRELOAD}), because an `--import` would move a plain CommonJS entry onto Node's asynchronous ESM start.
 * Why a `data:` URL: it needs no file, so nothing is written and no private path enters the journal or `NODE_OPTIONS`. Why `--import` and not `--require`: Next joins repeated `--require` options into one path for its forked server, so a second one beside a library or identity preload would stop the server from starting, while `--import` beside one `--require` is kept.
 * Why every character of the module is percent-encoded, `!`, `'`, `(`, `)` and `*` included, which `encodeURIComponent` leaves: Next hands the option to its forked server in `NODE_OPTIONS`, and a learner's tool may join `process.execArgv` into one shell line. After `data:text/javascript,` the URL then holds only letters, digits, `%`, `-`, `_`, `.` and `~`: no space, quote, parenthesis, semicolon or other character a shell reads. A `;base64` URL would not do, because its `;` ends a shell command.
 * Every run's Node is 24 or later ({@link MIN_NODE_MAJOR_VERSION}), where `--import` takes a `data:` URL.
 */
export const NEXT_DEBUG_IMPORT_URL = `data:text/javascript,${encodeURIComponent(
  NEXT_DEBUG_MODULE,
).replace(
  /[!'()*]/g,
  // The five characters `encodeURIComponent` keeps are written as `%XX` too.
  (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
)}`
/** How long one macOS read or removal of the access control entries of a private folder of Codebook or its files (`/bin/ls -lde`, `/bin/chmod -h -N`) may run before it is ended and the folder is refused: a local folder answers in milliseconds, so the bound only ends a program that hangs, and stays far above the start of a program on a loaded machine. */
export const ACCESS_CONTROL_QUERY_TIMEOUT_MS = 10_000
/** The most bytes one such read or removal may print; a folder and two files print a few hundred, so a longer answer is no answer. */
export const ACCESS_CONTROL_QUERY_MAX_BYTES = 65_536
/** Where a Linux kernel publishes the random identity of its current boot; other systems have no such file. */
export const KERNEL_BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'
/** How far the boot time a storage owner recorded may lie before this boot's and still be the same boot. Each is the wall clock minus the uptime, so a clock correction moves it by seconds, while a restart moves it by at least the earlier session's length. */
export const STORAGE_OWNER_BOOT_TIME_TOLERANCE_MS = 60_000
/** The largest id a process can have on any system this extension runs on: a process id is a signed 32-bit integer on Linux and macOS (whose own limits are 4194304 and 99998), a Windows id stays far below it, and the system's probe takes no larger number. A recorded id above it names no process ({@link isProcessGone}). */
export const LARGEST_PROCESS_ID = 2 ** 31 - 1
/** How long the query for one process's start (`ps` on macOS, PowerShell on Windows) may run before it is ended and the start counts as unreadable. */
export const PROCESS_START_QUERY_TIMEOUT_MS = 3_000
/** How long that query may run for a program the run itself has just started. A Laravel page's server whose start is unknown is not used, which ends the run, and a PHP test whose start is unknown is never ended after a killed editor. On a Mac at full load `ps` answered after more than 3 s (2026-12-28), so the query gets 15 s, well inside the 60 s of {@link LARAVEL_READY_TIMEOUT_MS} in which the application has to answer; a stopped run ends it early. */
export const STARTED_PROGRAM_START_QUERY_TIMEOUT_MS = 15_000
/** The most bytes the query for one process's start may print; a longer answer is no start. */
export const PROCESS_START_QUERY_MAX_BYTES = 1_024
/** How long one query of a port's listening sockets (`lsof` or `ss`) may run before it is ended and the port's owner counts as unknown. */
export const LISTENER_QUERY_TIMEOUT_MS = 3_000
/** The most bytes one query of a port's listening sockets may print; a longer answer leaves the port's owner unknown. */
export const LISTENER_QUERY_MAX_BYTES = 1_048_576
/** How far apart, in 100 ns ticks, a creation time the Windows process table names (Win32_Process CreationDate, to the microsecond) and a recorded start (to the 100 ns) may lie and still name one process: less than a microsecond ({@link readProcessStart}). */
export const WINDOWS_PROCESS_TABLE_PRECISION_TICKS = 10
/** How long a failed read of this process's own start is kept before the start is read again. */
export const PROCESS_START_RETRY_AFTER_FAILURE_MS = 60_000
/** The longest text `ps -o lstart=` may answer and still be taken for a process's start ("Mon Oct  5 09:12:33 2026" has 24 characters). */
export const PROCESS_START_PS_TEXT_MAX_LENGTH = 64
/** Where the start time (field 22 of `/proc/<pid>/stat`) is among the values that follow the command name's closing parenthesis; the first of them is field 3. */
export const LINUX_STAT_START_TIME_INDEX = 19
/** The form of a process start on each system where one can be read, which is the text before its first colon ({@link readProcessStart}): clock ticks on Linux, the text of `ps` on macOS, a UTC time on Windows. On Linux the form also names the pid namespace, as `linux@<number>` ({@link processStartFormHere}). Two starts of different forms were read in two spaces of process ids and are never compared, and for a record in a project folder neither are two Linux starts that name no pid namespace ({@link canJudgeOwnerHere}). */
export const PROCESS_START_FORMS = {
  linux: 'linux',
  darwin: 'ps',
  win32: 'win',
} as const satisfies Partial<Record<NodeJS.Platform, string>>
/** What stands between the system and the pid namespace in the form of a Linux process start: `linux@4026531836`. */
export const PROCESS_START_NAMESPACE_MARK = '@'
/** Where Linux names the pid namespace of the reading process, as a link to `pid:[<number>]`. A process id means a process only inside one pid namespace ({@link processStartFormHere}). */
export const LINUX_PID_NAMESPACE_PATH = '/proc/self/ns/pid'
/** How many hex characters of a SHA-256 name a machine in a storage owner record ({@link deriveMachineKeys}). */
export const MACHINE_KEY_HEX_LENGTH = 16
/** How long an empty lock file or an empty prepared takeover claim must have stayed empty before it counts as left by a killed window; a running window is in that state for an instant. */
export const STORAGE_LOCK_UNWRITTEN_GRACE_MS = 10_000
/** How often the release of this window's storage lock reads and removes the lock before it leaves the lock in place ({@link withStorageLock}); on Windows a scanner or an indexer can hold the file for a moment, so its read or its removal fails. A release that still fails is not thrown: the write's result stands, and the lock is taken back by this window's timer ({@link STORAGE_LOCK_TAKE_BACK_DELAY_MS}) or by its next hold of that folder. */
export const STORAGE_LOCK_RELEASE_ATTEMPTS = 20
/** How long the release of this window's storage lock waits between two attempts; with {@link STORAGE_LOCK_RELEASE_ATTEMPTS} about half a second. */
export const STORAGE_LOCK_RELEASE_RETRY_DELAY_MS = 25
/** How long a window waits after its release left the storage lock in place (the system refused to read or remove it) before it takes the lock back without a further write ({@link withStorageLock}); a scanner or an indexer on Windows usually lets go within seconds. */
export const STORAGE_LOCK_TAKE_BACK_DELAY_MS = 5_000
/** How many times a window takes back a lock its release left in place, {@link STORAGE_LOCK_TAKE_BACK_DELAY_MS} apart, before it leaves the lock to its next write of that folder; with the delay about a minute. */
export const STORAGE_LOCK_TAKE_BACK_ATTEMPTS = 12
/** What an editor that runs without its telemetry service answers as `vscode.env.machineId` on every computer; it identifies none. */
export const EDITOR_MACHINE_ID_PLACEHOLDER = 'someValue.machineId'
export const CURSOR_MCP_CATALOG_REFRESH_STEP_MS = 1
export const CURSOR_MCP_CATALOG_RECEIPT_LIMIT_BYTES = 16_384
/** How often a setup or a removal of the Cursor MCP catalog asks for the catalog's storage lock again while another window holds it, before it reports the lock; with pauses of {@link CURSOR_MCP_CATALOG_LOCK_RETRY_DELAY_MS} and up to {@link CURSOR_MCP_CATALOG_LOCK_RETRY_JITTER_MS} more, one to three seconds (two on average), in which dozens of Cursor windows that restart together take the lock one after the other. */
export const CURSOR_MCP_CATALOG_LOCK_RETRIES = 20
/** The shortest pause before the catalog's storage lock is asked for again. */
export const CURSOR_MCP_CATALOG_LOCK_RETRY_DELAY_MS = 50
/** The bound below which a random draw lengthens each pause before the catalog's lock is asked for again, so that windows that restart together do not ask in step and several of them take the lock between two of their tries. */
export const CURSOR_MCP_CATALOG_LOCK_RETRY_JITTER_MS = 100
/** How long a staged Cursor MCP config (`~/.cursor/.codebook-<uuid>.mcp.json`) that no record names must have stood unchanged before it counts as left by a killed window and is removed; a running window, also one whose catalog has a lock of its own, holds its staged file for an instant. */
export const CURSOR_MCP_STAGED_CONFIG_GRACE_MS = 60_000
export const CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS = 120_000
/** The most bytes of a record the setup of a chat's skill writes and reads. Each reference file adds up to 700 bytes to it: 32 KiB hold fifteen of them also where the home folder's path is close to the longest a system takes. Until Cycle 0211 it was 16 KiB, which seven files passed there; an earlier Codebook therefore refuses such a record, and reads every one of an ordinary home. */
export const CURSOR_SKILL_RECEIPT_LIMIT_BYTES = 32_768
/** The most bytes of one reference file that a reconnect reads when it judges a newer Codebook's skill copy, whatever size limit that copy's receipt records (`isRecordedReferenceUnusable` in `cursorSkillDeployment.ts` reads up to the smaller of the two): a damaged receipt cannot make a reconnect hold a huge file in memory. The cap bounds the read only: a reference larger than it but within the receipt's limit is not read, and the reconnect cannot tell, so it keeps the newer copy. 1 MiB: no bound in the code fits better, since this version's own limit (46,080 bytes, `SKILL_REFERENCE_MAX_BYTES`) is what a later version may raise, and 1 MiB leaves it more than twenty times that room while a reconnect, which reads one reference at a time, holds at most 1 MiB and one byte of it. */
export const SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES = 1_048_576
/** The largest receipt or pending record of the Devin Desktop MCP entry ({@link writeManagedDevinMcpEntry}) that is written. */
export const DEVIN_MCP_RECORD_LIMIT_BYTES = 16_384
/** The largest Devin Desktop MCP config (`~/.config/devin/mcp_config.json`) that Codebook reads; a larger file is refused before it is read, because a real config of a few servers is a few kilobytes. */
export const DEVIN_MCP_CONFIG_LIMIT_BYTES = 1_048_576
/** How many links, at most, a first setup's put-back of its moved-aside old record makes in all: after a link found `receipt.json` taken and the look found that name empty, it links again until this many links were made ({@link putBackRetiredReceipt}); past this the name keeps changing and both files stay. */
export const DEVIN_RECEIPT_PUT_BACK_ATTEMPTS = 3
/** What a first setup's pending record puts before its entry hash (`entrySha256`), so an older build, which adopts an entry whose hash equals the record's, never adopts a first setup's entry before its receipt exists; the receipt keeps the plain hash ({@link plainEntryHashOf} strips this). */
export const FIRST_SETUP_HASH_PREFIX = 'first-setup:'
/** The largest connection descriptor (`<instanceId>.connection.json`) the Devin Desktop bridge reads; a real one is a few hundred bytes, so a larger file is skipped before it is parsed. */
export const DEVIN_DESCRIPTOR_LIMIT_BYTES = 65_536
/** The least time the Devin Desktop bridge gives one connection attempt, also when the 15 s selection window has nearly passed: a server that needs a moment to answer still connects, so the bridge's total time can exceed that window by this floor. */
export const DEVIN_CONNECT_FLOOR_MS = 3_000
/** The longest one lookup of the Devin Desktop bridge's own working folder is waited for in one poll, so a hanging lookup cannot spend the whole startup window; a lookup that timed out is asked again at a later poll. */
export const DEVIN_BRIDGE_CWD_LOOKUP_MS = 1_000
/** The longest one scan of the agent folder waits for descriptor reads and judgements before the next poll lists the folder again, so a stalled read or lookup never holds a healthy older match or a descriptor written meanwhile until the startup deadline. */
export const DEVIN_BRIDGE_SCAN_WAIT_MS = 1_000
/** How long the Devin Desktop bridge entry waits for its refusal line to be written before it ends the process anyway, so a full stderr pipe cannot keep a refused bridge alive. */
export const DEVIN_BRIDGE_REFUSAL_EXIT_MS = 1_000
/** The URI scheme Antigravity IDE registers (`vscode.env.uriScheme`, read in a live window of version 2.10.0, Issue 412 experiment E1); its application name, "Antigravity IDE", is not what tells it apart. */
export const ANTIGRAVITY_URI_SCHEME = 'antigravity-ide'
/** The second argument of the stdio entry Antigravity's setup hands out; the bridge of the Claude Code extension reads it to word its refusals for Antigravity and to take the window's folder from its own working folder (Issue 412). */
export const ANTIGRAVITY_BRIDGE_ARGUMENT = 'antigravity'
/** The last argument of the stdio definition VS Code gets ({@link vscodeBridgeLaunch}): the bridge entry reads it to word its refusals for VS Code and to follow a switched bearer token. */
export const VSCODE_BRIDGE_ARGUMENT = 'vscode'
/** The longest the VS Code bridge gives its first connection: the read of the window's descriptor and the MCP handshake together. */
export const VSCODE_BRIDGE_CONNECT_TIMEOUT_MS = 10_000
/** The MCP configuration file of Antigravity's App, CLI and IDE as every sentence names it; the home folder's `~` is the learner's own. Codebook only reads it. */
export const ANTIGRAVITY_MCP_CONFIG_LABEL = '~/.gemini/config/mcp_config.json'
/** The command that removes the `codebook` entry from that file, by the editor's own program (it is not on PATH); Codebook never runs it, the removal's sentence names it for the learner. */
export const ANTIGRAVITY_MCP_REMOVE_COMMAND =
  '~/.gemini/bin/agy mcp remove codebook'
/** The largest `mcp_config.json` the Antigravity setup reads to look for its `codebook` entry; a larger file is no answer and the setup refuses it. 1 MiB: the file holds a few server entries. */
export const ANTIGRAVITY_MCP_CONFIG_LIMIT_BYTES = 1_048_576
/** The Marketplace id of the Claude Code extension; its presence in a window is what offers the Claude Code setup. */
export const CLAUDE_CODE_EXTENSION_ID = 'anthropic.claude-code'
/** The name of the MCP entry Codebook adds to Claude Code's user scope, and so the prefix of its tools (`mcp__codebook__…`). */
export const CLAUDE_MCP_SERVER_NAME = 'codebook'
/** How long the Claude Code bridge waits for a live descriptor of its window, so a Claude session that starts while Codebook's server is still starting connects once it is up. */
export const CLAUDE_BRIDGE_SELECT_TIMEOUT_MS = 15_000
/** The longest the Claude Code bridge gives the connection to the selected instance (the read of its descriptor and the MCP handshake together). */
export const CLAUDE_BRIDGE_CONNECT_TIMEOUT_MS = 10_000
/** The longest the Claude Code bridge waits for the process listing that names the parent of its own parent, the window's extension host. */
export const CLAUDE_PARENT_PID_TIMEOUT_MS = 3_000
/** The longest one `claude mcp` command (`add`, `remove`) may run before the setup treats it as failed. */
export const CLAUDE_CLI_TIMEOUT_MS = 30_000
/** The environment variable every `claude mcp` command of the setup carries: Claude Code can start an entry's server as a health check, and a bridge that sees this variable ends at once, because the check is no chat session and names no window. Codebook reads the entry from Claude Code's configuration file and runs no `claude mcp get` or `claude mcp list`, which both start the server. */
export const CLAUDE_SETUP_CHECK_ENV = 'CODEBOOK_CLAUDE_SETUP_CHECK'
/** The variable that names how a Claude Code session was started, which its MCP servers get too: `claude-vscode` from the VS Code extension, `cli` from `claude` in a terminal (read in Claude Code 2.1.358 and its extension; Claude Code does not document it, so another value or none changes nothing). */
export const CLAUDE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT'
/** The value of {@link CLAUDE_ENTRYPOINT_ENV} for a session that `claude` started in a terminal. */
export const CLAUDE_TERMINAL_ENTRYPOINT = 'cli'
/** The largest `.mcp.json` that the Claude Code setup reads to find a `codebook` server declared there, in an opened project (a larger file is skipped unread: it declares nothing) and in the home folder (a larger file is no answer, so the setup and the removal refuse); a real one holds a few servers. */
export const CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES = 1_048_576
/** The largest managed file of an organization (`managed-mcp.json`, `managed-settings.json`, a file of `managed-settings.d`) that the Claude Code setup reads to find a `codebook` server the organization provides; a larger file is no answer, so the setup and the removal refuse. A real one holds a policy of a few kilobytes. */
export const CLAUDE_MANAGED_FILE_MAX_BYTES = 1_048_576
/** The largest configuration file of Claude Code (`.claude.json` in the home folder or in `CLAUDE_CONFIG_DIR`, or the older `.config.json` in `.claude` or in `CLAUDE_CONFIG_DIR`, which Claude Code uses in its place when it exists) that the Claude Code setup reads to find the `codebook` entry, after it follows a link at the path; a larger file is no answer. 64 MiB, because Claude Code keeps per-project history in this file, which grows far past the few kilobytes of its server entries. */
export const CLAUDE_USER_CONFIG_MAX_BYTES = 67_108_864
/** The most links Codebook follows, one after the other, from a Claude Code configuration file that does not exist yet (a dotfiles link to a file that Claude Code has not created) to the path where Claude Code will create it; a longer chain, or a loop, ends at the last path reached. 40 is the number of links Linux follows in one path resolution. */
export const CLAUDE_CONFIG_LINK_HOPS_MAX = 40
/** How many more times the bounded read of a file of another program (`readLinkedFileWithinLimit`) repeats the whole read when only its re-check found that the path leads to another file by then. Claude Code replaces `.claude.json` by a rename at every write, so a benign write between the read and the re-check reads as a change, and a second read sees the new file; a file that still changes after this many repeats is refused as `changed`. */
export const LINKED_FILE_REREAD_ATTEMPTS_MAX = 2
/**
 * What the learner reads when a `managed-mcp.json` of an organization stands and declares no `codebook` server: with that file, Claude Code loads only the servers it defines (plus `managedMcpServers`), so no entry in the user scope, Codebook's included, ever loads.
 * Called by the Claude Code setup (`ensureClaudeMcpEntry`) instead of reporting an entry ready or adding one; the removal never shows it, because taking away an entry that never loads is harmless (Claude Code's "Exclusive control with managed-mcp.json", https://code.claude.com/docs/en/managed-mcp).
 * @param managedFilePath - The `managed-mcp.json` as Codebook found it.
 * @returns The refusal sentence, which names that file and the one way out.
 * @example claudeManagedExclusiveSentence('/etc/claude-code/managed-mcp.json') // => "Your organization's managed-mcp.json at /etc/claude-code/managed-mcp.json controls which MCP servers Claude Code loads, so a codebook entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file."
 */
export const claudeManagedExclusiveSentence = (
  managedFilePath: string,
): string =>
  `Your organization's managed-mcp.json at ${managedFilePath} controls which MCP servers Claude Code loads, so a ${CLAUDE_MCP_SERVER_NAME} entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file.`
/** The largest record of the entry Codebook added to Claude Code (`claude-mcp/entry.json`: one command and its arguments) that is read; a larger file is no record, because the one Codebook writes is a few hundred bytes. The launcher reads its pointer (`claude-mcp/current.json`: one path) within the same bound. */
export const CLAUDE_MCP_RECORD_LIMIT_BYTES = 16_384
/** How long a launcher that waits (Antigravity's) keeps reading its pointer while the pointer names a bridge file that is gone, or the bridge file it found is gone before it loaded it, before it says Codebook is gone: Antigravity starts the configured server at window load, which can come before the window's Codebook has pointed the launcher at the installation an update put in place of the removed one. */
export const LAUNCHER_POINTER_WAIT_MS = 10_000
/** How often that launcher reads its pointer again during {@link LAUNCHER_POINTER_WAIT_MS}. */
export const LAUNCHER_POINTER_POLL_MS = 250
/** The Marketplace id of the Codex extension; its presence in a VS Code window is what offers the Codex setup. */
export const CODEX_EXTENSION_ID = 'openai.chatgpt'
/** How Codebook's skill is called in a Codex chat; `/codebook` is no command there. */
export const CODEX_SKILL_COMMAND = '$codebook'
/** The last argument of the stdio entry in Codex's `config.toml`: the bridge reads it to word its refusals for Codex and to take the chat's folder from its own working folder. Codex passes its servers no variable that names the chat's origin or project (`rmcp-client/src/utils.rs` of `rust-v0.180.0-alpha.5.1`). */
export const CODEX_BRIDGE_ARGUMENT = 'codex'
/** How long the bridge looks for the window of a chat of the Codex extension. Codex gives a server 30 seconds to start, 10 by its documentation, and starts the process again after 15 seconds without an answer to its first request; this wait leaves the connection after it the rest of that time. */
export const CODEX_BRIDGE_SELECT_TIMEOUT_MS = 8_000
/** How long the bridge looks for a window when another program than the Codex extension started it (the Codex CLI, the ChatGPT desktop app): one look and no wait, because such a session mostly has none, and Codex holds its first message until the bridge answers. */
export const CODEX_OUTSIDE_SELECT_TIMEOUT_MS = 0
/** How long the bridge of a Codex chat that found no window for its folder looks whether its window has another folder open, to say so; it follows {@link CODEX_BRIDGE_SELECT_TIMEOUT_MS} and stays within Codex's 15 seconds. */
export const CODEX_OTHER_FOLDER_LOOK_MS = 1_000
/** The longest one command of Codex's own program (`--version`, `mcp add`, `mcp get`, `mcp remove`) may run before the setup treats it as failed. */
export const CODEX_CLI_TIMEOUT_MS = 30_000
/** The largest `config.toml` of Codex that the setup and the removal read to look for the `codebook` server; a larger file is no answer. 4 MiB: Codex keeps settings, servers and one short entry for each trusted project there. */
export const CODEX_CONFIG_MAX_BYTES = 4_194_304
/** The largest record of the entries Codebook added to Codex (`codex-mcp/entry.json`) that is read. It holds one entry for each `CODEX_HOME` the learner ever used, a few hundred bytes each and a few thousand with permissions, so 1 MiB is out of reach for what Codebook writes; a record that Codebook could not read back would count as none, and the entries in the other files would stay for good. */
export const CODEX_MCP_RECORD_LIMIT_BYTES = 1_048_576
/** The capability by which a server tells Codex whether its list of tools may be handed to later chats; without it Codex keeps the list for 30 minutes (`codex-mcp/src/tool_catalog_cache.rs`). */
export const CODEX_TOOL_CACHE_CAPABILITY = 'codex/tool-catalog-cache'
/** Longest wait for the receipts check the Devin Desktop bridge runs before it opens a new upstream session after the first one expired. */
export const DEVIN_BRIDGE_RECONNECT_CHECK_MS = 3_000
/** How many receipts checks of one bridge may hang past their deadline at once; each check starts three file reads (the descriptor and the two receipts), so one hanging check holds three of libuv's four pool threads. While one hangs, a reconnect request fails at once without starting any read. */
export const DEVIN_BRIDGE_RECONNECT_CHECKS_HANGING_MAX = 1
/** Longest wait for the receipts check a Devin Desktop setup runs on the descriptor it marked, before it reports success; a check that has not answered by then counts as no answer, so a hanging receipt read takes the setup back instead of holding it (and a removal queued behind it) forever. */
export const DEVIN_SETUP_FINAL_CHECK_MS = 3_000
/** Most descriptor files the Devin Desktop bridge reads at once, so a folder of many never exhausts the process's file descriptors. */
export const DEVIN_BRIDGE_DESCRIPTOR_READS_MAX = 16
/** How many times the bridge opens a descriptor again after the process ran out of file descriptors. */
export const DEVIN_BRIDGE_DESCRIPTOR_READ_RETRIES_MAX = 20
/** How long the bridge waits before it opens a descriptor again after the process ran out of file descriptors. */
export const DEVIN_BRIDGE_DESCRIPTOR_READ_RETRY_MS = 50
/** The most working-folder lookups of the Devin Desktop bridge that may be unanswered at once, so a hung mount holds at most two of libuv's four pool threads. */
export const DEVIN_BRIDGE_CWD_LOOKUPS_PENDING_MAX = 2

/** The request header the Devin Desktop bridge sends on every request, so the server can refuse its requests while this window's AI chat setup is taken back (Cycle 0144 task 4); Cursor's bridge sends none. */
export const DEVIN_BRIDGE_HEADER_NAME = 'x-codebook-bridge'

/** The value of {@link DEVIN_BRIDGE_HEADER_NAME} the Devin Desktop bridge sends. */
export const DEVIN_BRIDGE_HEADER_VALUE = 'devin'
/** The longest the bridge waits for a half-open session to be released (a DELETE) after a failed or timed-out connection, before it closes the transport anyway. */
export const CURSOR_MCP_BRIDGE_CLEANUP_TIMEOUT_MS = 1_000
/** The most input Codebook's Cursor and Devin Desktop bridges keep from their client while their first connection to Codebook's server is not up yet (they read it only to see the client end them): at this size they stop reading, keep the chunk that reached it whole, and read on once they serve. An MCP client sends only `initialize`, a few hundred bytes, and pings before it is answered. Past it a bridge no longer sees its client end it, so it ends as stopped once {@link BRIDGE_STARTUP_INPUT_FULL_WAIT_MS} passed without its first connection up. */
export const BRIDGE_STARTUP_INPUT_LIMIT_BYTES = 1_048_576
/** How long a bridge whose startup input reached {@link BRIDGE_STARTUP_INPUT_LIMIT_BYTES} waits for its first connection, from the first time a hold of that input reached it (counted across the Devin Desktop bridge's attempts), before it ends as stopped: past the limit it no longer reads its input, so Node emits no end of it and the bridge cannot see its client close it. Above {@link DEVIN_CONNECT_FLOOR_MS}, far below the SDK's 60 s initialize timeout and undici's 300 s header timeout. */
export const BRIDGE_STARTUP_INPUT_FULL_WAIT_MS = 5_000
/** How often a reconnect checks the shared Cursor skill while another window holds the skill's storage lock, before it reports the lock. */
export const CURSOR_SKILL_RECONNECT_ATTEMPTS = 20
/** How long a reconnect waits before it checks the shared Cursor skill again; with the attempts about two seconds, far above one deployment. */
export const CURSOR_SKILL_RECONNECT_RETRY_DELAY_MS = 100
/** How often a Devin Desktop setup or removal checks the setup lock while another window holds it; with the pause below and its random share, a wait of about ten seconds (seven to fourteen) before the refusal. */
export const DEVIN_SETUP_LOCK_WAIT_ATTEMPTS = 70
/** How long a Devin Desktop setup or removal waits before it checks the setup lock again, before the random share that keeps windows opened together out of step. */
export const DEVIN_SETUP_LOCK_RETRY_DELAY_MS = 100
/** The longest a Devin Desktop setup or removal waits, from its call, until it holds the setup lock, before it refuses with the try-again sentence: above the wait for another window's lock ({@link DEVIN_SETUP_LOCK_WAIT_ATTEMPTS} attempts, at most about 13.8 s), so only an attempt that storage never answers is cut. A lock taken after that runs nothing and is released at once; the setup or removal itself is never cut. */
export const DEVIN_SETUP_LOCK_ACQUIRE_BUDGET_MS = 15_000
/** The longest a Devin Desktop setup or removal waits for its setup lock's release once its steps ended, before it answers with their result and lets the release go on; this window's next hold of the lock still waits for that release. */
export const DEVIN_SETUP_LOCK_RELEASE_MS = 3_000
/** How often the activation refresh of a Devin Desktop window checks the setup lock while another window holds it: with {@link DEVIN_SETUP_LOCK_RETRY_DELAY_MS} and its random share, a wait of about two to four seconds (1.9 to 3.8 s), not the ten of a setup, so the window's server still starts well inside the 15 seconds the Devin bridge waits for its descriptor. */
export const DEVIN_REFRESH_LOCK_WAIT_ATTEMPTS = 20
/** The longest the activation refresh of a Devin Desktop window waits, from its call, until it holds the setup lock: above its wait for another window's lock ({@link DEVIN_REFRESH_LOCK_WAIT_ATTEMPTS}), so a held lock is refused with the held sentence, and, with the server start's receipts read ({@link DEVIN_MARK_READ_RETRY_BUDGET_MS}), well inside the 15 seconds the Devin bridge waits for the window's descriptor. */
export const DEVIN_REFRESH_LOCK_ACQUIRE_BUDGET_MS = 5_000
/** The longest the activation refresh of a Devin Desktop window waits, once it holds the setup lock, for the whole of its work under that lock: its look for an owed take-back (the record's read, and the take-back of the entry it names) and then its rewrite of the entry. This wait, the lock's ({@link DEVIN_REFRESH_LOCK_ACQUIRE_BUDGET_MS}) and the server start's receipts read ({@link DEVIN_MARK_READ_RETRY_BUDGET_MS}) add up to 13 seconds, inside the 15 seconds the Devin bridge waits for the window's descriptor; the refresh's reads outside the lock (the skill check, the Node lookup and the check of the setup records before the server starts) are not bounded by them. Work that outlasts it is never cut and keeps the lock until it ends: a look that has not answered counts as unconfirmed, so nothing is rewritten after it, and a rewrite that has not answered as a refusal, which may still change the entry later; either way the window still reconnects, except that a look that had found the record by then reconnects nothing, because the entry it still takes back is the failed setup's. */
export const DEVIN_REFRESH_UNDER_LOCK_BUDGET_MS = 3_000
/** How long a forward step of a Devin Desktop setup (the skill's deployment, the entry's write, the final skill check), the take-back of a failed setup, or the steps of a removal may wait on storage before the command answers with the step still waiting: the work goes on under the setup lock until storage answers, and the window refuses setup and removal meanwhile. Above a healthy take-back's worst case, the descriptor sync's mark read ({@link DEVIN_MARK_READ_RETRY_BUDGET_MS}) plus milliseconds of writes, so it is an answer deadline, never a cut. */
export const DEVIN_SETUP_ROLLBACK_BUDGET_MS = 10_000
/** How long a Devin Desktop window's server start waits before it reads the setup receipts again after a read that could not look (descriptor exhaustion, `EIO`), so a moment of exhaustion does not leave the descriptor unmarked for the whole run. */
export const DEVIN_MARK_READ_RETRY_DELAY_MS = 500
/** How often a late mark of a Devin Desktop window's descriptor (the server start's or a sync's) checks, without reading storage, whether the setup, take-back or removal of the window it waits for (the one that ran that sync included) has ended before it decides the mark. */
export const DEVIN_LATE_MARK_RUN_CHECK_MS = 500
/** How many of a late mark's fresh reads of the setup receipts may give no answer at all, each only after {@link DEVIN_MARK_READ_RETRY_BUDGET_MS} (a failing disk that answers each read only after that budget), before the late mark ends and leaves the window's descriptor unmarked, as a server start does when no read answered within that budget, unless a setup, take-back or removal of this window runs then, which it waits for first: each such read holds the descriptor queue, which a stop, a setup's mark and a removal's unmark wait behind, for up to that budget. */
export const DEVIN_LATE_MARK_UNANSWERED_READS_MAX = 3
/** How long in all a server start, or the sync of a rollback, keeps asking for an answer of the setup receipts, a read that never returns included, before it publishes the descriptor unmarked. */
export const DEVIN_MARK_READ_RETRY_BUDGET_MS = 5_000
export const BOOK_INPUT_LIMIT_BYTES = 1_048_576
export const HTTP_ENVELOPE_LIMIT_BYTES = 65_536
export const HTTP_BODY_LIMIT_BYTES =
  BOOK_INPUT_LIMIT_BYTES + HTTP_ENVELOPE_LIMIT_BYTES
export const HTTP_HEADER_LIMIT_BYTES = 8_192
export const HTTP_READ_TIMEOUT_MS = 5_000
export const MAX_IN_FLIGHT_REQUESTS = 32
export const MAX_SESSIONS = 8
export const SESSION_IDLE_TIMEOUT_MS = 300_000
export const MAINTENANCE_INTERVAL_MS = 250
export const MAX_RUNS = 16
export const KEY_LENGTH_LIMIT = 128
export const REFERENCE_LENGTH_LIMIT = 1_024
export const MAX_EXPLANATION_CHARS = 8_192
/** Stands on every field whose text the learner reads later: a chat that answers in the learner's language often still writes what it saves in English. */
export const LEARNER_LANGUAGE_NOTE =
  'Read by the learner: write it in the language they write to you in.'
/** Stands on every field that holds the learner's question. */
export const LEARNER_QUESTION_NOTE =
  "The learner's question in their own words and language, not translated."
/**
 * Bounds of a learning summary. How many participants and steps it has is the path's own number: `bytes` ends them, and the diagram scrolls.
 * - `participantLabelChars`: a name with its namespace; the diagram wraps it.
 * - `stepLabelChars`: a label with its condition; the diagram wraps it over its arrow. More would push the next arrow several screens down, and `explanation` holds it.
 * - `bytes`: what one saved study may add to its file and to each message of the Study pane. A summary over it is refused with that reason.
 */
export const LEARNING_SUMMARY_LIMITS = {
  identifierChars: 48,
  titleChars: 160,
  participantLabelChars: 200,
  stepLabelChars: 2_000,
  bytes: 128 * 1024,
}
export const MAX_EXPLANATIONS = 32
export const MAX_VALUE_PATHS = 10
export const EVENT_PAGE_SIZE = 50
export const EVENT_DETAIL_LIMIT_BYTES = 8_192
/** The longest event type a run's journal keeps. */
export const EVENT_TYPE_LIMIT_CHARS = 128
/**
 * What ends a text {@link cutTextToFit} cut to fit a bound, so a reader sees that the text went on: the reason of the one run failure the evidence keeps past a refusal, cut to fit {@link EVENT_DETAIL_LIMIT_BYTES} (Cycle 0046 row 698).
 * @example cutTextToFit('x'.repeat(100), (candidate) => candidate.length <= 20) // => 'xxxxxxxxxxxxx… [cut]'
 */
export const CUT_TEXT_MARKER = '… [cut]'
export const MAX_EVENTS = 10_000
export const MAX_RETAINED_EVENT_BYTES = 4_194_304
export const MAX_QUEUED_EVIDENCE_BYTES = 16_777_216
export const SOURCE_LIMIT_BYTES = 1_048_576
export const IMAGE_LIMIT_BYTES = 8_388_608
export const IMAGE_BASE64_LIMIT_CHARS = 11_184_812
export const PREREQUISITE_TIMEOUT_MS = 5_000
export const MIN_NODE_MAJOR_VERSION = 24
export const NATIVE_COMMAND_POLL_MS = 100
export const NATIVE_EDITOR_START_TIMEOUT_MS = 120_000
export const NATIVE_OBSERVATION_TIMEOUT_MS = 25_000
export const NATIVE_EXPIRY_MARGIN_MS = 2_000
export const NATIVE_AGENT_WINDOW_MS = 300_000
export const CAPTURE_PHASES = [
  'before',
  'paused-server',
  'paused-browser',
  'after',
] as const
export const LEARNING_SCHEMA_VERSION = 1
export const LEARNING_SCHEMA_VERSION_V2 = 2
export const LEARNING_SCHEMA_VERSION_V3 = 3
export const LEARNING_SCHEMA_VERSION_V4 = 4
export const PROGRESS_V2_FILE = 'progress.v2.json'
export const PROGRESS_V3_FILE = 'progress.v3.json'
export const PROGRESS_V4_FILE = 'progress.v4.json'
export const PROGRESS_REPOSITORY_FILE = 'progress.repository.v4.json'
export const STUDY_V2_SUFFIX = '.study.v2.json'
export const STUDY_METADATA_V2_SUFFIX = '.study.meta.v2.json'
export const MAX_STUDY_OBSERVATIONS_V2 = 4
export const MAX_STUDY_CAPTURES_V2 = 7
export const MAX_STUDY_LINKS_V2 = 11
export const STUDY_METADATA_LIMIT_BYTES = 8_192
export const MAX_LEARNER_DECISIONS = 1_000
export const MAX_STUDY_ARCHIVE_BYTES = 67_108_864
export const PROGRESS_LIMIT_BYTES = 1_048_576
export const MAX_STUDY_OBSERVATIONS = 2
export const MAX_STUDY_LINKS = 5
export const DEFAULT_SAVED_STUDY_LIMIT = 64
export const MAX_SAVED_STUDIES = 256
/**
 * Every kind of error line the Study reader keeps, one line per kind, with what answers it.
 * `retryable`: Retry storage / refresh can answer the line, so the pane offers Retry only while one of these is shown.
 * `choiceRetired`: the line reports a refused pane choice, which the learner's next handled choice retires.
 * {@link ReaderErrorKind}, {@link UNRETRYABLE_READER_ERROR_KINDS} and {@link CHOICE_RETIRED_ERROR_KINDS} derive from this table, so a new kind is classified where it is declared.
 */
export const READER_ERROR_KINDS = [
  { kind: 'application', retryable: false, choiceRetired: false },
  { kind: 'archive', retryable: true, choiceRetired: false },
  { kind: 'citations', retryable: true, choiceRetired: false },
  { kind: 'control', retryable: false, choiceRetired: true },
  { kind: 'history-learning', retryable: true, choiceRetired: false },
  { kind: 'history-not-saved', retryable: true, choiceRetired: false },
  { kind: 'history-position', retryable: true, choiceRetired: false },
  { kind: 'history-source', retryable: true, choiceRetired: false },
  { kind: 'layout', retryable: false, choiceRetired: false },
  { kind: 'node-history-control', retryable: false, choiceRetired: true },
  { kind: 'outline', retryable: true, choiceRetired: false },
  { kind: 'playback-context', retryable: true, choiceRetired: false },
  { kind: 'playback-preference', retryable: true, choiceRetired: false },
  { kind: 'presentation', retryable: false, choiceRetired: false },
  { kind: 'progress', retryable: true, choiceRetired: false },
  { kind: 'reader', retryable: true, choiceRetired: false },
  { kind: 'reading', retryable: false, choiceRetired: false },
  { kind: 'replay-control', retryable: false, choiceRetired: false },
  { kind: 'replay-debugger', retryable: true, choiceRetired: false },
  { kind: 'replay-debugger-disposal', retryable: false, choiceRetired: false },
  { kind: 'source', retryable: true, choiceRetired: false },
] as const
/** The key of one reader error line; the reader's `report` and its error map accept only these. */
export type ReaderErrorKind = (typeof READER_ERROR_KINDS)[number]['kind']
/** What the reader says when the learner follows the current run after its Application pane was closed: the pane's closure released the run's viewport and ended the run, so nothing can be shown for it until a new run opens the pane again. */
export const APPLICATION_PANE_CLOSED_MESSAGE =
  'The Application pane of the current run was closed, which ended that run. Ask your agent for a new run to see the application again.'
/** What the Study says, and the learning library's Open replay tells, when a run's Application lease took the pane while an explicit open of a recording still loaded in the closed Study: one pane has one writer and the live run wins it, so the learner opens the replay again beside the run (Cycle 0162 ship review pass 3, decision D5). */
export const REPLAY_YIELDED_TO_LIVE_RUN_MESSAGE =
  'A live run took the Application pane while this replay was loading, so the pane shows the run. Open the replay again to watch it beside the run.'
/** What {@link StudyWorkspace} refuses an entry with when the learner opened a file or a group, or moved the focus, while its new Application pane registered, or a file or a group while the lock of the window's only group came off for it: the arrangement stays as the learner left it. */
export const APPLICATION_REGISTRATION_REFUSAL_MESSAGE =
  'Native panes or learner focus changed while the new application registered; the arrangement was preserved.'
/** The Output › Codebook line {@link StudyWorkspace} writes when a Close ends the reader while the lock it took off the window's only group for the Application's registration is still owed and no entry is left to give it back: the group stays unlocked. */
export const APPLICATION_LOCK_NOT_GIVEN_BACK_LINE =
  'Editor group lock: the Study workspace closed before the lock of the first editor group, taken off for the Application, was given back'
/** What the reader says when {@link StudyWorkspace}'s arrangement leaves the learner's editor groups as they are: the grid holds more groups than the Study layout describes, so applying that layout would merge a group into its neighbour. */
export const EDITOR_GROUPS_PRESERVED_MESSAGE =
  'Existing editor groups were preserved. Use the focus commands or arrange the Codebook panes manually.'
// The reader's error lines that Retry storage / refresh cannot answer: the pane offers Retry only for the others.
export const UNRETRYABLE_READER_ERROR_KINDS: ReadonlySet<ReaderErrorKind> =
  new Set(
    READER_ERROR_KINDS.flatMap((entry) =>
      entry.retryable ? [] : [entry.kind],
    ),
  )
// The lines of a refused pane choice that the learner's next handled choice retires: the general one and the Node test history's own, which a Node history message accepted outside browser replay retires as well.
export const CHOICE_RETIRED_ERROR_KINDS: ReadonlySet<ReaderErrorKind> = new Set(
  READER_ERROR_KINDS.flatMap((entry) =>
    entry.choiceRetired ? [entry.kind] : [],
  ),
)
// The pane messages by which the learner chooses what the reader shows; one that is handled without an error retires the line of an earlier refused control.
export const CONTROL_RETIRING_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'history',
  'node-history',
  'tab',
  'select',
])
// How many replies to pane open requests the reader keeps while a Recording load is in flight; beyond it the oldest is posted at once.
export const MAX_DEFERRED_OPEN_REPLIES = 32
// The one sentence for a saved study whose archive is gone or on its way to the Trash: read by the library, the reader and the removal refusals.
export const STUDY_ARCHIVE_UNAVAILABLE_MESSAGE = 'Study archive is unavailable.'
// The Study reader's progress line for an understanding choice made while an earlier one still waits to be written: the new choice is not taken, so the earlier one is neither replaced nor lost.
export const UNSAVED_UNDERSTANDING_WAITS_MESSAGE =
  'Not saved: an earlier understanding choice still waits to be written, and this one was not taken. Press Retry storage / refresh to write the earlier one, then choose again.'
// What the reader made after a change of the workspace's folders says after "History not saved: " for a study archive the reader before it handed over without a reason of its own: its write had not ended when the readers were replaced.
export const UNSAVED_STUDY_HANDED_OVER_REASON =
  "a study of an earlier run was still being written when the workspace's folders changed. Press Retry storage / refresh to write it."
// Why a saved study cannot be removed right now; the Study pane shows them beside its button and the host repeats them when it refuses.
export const STUDY_REMOVAL_REFUSALS = {
  nothingChosen: 'Choose a saved study to delete.',
  ambiguousStudyId:
    'More than one saved study shares this id; choose the exact entry to delete.',
  runNotStopped: 'Stop the run before deleting its study.',
  recordingOpen:
    'Choose Overview or Live to leave Recording before deleting this study.',
  studyOpening: 'Wait for the chosen saved study to open.',
  unavailable: STUDY_ARCHIVE_UNAVAILABLE_MESSAGE,
  newerFormat:
    'This study was saved by a newer Codebook and is kept as it is. Update the extension, then delete it there.',
} as const
/** The same reasons as a window without a Trash words them: nothing is deleted there, so none speaks of deleting; each names the removal of the study's files by hand, which the "Remove by hand" disclosure of Saved studies lists. The Study pane shows them and the host repeats them when it refuses a request for a study's files. */
export const STUDY_REMOVAL_REFUSALS_WITHOUT_TRASH: Record<
  keyof typeof STUDY_REMOVAL_REFUSALS,
  string
> = {
  nothingChosen:
    'This window has no Trash, so Codebook cannot delete a saved study here. Choose a saved study, then open Remove by hand to list its files.',
  ambiguousStudyId:
    'More than one saved study shares this id; choose the exact entry to list its files.',
  runNotStopped: "Stop the run before removing its study's files by hand.",
  recordingOpen:
    "Choose Overview or Live to leave Recording before removing this study's files by hand.",
  studyOpening: STUDY_REMOVAL_REFUSALS.studyOpening,
  unavailable: STUDY_ARCHIVE_UNAVAILABLE_MESSAGE,
  newerFormat:
    'This study was saved by a newer Codebook and is kept as it is. Update the extension to list its files for removal by hand.',
}
/** What Saved studies answers a request for a study's files with in a window without a Trash; the "Remove by hand" disclosure shows it above the files the answer lists, and the reader deletes nothing itself. */
export const STUDY_REMOVAL_WITHOUT_TRASH_MESSAGE =
  'This window has no Trash, so Codebook cannot delete a saved study here. Remove these files by hand, then press Retry storage / refresh.'
// Where the agent server keeps each instance's connection descriptor and each run's raw evidence, below the extension's global storage.
export const AGENT_STORAGE_DIRECTORY = 'agent'
export const CONNECTION_DESCRIPTOR_SUFFIX = '.connection.json'
/** The end of the name of the file with which a window says that it runs no Codebook server because AI chat is not set up for its folder ({@link setIdleMark}); the window's process id stands before it. */
export const IDLE_WINDOW_MARK_SUFFIX = '.idle.json'
/** How often a bridge that answers for a window without a server looks whether there is one now ({@link serveIdleWindow}): often enough that the chat's next question after the setup finds it, seldom enough for a session that never sets Codebook up. */
export const IDLE_WINDOW_LOOK_INTERVAL_MS = 1_000
/** The setting that bounds the saved studies and recordings, as the editor's configuration events name it. */
export const SAVED_STUDY_LIMIT_SETTING = 'codebook.savedStudyLimit'
export const INVALID_SAVED_STUDY_LIMIT_MESSAGE = `Set Codebook: Saved Study Limit (codebook.savedStudyLimit) to an integer from 1 to ${MAX_SAVED_STUDIES}. Existing learning was kept.`
export const MAX_SOURCE_DOCUMENTS = 34
/** What the file name of every captured-source document starts with, so its tab reads apart from the editable workspace file of the same name. */
export const CAPTURED_SOURCE_NAME_PREFIX = 'Captured-'
/** Cursor's command "Focus Agent": it gives the input of the selected Agent chat the keyboard focus. The chat's group is no group of the main editor grid, so the editor's numbered focus commands cannot reach it: for the column after the grid's last group they open a new empty group. {@link StudyWorkspace} runs this command, where the host registers it, to give the chat the keyboard back after a measurement borrowed it. */
export const CURSOR_FOCUS_AGENT_COMMAND = 'composer.focusComposer'
export const STUDY_REFRESH_INTERVAL_MS = 250
/** The least time between two layout requests of a saved study that waits for the hidden editor area: the reader's timer ticks every {@link STUDY_REFRESH_INTERVAL_MS}, the wait has no end, and the editor is asked once a second at most. */
export const STUDY_EDITOR_AREA_LOOK_INTERVAL_MS = 1_000
export const STUDY_EDITOR_GROUP_COUNT = 3
/** How many tabs of a group the editor's numbered command (`workbench.action.openEditorAtIndex1` to `9`) can bring to the front. */
export const EDITOR_NUMBERED_TAB_COMMAND_LIMIT = 9
/** How many times the captured source's return shows a learner's pick again when the learner picks something newer meanwhile; it stops there and keeps the latest pick. */
export const LEARNER_CHOICE_RESHOW_LIMIT = 3
export const LIVE_EDITOR_GROUP_COUNT = 2
export const LIVE_EDITOR_LAYOUT = {
  orientation: 0,
  groups: [{ size: 0.5 }, { size: 0.5 }],
} as const
export const REPOSITORY_MIN_EDITOR_GROUP_COUNT = 2
export const HORIZONTAL_EDITOR_ORIENTATION = 0
/** The orientation of an editor layout whose groups stand in rows, one above the other (`vscode.getEditorLayout`'s `orientation: 1`); {@link StudyWorkspace} stacks the groups so after the removal of an earlier window's leftover group (row 639). */
export const VERTICAL_EDITOR_ORIENTATION = 1
export const PRESENTATION_PREFERENCE_KEY = 'codebook.presentation.v1'
export const PRESENTATION_PREFERENCE_VERSION = 1
/** The workspace-state key of the record {@link StudyWorkspace} keeps of the Application group it claimed and locked; after Developer: Reload Window the editor keeps that group empty, and only this record proves it is Codebook's own. */
export const APPLICATION_GROUP_MARKER_KEY = 'codebook.applicationGroup.v1'
/** The version of the record under {@link APPLICATION_GROUP_MARKER_KEY} that names one group by its `column`, the shape 0.2.30 candidates write and read; {@link StudyWorkspace} still writes it whenever the record names one group. */
export const APPLICATION_GROUP_MARKER_VERSION = 1
/** The version of the record under {@link APPLICATION_GROUP_MARKER_KEY} that names two or more groups Codebook created by their `columns` (the Application's group and the Study Context's created group, finding 599); a reader of {@link APPLICATION_GROUP_MARKER_VERSION} alone ignores it, so it never retires one group of the pair on a proof made for the pair. */
export const STUDY_GROUPS_MARKER_VERSION = 2
export const PRESENTATION_READY_TIMEOUT_MS = 5_000
/** How long the reader waits for the editor to list the tab of an output terminal that is ready, before it takes the terminal for one that opened outside its column. */
export const OUTPUT_TERMINAL_TAB_PUBLICATION_TIMEOUT_MS = 500
/** How long before a terminal's close report its tab's removal may have been reported and still count as the same close: the editors send the two in either order. */
export const OUTPUT_TERMINAL_TAB_CLOSED_FIRST_MS = 500
/** How often an entry looks whether the editor registered its Application ({@link StudyWorkspace}): the lock of a window's only group is off until then, so the wait ends soon after the pane's tab came. */
export const APPLICATION_REGISTRATION_POLL_MS = 10
/** Bounds the wait for the Application's tab to stop being a preview after Keep Open ({@link StudyWorkspace}): the editor reports the kept tab within milliseconds, and a tab still a preview after this bound is accepted as it is, so a host where Keep Open leaves a webview tab a preview must not stall every run start by {@link PRESENTATION_READY_TIMEOUT_MS}. */
export const APPLICATION_TAB_KEEP_PROBE_MS = 500
/** How long the borrow of the main editor's focus waits for any report after `workbench.action.focusFirstEditorGroup` before it reveals the first group's Codebook pane with the focus instead; Cursor 3.27.22 answers that command from the Agent chat in about 9 ms with no event at all, so a report that comes at all comes within this bound (Cycle 0064 task 4). */
export const PRESENTATION_FOCUS_COMMAND_PROBE_MS = 500
/**
 * How much wider the editor area must have become, in pixels, for {@link StudyWorkspace} to conclude that a side bar was open before it was hidden: the editor's side bars are at least 170 px wide, and a sash or a rounded size moves the width by a few pixels at most.
 * @example
 * widthWithoutPrimaryPx - widthPx > HIDDEN_SIDE_BAR_MIN_GAIN_PX // => true for 874 - 660
 */
export const HIDDEN_SIDE_BAR_MIN_GAIN_PX = 50
/**
 * How long a Restore waits, after its own commands ended a Read's maximization, for the editor to name the focused tab's group as the active one again before it counts another group as the learner's change: Cursor names another group for a moment while a maximization ends (Cycle 0045 NF-7b), as it did for 25 to 46 ms while a layout was applied (Cycle 0045 NF-7).
 * @example
 * await waitUntil(() => retainsFocus(), 'the focus after the maximization ended', UNMAXIMIZE_FOCUS_SETTLE_MS)
 */
export const UNMAXIMIZE_FOCUS_SETTLE_MS = 300
/**
 * How long before a pause of a live run the editor's own opening of the paused file may lie and still not count as the learner leaving the chat: the editor's debugger opens that file with the keyboard first and selects the stack item right after it, so {@link StudyWorkspace} sees a text editor become active a moment before it sees the pause.
 * @example performance.now() - leftAtMs <= PAUSE_FOCUS_LOOKBACK_MS // => true for the paused file the debugger opened 20 ms before the stack item
 */
export const PAUSE_FOCUS_LOOKBACK_MS = 1_000
/**
 * The reasons a debug adapter gives in its `stopped` event for a stop the learner started with one of the editor's own debugging commands, as against a stop that happens by itself (`breakpoint`, `exception`, `data breakpoint`, `function breakpoint`, `entry`) or one whose cause the reason does not tell (`pause`, which js-debug also gives for a `debugger` statement and a `debug()` call): `step` is the Debug Adapter Protocol's and js-debug's reason after Step Over, Step Into and Step Out; `goto` is the protocol's reason after a jump to a line; `frame_entry` is what js-debug 1.105 gives after Restart Frame. {@link StudyWorkspace} ends its record of the chat's keyboard at such a stop when a text editor has the keyboard: the learner works in that editor.
 * @example LEARNER_STARTED_STOP_REASONS.has('step') // => true
 */
export const LEARNER_STARTED_STOP_REASONS: ReadonlySet<string> = new Set([
  'step',
  'goto',
  'frame_entry',
])
/**
 * The ways a text editor's selection changes by the learner's own hand, by their numbers in the editor's `TextEditorSelectionChangeKind`: 1 is the keyboard (typing, the cursor keys) and 2 is the mouse (a click, a drag). Every other change is number 3, a command's: the editor's own jump to a line, as for a stack frame's file, and a selection an extension sets (VS Code 1.140 and Cursor 3.23 give 3 for the sources `api`, `code.jump` and `code.navigation`). {@link StudyWorkspace} takes a change of these kinds in the active text editor as a sign that the learner works in that editor. {@link RepositoryReader} takes one as the learner's own selection, which never proves that a requested range was reached. The numbers stand here, and not the editor's names, because this file is also loaded where the editor's API does not exist. A change the editor reports without a kind is asked with `undefined` and is none of them.
 * @example LEARNER_SELECTION_KINDS.has(3) // => false
 */
export const LEARNER_SELECTION_KINDS: ReadonlySet<number | undefined> = new Set<
  number | undefined
>([1, 2])
/**
 * How long a selection the learner made in the active text editor (a click, a key press) counts as a sign that the keyboard is in that editor, while no stack frame is shown: a session runs, or none exists. {@link StudyWorkspace} then lets a pane or the captured source that covers that editor take the keyboard, which a hidden editor cannot keep.
 * Nothing the editor reports ends such a sign: a learner who goes on to a side-view chat, the terminal or a view is not reported. A learner who types produces a selection change with every key; one who left for the chat needs longer than this to click there, write a request and have a run reach its next reveal. The price on the other side: a learner who clicked into a file and has read it for longer than this without a key press is not known to be there.
 * @example performance.now() - learnerWorkedInEditorAtMs <= LEARNER_SIGN_FRESH_MS // => true one second after the last key press
 */
export const LEARNER_SIGN_FRESH_MS = 3_000
/**
 * How long after a debug adapter reported a stop the frame of that stop can arrive and still count as brought to the front by the editor's own handling of the stop, for a stop that handling brings only at its first try: the adapter asked to keep the focus, or the session went on before a frame of it was reported; {@link StudyWorkspace} takes a later frame as one the learner selected.
 * The first try of the editor's handling comes right after the adapter answered a `threads` and a `stackTrace` request (34 to 65 ms after the stop; measured natively on 2026-10-07 in VS Code 1.140.0 for Linux). A stop read behind another session's frame is not judged by this bound but by {@link EDITOR_FOCUS_PASS_DELAY_MS}.
 * @example performance.now() - note.readAtMs <= STOP_OWN_FOCUS_BOUND_MS // => false for a frame the learner selects two seconds after a stop the editor never showed
 */
export const STOP_OWN_FOCUS_BOUND_MS = 500
/**
 * How long after a debug session went on both editors wait before they pass the focus to a session that is still stopped, without the keyboard (`passFocusScheduler` of VS Code 1.140 and Cursor 3.23: a timer of 800 ms, started anew when the session is told to go on and when its adapter reports that it does). {@link StudyWorkspace} takes the frame of a stop that was read behind that session's frame as brought by the stop's own handling, with the keyboard, when it arrives before this delay has passed, and as passed the focus from then on.
 * The stop's own handling tries at once and, where a frame of the other session still had the focus then, a second time when the rest of the call stack is loaded, which both editors start 420 ms after the top frame. Measured natively on 2026-10-07 in VS Code 1.140.0 for Linux, nine runs of nine: a browser stop read 17 to 23 ms after the server session went on had its frame 450 to 468 ms after its `stopped` event (467 to 491 ms after the server session went on), with the keyboard in the paused file; in the other order a frame came 34 to 65 ms after its `stopped` event, and once 454 ms after one read 197 ms after the other session went on (651 ms after it). No frame at 800 ms was seen in any run.
 * @example performance.now() - wentOnAtMs < EDITOR_FOCUS_PASS_DELAY_MS // => true for a frame 491 ms after the other session went on
 */
export const EDITOR_FOCUS_PASS_DELAY_MS = 800
/**
 * How long "Codebook: Close Study Workspace" waits, once its panes' tabs are gone, for the editor to remove the groups those tabs left empty before it gives the active editor group the keyboard: the removal rebuilds the editor grid and takes the keyboard from the editor that had it (Cursor removed the captured source's group 57 ms after its tab, and the Study pane's 12 ms after its tab).
 * @example await waitUntil(() => hasNoEmptiedGroup(), 'the emptied editor groups to close', CLOSE_GROUP_SETTLE_MS)
 */
export const CLOSE_GROUP_SETTLE_MS = 250
/**
 * What "Codebook: Close Study Workspace" tells the learner, once in an editor session, when it gave the active editor group the keyboard after it closed a pane or the captured source while a pane, the captured source or the learner's own file was the active editor. Closing the panes can leave the keyboard on no element at all (the editor rebuilds its grid when their groups close), so the group gets it. The extension API cannot tell whether the keyboard was in that editor or in the terminal, a view or a side-view chat before (`window.activeTerminal` is also the terminal that had the focus last, a webview panel stays `active` while another part has the keyboard, the active text editor stays the active one, and every webview reports a blur when the Command Palette opens): for a learner who was typing there this Close moves the keyboard into the editor, and the sentence says so.
 * @example void showPlainNotice(vscode.window, 'information', STUDY_CLOSE_KEYBOARD_MESSAGE)
 */
export const STUDY_CLOSE_KEYBOARD_MESSAGE =
  'Study workspace closed. The keyboard is in the active editor group now: closing the panes can leave it nowhere, and the editor does not tell Codebook whether it was in a pane, a file, the terminal, a view or the chat. If you were typing outside the editor, click there to type again.'
/**
 * What the reader tells the learner, once in an editor session, when a live run ended while the Study workspace was closed, the run's Application pane was the editor's active editor in the focused window, and the reader therefore gave the active editor group the keyboard after it closed that pane: a pane that is closed while it has the keyboard leaves the keyboard on no element. As at a Close ({@link STUDY_CLOSE_KEYBOARD_MESSAGE}), the editor does not say whether the keyboard was in the pane or in the terminal, a view or a side-view chat beside it, so the sentence says where it is now.
 * @example void showPlainNotice(vscode.window, 'information', RUN_CLOSED_PANE_KEYBOARD_MESSAGE)
 */
export const RUN_CLOSED_PANE_KEYBOARD_MESSAGE =
  'The run ended and Codebook closed its Application pane. The keyboard is in the active editor group now: closing the pane can leave it nowhere, and the editor does not tell Codebook whether it was in the pane, a file, the terminal, a view or the chat. If you were typing outside the editor, click there to type again.'
/**
 * What the reader tells the learner, once in an editor session, when one of its panes (the Application pane or the captured source) took the keyboard from the file the editor's debugger had opened at a pause of a live run (`debug.focusEditorOnBreak`) and the reader knew of no chat to give it back to. That is VS Code, where the chat is a side view, and Cursor while its Agent chat is a pane of the secondary side bar: there the extension API reads the same whether the keyboard was in a file or in the chat input (Cycle 0045 X7-A.4, Cycle 0046 row 5), so Codebook cannot give it back and says where it is instead. Where Cursor's chat is a tab of another editor part and had the keyboard before the pause, the reader gives it back and tells nothing.
 * @example void showPlainNotice(vscode.window, 'information', SOURCE_TOOK_PAUSED_FOCUS_MESSAGE)
 */
export const SOURCE_TOOK_PAUSED_FOCUS_MESSAGE =
  'The debugger opened the paused file with the keyboard, and the Codebook pane shown in its place (the Application pane or the captured source) has the keyboard now. If you were typing in the chat, click its input to continue there: this editor does not tell Codebook whether the chat had the keyboard.'
/**
 * What the reader tells the learner, once in an editor session, when one of its panes (the Application pane or the captured source) came to the front over a file the learner was working in and took the keyboard, without the debugger having given that file the keyboard: after a frame the learner selected in the Call Stack view, at a stop with `debug.focusEditorOnBreak` off, and while a session runs. A hidden editor cannot keep the keyboard, so the pane takes it and Codebook says where it is.
 * @example void showPlainNotice(vscode.window, 'information', PANE_TOOK_CHOSEN_EDITOR_FOCUS_MESSAGE)
 */
export const PANE_TOOK_CHOSEN_EDITOR_FOCUS_MESSAGE =
  'A Codebook pane (the Application pane or the captured source) came to the front over the file you were working in and has the keyboard now: a hidden file cannot keep it. Click where you want to type.'
/**
 * What the reader tells the learner, once in an editor session, when it placed the Application pane in a new editor group of the only editor part (VS Code, and Cursor while its Agent chat is a pane of the secondary side bar) after focusing an editor group: another group than the first was the active one (`workbench.action.newGroupAbove` adds above the active group only: VS Code 1.140.0 `workbench.desktop.main.js` 990:31741, Cursor 17388:33629), or an earlier window's leftover group had to take the keyboard for its proof. The new group has the keyboard then. The extension API reads the same whether the keyboard was in a file or in the chat view before (the active text editor stays the active one while a view has it), so Codebook gives it to no file, except one the learner clicked or typed in a moment ago ({@link LEARNER_SIGN_FRESH_MS}), and says where it is (Cycle 0046 row 612).
 * Without such a focus the new group takes the keyboard only from the editor area, and a chat view keeps it; {@link APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE} is told then.
 * @example void showPlainNotice(vscode.window, 'information', APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE)
 */
export const APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE =
  'Codebook placed its panes in the editor, and an editor group has the keyboard now: placing them needed the focus of an editor group, and this editor does not tell Codebook whether you were typing in a file, the terminal, a view or the chat. Click where you want to type.'
/**
 * What the reader tells the learner, once in an editor session, when a Study selection an agent asked for through codebook_presentation placed its panes in the only editor part (VS Code, and Cursor while its Agent chat is a pane of the secondary side bar): the placement gives the captured source the keyboard to hold its own panes against a learner's newer input, and the place the selection found the keyboard in reads the same whether it was a file or the chat view, so Codebook gives the keyboard to no file it cannot prove and says where it is (Cycle 0046 row 613). The learner's own selection (the Study pane's control, a command) returns the keyboard to the active editor as before.
 * @example void showPlainNotice(vscode.window, 'information', AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE)
 */
export const AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE =
  'Codebook arranged the Study workspace an agent asked for, and its captured source has the keyboard now: placing the panes needed the focus of the source, and this editor does not tell Codebook whether you were typing in a file, the terminal, a view or the chat. Click where you want to type.'
/**
 * What the reader tells the learner, once in an editor session for each place, when a Study selection an agent asked for through codebook_presentation failed after its placement focused the captured source: the sentence names the place the editor names as the active one by then, one of the reader's two panes (Cycle 0046 row 634) or the captured source. As after a placement that holds ({@link AGENT_SELECTION_TOOK_KEYBOARD_MESSAGE}, row 613), no file the learner is not known to work in gets the keyboard back. Each sentence says that the arrangement could not be finished: the sentence of a placement that holds says that Codebook arranged it, which a refused selection did not (row 637). `file`: a selection refused after its layout measurement beside another editor part (Cursor's chat part) borrowed the main editor's focus and before any placement moved the keyboard, whose learner was not known to work in the file the editor reported: the inserted Application group's element took the borrow's keyboard and its cleanup left it on the page body, so the file gets it back and the sentence says so, without claiming that the learner typed there (Cycle 0046 row 718).
 * @example void showPlainNotice(vscode.window, 'information', AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES.application)
 */
export const AGENT_SELECTION_FAILED_PANE_KEYBOARD_MESSAGES = {
  application:
    'Codebook could not finish the Study arrangement an agent asked for, and the Application pane has the keyboard now. This editor does not tell Codebook whether you were typing in a file, the terminal, a view or the chat before: click where you want to type.',
  study:
    'Codebook could not finish the Study arrangement an agent asked for, and the Study pane has the keyboard now. This editor does not tell Codebook whether you were typing in a file, the terminal, a view or the chat before: click where you want to type.',
  source:
    'Codebook could not finish the Study arrangement an agent asked for, and the captured source has the keyboard now. This editor does not tell Codebook whether you were typing in a file, the terminal, a view or the chat before: click where you want to type.',
  file: 'Codebook could not finish the Study arrangement an agent asked for, and the file you had open has the keyboard again. This editor does not tell Codebook whether you were typing in a file, the terminal, a view or the chat before: click where you want to type.',
} as const
/**
 * What the Repository Wiki reader tells the learner, once in an editor session, when a Wiki an agent opened through codebook_open_book in a window without a Wiki had to measure the main editor beside another editor part (Cursor's chat editor part) by focusing its first group, and the keyboard could not be given back: the chat tab moved or closed, or the host has no command for its chat. The keyboard then goes to the Wiki, no file the learner might type into unknowingly, and the sentence says so (Cycle 0046 row 620). Where the chat tab can be found again it gets its keyboard back and nothing is told.
 * @example void showPlainNotice(vscode.window, 'information', REPOSITORY_WIKI_TOOK_AGENT_KEYBOARD_MESSAGE)
 */
export const REPOSITORY_WIKI_TOOK_AGENT_KEYBOARD_MESSAGE =
  'Codebook opened the Repository Wiki an agent asked for, and the Wiki has the keyboard now: arranging the Wiki beside its cited source needed the focus of the first editor group, and Codebook could not give the keyboard back to where you were typing. Click where you want to type.'
/**
 * What the Repository Wiki reader tells the learner, once in an editor session, when a Wiki an agent opened through codebook_open_book in a window without a Wiki was created in front of the file the learner was known to type in: the Wiki goes to the second editor group without the keyboard, a webview created in front of the text editor that has the keyboard hides that editor, and the keyboard falls to the page body, where nothing types (C60 in both hosts, Cycle 0046 row 694). Codebook then gives the Wiki the keyboard, and the sentence says so and how to type in the file again: its tab is in the same group, behind the Wiki. "Known" is a fresh sign of the learner's own hand in that file (a click or a key within {@link LEARNER_SIGN_FRESH_MS}); without one, {@link REPOSITORY_WIKI_COVERED_OPEN_FILE_MESSAGE} is told instead.
 * @example void showPlainNotice(vscode.window, 'information', REPOSITORY_WIKI_COVERED_TYPED_FILE_MESSAGE)
 */
export const REPOSITORY_WIKI_COVERED_TYPED_FILE_MESSAGE =
  'Codebook opened the Repository Wiki an agent asked for in front of the file you were typing in, and the Wiki has the keyboard now. To type in that file again, click its tab in the same editor group.'
/**
 * What the Repository Wiki reader tells the learner, once in an editor session, when a Wiki an agent opened through codebook_open_book in a window without a Wiki was created in front of the file the editor reported as the active text editor while no sign of the learner's own hand in it was fresh: both editors report the learner's last file so also while a view, the terminal or VS Code's chat view has the keyboard (Cycle 0046 rows 612 and 656), where the Wiki leaves it, so Codebook focuses nothing; but if the learner was typing in that file, the Wiki hid it and the keyboard fell to the page body (row 694), and the sentence says where to click.
 * @example void showPlainNotice(vscode.window, 'information', REPOSITORY_WIKI_COVERED_OPEN_FILE_MESSAGE)
 */
export const REPOSITORY_WIKI_COVERED_OPEN_FILE_MESSAGE =
  'Codebook opened the Repository Wiki an agent asked for in front of the file you had open in its editor group. If you were typing in that file, click its tab in that group to type in it again.'
/**
 * What the Repository Wiki reader tells the learner, once in an editor session, when a Wiki an agent opened through codebook_open_book in a window without a Wiki was created in front of the Study pane while that pane's document reported that it had the keyboard: the Wiki goes to the second editor group without the keyboard, a webview created in front of the pane hides it, and the keyboard falls to the page body, as for a covered file ({@link REPOSITORY_WIKI_COVERED_TYPED_FILE_MESSAGE}, Cycle 0046 row 705). The pane's own report is the sign that the learner works there, so Codebook gives the Wiki the keyboard, and the sentence says so and how to use the Study pane again: its tab is in the same group, behind the Wiki.
 * @example void showPlainNotice(vscode.window, 'information', REPOSITORY_WIKI_COVERED_STUDY_PANE_MESSAGE)
 */
export const REPOSITORY_WIKI_COVERED_STUDY_PANE_MESSAGE =
  'Codebook opened the Repository Wiki an agent asked for in front of the Study pane you were using, and the Wiki has the keyboard now. To use the Study pane again, click its tab, codebook · Study, in the same editor group.'
/**
 * What the reader tells the learner, once in an editor session, when a Study arrangement an agent asked for (codebook_presentation, a live request) ended the learner's Read and showed the side bars the Read had hidden again. Both editors show a side bar only with a command that gives it the keyboard (VS Code 1.140.0 `workbench.desktop.main.js` 1113:32927 `workbench.action.focusSideBar`, 859:17722 `workbench.action.focusAuxiliaryBar`, whose chat view puts it into its input at 3507:67487; Cursor 3.23.12 18340:22765, 17376:10844), and the active editor group, the pane being read, gets it after them. A Read hides the side bars but not the bottom panel (990:15233), so the learner may have been typing to the agent in the terminal, in another view or in a chat; the editor does not tell Codebook, and nothing can give it back there, so the sentence says where it is now (Cycle 0046 row 622). Not told when the Study pane reported having the keyboard, nor for the learner's own Restore.
 * @example void showPlainNotice(vscode.window, 'information', READ_ENDED_FOR_AGENT_KEYBOARD_MESSAGE)
 */
export const READ_ENDED_FOR_AGENT_KEYBOARD_MESSAGE =
  'Codebook ended your Read for the Study arrangement an agent asked for and showed the side bars the Read had hidden. Showing a side bar takes the keyboard in this editor, so the pane you were reading has it now: if you were typing in the terminal, a view or the chat, click there to type again.'
/**
 * What the reader tells the learner, once in an editor session, when an entry an agent asked for (a recording's open through codebook_playback, a Study selection through codebook_presentation while a replay is loaded) leaves the Learning summary behind the view in front of VS Code's secondary side bar. VS Code puts its chat there by default, and opening the summary's container in that bar removes the chat's element with the keyboard inside, even when the focus is kept (1.140.0 `workbench.desktop.main.js` 1639:157175, 1106:186495, 1106:190002), so the agent's answer would be hidden and the keyboard lost; Codebook keeps the chat in front and says where the summary waits. The same entry leaves the bottom panel as it is unless Observed moments is shown there already (row 621): its container would replace the learner's terminal, or a chat moved into the panel, the same way. The summary and the panel's codebook tab both carry the replay's transport, so the sentence names both; for the summary it offers {@link SHOW_LEARNING_SUMMARY_ACTION} and no place, because a profile whose learner never opened a replay themselves has it behind an Activity Bar icon and every other one in the secondary side bar. The learner's own replay open still brings both to the front. Antigravity's learner is told {@link LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE} and Devin Desktop's {@link LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE} instead, which name the way back to their agent.
 * @example void showPlainNotice(vscode.window, 'information', LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE)
 */
export const LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE =
  'Codebook showed the replay an agent asked for without bringing its controls to the front, so a chat or a terminal there keeps its place and your keyboard. To play it, press Show Learning Summary on this notice (on later agent opens, run Codebook: Show Learning Summary), or open the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel).'
/**
 * What the reader tells the Antigravity learner, once in an editor session, in place of {@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE} when an entry an agent asked for leaves the Learning summary behind the view in front of the secondary side bar. With the Agent panel in front, Antigravity's side bar head shows only the conversation's controls (Antigravity IDE 2.10.0, Cycle 0165 E2), so the learner has no click on the summary to be told; the sentence offers the notice's own button ({@link SHOW_LEARNING_SUMMARY_ACTION}) and the bottom panel's codebook tab, names the learner's own Show Learning Summary command for the later agent opens that tell nothing (the notice is told once), and says how to go back to the Agent panel after that (the Agent toggle in the title bar) and that the replay stays where it was. It claims nothing about where the keyboard is: the notice is told whenever the summary stays behind, the learner may have closed the Agent panel or moved to the terminal while the agent worked (so it names the Agent panel "or whatever you are using"), and the same agent open can give a captured source the keyboard (a native Antigravity window told that notice beside this one, Cycle 0165), so it says only that the place is kept. It names no shortcut key, because the learner may have rebound it. Devin Desktop has its own sentence ({@link LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE}); the other editors keep {@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE}.
 * @example void showPlainNotice(vscode.window, 'information', LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE, SHOW_LEARNING_SUMMARY_ACTION)
 */
export const LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE =
  "Codebook showed the replay an agent asked for and left its controls in the background, so the Agent panel, or whatever you are using, keeps its place. To play it, press Show Learning Summary on this notice (on later agent opens, run Codebook: Show Learning Summary), or open the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel). To go back to the Agent panel after that, use Antigravity's Agent toggle in the title bar; the replay stays where it was."
/**
 * What the reader tells the Devin Desktop learner, once in an editor session, in place of {@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE}. With Devin Local in front, the head of Devin's side bar shows only its conversations and their controls (Devin Desktop 3.17.21, Issue 473), so there is no Learning summary to click there; the sentence offers the same button and the same other places as {@link LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE}, and names Devin's own control for the way back.
 * @example void showPlainNotice(vscode.window, 'information', LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE, SHOW_LEARNING_SUMMARY_ACTION)
 */
export const LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE =
  'Codebook showed the replay an agent asked for and left its controls in the background, so Devin Local, or whatever you are using, keeps its place. To play it, press Show Learning Summary on this notice (on later agent opens, run Codebook: Show Learning Summary), or open the codebook tab of the bottom panel (View: Toggle Panel Visibility shows the panel). To go back to Devin Local after that, use Toggle Agent Sidebar in the title bar; the replay stays where it was.'
/**
 * What the reader asks when a chat opens a replay in a window where placing it would take the keyboard ({@link letLearnerPlaceReplay}): there is no Application pane yet, and the editor adds its group only after a focus command. The letters the learner types meanwhile, in Source Control for example, would be lost, so the replay waits for {@link OPEN_REPLAY_ACTION}.
 * @example void showPlainNotice(vscode.window, 'information', CHAT_OPEN_WAITS_MESSAGE, OPEN_REPLAY_ACTION)
 */
export const CHAT_OPEN_WAITS_MESSAGE =
  'Your chat opened a replay. Placing it in this window takes the keyboard for a moment, so Codebook waits until you are ready.'
/** The one button of {@link CHAT_OPEN_WAITS_MESSAGE}: the replay may take its place now. */
export const OPEN_REPLAY_ACTION = 'Open Replay'
/**
 * What the panes say in place of their loading lines while a chat's replay waits for {@link OPEN_REPLAY_ACTION} ({@link AwaitedReplay}): the editor hides {@link CHAT_OPEN_WAITS_MESSAGE} behind its bell after some seconds, and the panes went on reading "Loading".
 * `loading` for the panes that show this replay already, `ahead` for those that still show something else.
 */
export const AWAITED_REPLAY_SENTENCES = {
  loading: 'Your chat opened this replay. Press Open Replay to place it here.',
  ahead: 'Your chat opened a replay. Press Open Replay to place it here.',
} as const
/** What a chat reads of a waiting replay in the playback state ({@link PlaybackController.state}). */
export const AWAITED_REPLAY_NOTE =
  'This replay does not load now. It waits, without a limit, until the learner presses Open Replay, because placing it takes their keyboard for a moment. The button stands in a notice, in the panes of Codebook and in the status bar.'
/** The command that the status bar's entry of a waiting replay runs: the press on {@link OPEN_REPLAY_ACTION}. It is registered and not contributed, because outside that wait it does nothing. */
export const OPEN_AWAITED_REPLAY_COMMAND = 'codebook.openAwaitedReplay'
/** The status bar entry of a waiting replay ({@link showAwaitedReplayStatus}): its identifier, the name the status bar's own menu lists, its text, and the tooltip a screen reader reads as well. */
export const AWAITED_REPLAY_STATUS = {
  id: 'codebook.awaitedReplay',
  name: 'Codebook replay that waits for you',
  text: '$(bell-dot) Your chat opened a replay · Open Replay',
  tooltip:
    'Your chat opened a replay. Placing it in this window takes the keyboard for a moment, so it waits. Press here to open it.',
} as const
/** Why a chat's open ended when the learner closed {@link CHAT_OPEN_WAITS_MESSAGE}; the chat reads it. */
export const CHAT_OPEN_DECLINED_REASON =
  'The learner closed the notice that asks before the replay takes the keyboard, so it was not opened. They can open it from the Learning Library.'
/** Why a chat's open that waited for the press ended when the same chat, or another one, opened a replay that has to ask too; the chat reads it, and the panes of a replay that had begun to load show it. */
export const CHAT_OPEN_REPLACED_REASON =
  'The chat opened another replay while this one waited for Open Replay, so this one was not opened. The learner can open it from the Learning Library.'
/** The one button of {@link LEARNING_SUMMARY_KEPT_BEHIND_CHAT_MESSAGE}, {@link LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE} and {@link LEARNING_SUMMARY_KEPT_BEHIND_DEVIN_LOCAL_MESSAGE}: it brings the Learning summary to the front where it stands, as the learner's own Show Learning Summary does. */
export const SHOW_LEARNING_SUMMARY_ACTION = 'Show Learning Summary'
/** The command id of the learner's own Show Learning Summary (the title `Codebook: Show Learning Summary` in `package.json`): the extension registers it, and {@link SHOW_LEARNING_SUMMARY_ACTION} runs it, so a press reaches the reader the extension holds when it is pressed. */
export const SHOW_LEARNING_SUMMARY_COMMAND = 'codebook.showLearningSummary'
/** The sentence `StudyWorkspace.showLearningSummary` refuses with, under the code `EVIDENCE_UNAVAILABLE`, when the window shows no replay (the reader was closed, or no saved learning was opened). The button of {@link LEARNING_SUMMARY_KEPT_BEHIND_AGENT_PANEL_MESSAGE} ends its press quietly on this refusal alone (`showLearningSummaryFromNotice`), told by its code and this sentence together, because an `EvidenceIntegrityError` carries the same code with another sentence. */
export const LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE =
  'Open a replay from the Learning Library before showing its summary.'
/**
 * What the reader tells the learner when a run starts and the editor keeps tabs of the replay that made way for it.
 * @param tabs - The tabs' titles in quotes.
 * @example replayTabsKeptMessage(['"Captured-theme.ts"'])
 */
export const replayTabsKeptMessage = (tabs: readonly string[]): string =>
  tabs.length === 1
    ? `The editor kept a tab of the replay open: ${tabs[0]}. It does not belong to the new run; close it yourself.`
    : `The editor kept tabs of the replay open: ${tabs.join(', ')}. They do not belong to the new run; close them yourself.`
/**
 * What the reader tells the learner, once in an editor session, when it placed the Application pane in a new editor group of the only editor part without focusing any editor group, and nothing proved where the keyboard was: `workbench.action.newGroupAbove` gives the new group the keyboard only when the editor area or the page body had it (VS Code 1.140.0 `workbench.desktop.main.js` 990:31741, Cursor 17388:33629), and a chat view, the terminal or another view keeps it. The extension API reads the same for a file of the first group that had the keyboard without a fresh sign of the learner's hand ({@link LEARNER_SIGN_FRESH_MS}) and for a chat view beside it, and no command focuses a group or a pane only when the editor area has the keyboard short of adding or removing a group, so the sentence names both cases (Cycle 0046 row 614).
 * @example void showPlainNotice(vscode.window, 'information', APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE)
 */
export const APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE =
  'Codebook opened its Application pane in a new editor group. If you were typing in a file or another editor tab, that group has the keyboard now: click there to type again. If you were typing in the chat, the terminal or another view, the keyboard is still there.'
/**
 * What the reader tells the learner, once in an editor session, when a Study selection an agent asked for through codebook_presentation entered a replay or a live run and its Application preparation left the keyboard in the Application's new group while the preparation's own sentence ({@link APPLICATION_GROUP_TOOK_KEYBOARD_MESSAGE} or {@link APPLICATION_GROUP_MAY_HAVE_KEYBOARD_MESSAGE}), told once in the session already, stayed untold (Cycle 0046 row 640). The new group takes the keyboard from the editor area (VS Code 1.140.0 `workbench.desktop.main.js` 990:31740), and the arrangement's layout command gives it to the Application pane in front of that group (1106:112155 with 1106:112962, 1106:74902, 705:66733; Cursor 3.23.12 17501:57509); row 613 gives a file the learner is not known to work in nothing back. `took` is told when the preparation focused an editor group itself, `mayHave` when the editor area alone could have lost the keyboard.
 * @example void showPlainNotice(vscode.window, 'information', AGENT_SELECTION_APPLICATION_KEYBOARD_MESSAGES.mayHave)
 */
export const AGENT_SELECTION_APPLICATION_KEYBOARD_MESSAGES = {
  took: 'Codebook arranged the Study workspace an agent asked for with its Application pane in a new editor group, and the Application pane has the keyboard now: placing the pane needed the focus of an editor group, and this editor does not tell Codebook whether you were typing in a file, the terminal, a view or the chat. Click where you want to type.',
  mayHave:
    'Codebook arranged the Study workspace an agent asked for with its Application pane in a new editor group. If you were typing in a file or another editor tab, the Application pane has the keyboard now: click where you want to type. If you were typing in the chat, the terminal or another view, the keyboard is still there.',
} as const
/**
 * What the reader tells the learner, once in an editor session, after the learner's own Return to current pause (the Study pane's control, its shortcut or the command while that pane had the keyboard) closed the Study pane for the live arrangement: a pane that is closed while it has the keyboard leaves it on no element, so a key the learner presses then goes nowhere (Cycle 0046 row 624). The invoking control is gone, so the active editor group gets the keyboard by the rule of a Close ({@link STUDY_CLOSE_KEYBOARD_MESSAGE}): the new Application group once the Return placed it, and whatever group the editor names when the Return was refused after the pane closed. The sentence says where the keyboard is in both cases.
 * @example void showPlainNotice(vscode.window, 'information', LEARNER_RETURN_CLOSED_STUDY_PANE_MESSAGE)
 */
export const LEARNER_RETURN_CLOSED_STUDY_PANE_MESSAGE =
  'Return to current pause closed the Study pane, which had the keyboard, to arrange the live run. The active editor group has the keyboard now (the Application pane’s, once it is placed). Click where you want to type.'
/**
 * What the reader tells the learner, once in an editor session, after it gave VS Code's chat opened as an editor tab (Chat: Open Chat in Editor, a tab of a main editor group) the keyboard back with its group's focus command where the editor itself had moved the keyboard to another group: at a pause of a live run, where the debugger opened the paused file with the keyboard. Cursor's chat tab gets its keyboard back there with Focus Agent; VS Code's gets it the same way now (Cycle 0046 row 632), also when the learner moved that tab into a floating window, whose group VS Code's numbered focus commands count after the main window's (row 636). While that tab is the active editor the extension API reads the same whether its chat input or a view (the terminal, the Call Stack) had the keyboard, since neither is a text editor (VS Code 1.140.0 `workbench.desktop.main.js` 705:2504), so the sentence says where the keyboard went and what to do if it was elsewhere. Cursor reads the same for its Agent chat tab (Cursor 3.23.12 17269:31242 and 17501:84373: the active tab group changes only when an editor part takes the focus; 17264:2840 and 17264:3411: no text editor is active; 17281:14030: the window keeps its focus), so its return at a pause is told once with this sentence too (row 635). A Close that showed a side bar a Read hid tells {@link STUDY_CLOSE_KEYBOARD_MESSAGE} instead: the chat's group is still the active one there, and the group focus after the bars gave the chat input the keyboard.
 * @example void showPlainNotice(vscode.window, 'information', CHAT_EDITOR_TAB_KEYBOARD_RETURNED_MESSAGE)
 */
export const CHAT_EDITOR_TAB_KEYBOARD_RETURNED_MESSAGE =
  'Codebook gave the keyboard back to the chat editor tab after the editor moved it to another group (at a pause, to the paused file the debugger opened). The editor does not tell Codebook whether you were typing in that chat or in the terminal or another view: if you were typing elsewhere, click there to type again.'
/**
 * What the reader tells the learner, once in an editor session for each cause, after it gave a chat its keyboard back: VS Code's chat editor tab (in a main group or a floating window) or Cursor's Agent chat tab, where the extension API reads the same whether that chat's input or a view (the terminal, the Call Stack, a side-bar view) had the keyboard (VS Code 1.140.0 `workbench.desktop.main.js` 705:2504; Cursor 3.23.12 17501:84373 and 17501:88693: Cursor's active editor part changes only when an editor part takes the focus, 17264:2840 and 17264:3411: no text editor is active either way). Each sentence names its own cause (Cycle 0046 row 648), so none speaks of a pause that did not happen:
 * - `pause`: the editor's debugger opened the paused file with the keyboard ({@link CHAT_EDITOR_TAB_KEYBOARD_RETURNED_MESSAGE}, rows 632 and 635).
 * - `leftoverProof`: Codebook's proof of the editor groups an earlier window left focused one of them before it closed them, at an agent's cold Study selection or first run after a reload (rows 608 and 646).
 * - `close`: "Codebook: Close Study Workspace" ended a Read and showed the side bars the Read had hidden, whose commands take the keyboard (row 649; VS Code's chat editor tab of the active main group is told {@link STUDY_CLOSE_KEYBOARD_MESSAGE} instead, which names the active editor group the chat is in).
 * - `arrangement`: an arrangement or an Application preparation whose layout measurement beside the chat borrowed the main editor's focus (rows 647 and 655): both editors answer a layout read, and apply a layout, for the active editor part only (Cursor 3.23.12 17501:90249 `getLayout(){return this.activePart.getLayout()}` and `applyLayout`; VS Code 1.140.0 1106:182079), Cursor's active part changes only when an editor part takes the focus (17501:84373, 17501:88693), and a group's focus focuses its active editor, so the file or pane in front of the main editor's first group has the keyboard until the chat gets it back; the learner's own Arrange Study Workspace run from the terminal or a view loses its keyboard to the chat the same way (row 647).
 * - `refusedArrangement`: the same borrow of an arrangement or an Application preparation that was refused afterwards: nothing was placed, so the sentence of `arrangement`, which says that Codebook placed its panes, would be untrue (Cycle 0046 row 718).
 * - `unprovenLeftoverProof`: the same proof as `leftoverProof` when the first group did not match the record (the learner resized or rearranged the grid since, or the empty group is the learner's own): the proof focused it and closed nothing, so the sentence of `leftoverProof`, which says that Codebook closed the groups, would be untrue (Cycle 0046 FX-D1-1).
 * - `refusedLeftoverProof`: the same proof as `leftoverProof` when it ended in a refusal after its focus command took the keyboard (the editor refused a group's close, or the grid did not lose that group): the groups were not all closed, so the sentence of `leftoverProof`, which says that Codebook closed them, would be untrue (Cycle 0046 OCR1-2).
 * @example void showPlainNotice(vscode.window, 'information', CHAT_KEYBOARD_RETURNED_MESSAGES.leftoverProof)
 */
export const CHAT_KEYBOARD_RETURNED_MESSAGES = {
  pause: CHAT_EDITOR_TAB_KEYBOARD_RETURNED_MESSAGE,
  leftoverProof:
    'Codebook gave the keyboard back to the chat after it closed the editor groups an earlier window had left, which moved the keyboard to another group. The editor does not tell Codebook whether you were typing in that chat or in the terminal or another view: if you were typing elsewhere, click there to type again.',
  close:
    'Study workspace closed, and Codebook gave the keyboard back to the chat: showing the side bars your Read had hidden took it. The editor does not tell Codebook whether you were typing in that chat or in the terminal or another view: if you were typing elsewhere, click there to type again.',
  arrangement:
    'Codebook placed its panes and gave the keyboard back to the chat. Beside the chat the editor reads and changes the layout of its groups only while one of them has the focus, so a file or pane of the main editor had the keyboard for a moment. The editor does not tell Codebook whether you were typing in that chat or in the terminal or another view: if you were typing elsewhere, click there to type again.',
  refusedArrangement:
    'Codebook could not finish arranging its panes and gave the keyboard back to the chat. Beside the chat the editor reads and changes the layout of its groups only while one of them has the focus, so a file or pane of the main editor had the keyboard for a moment. The editor does not tell Codebook whether you were typing in that chat or in the terminal or another view: if you were typing elsewhere, click there to type again.',
  unprovenLeftoverProof:
    'Codebook gave the keyboard back to the chat after it checked the empty editor groups an earlier window may have left and closed none of them: checking them moved the keyboard to another group. The editor does not tell Codebook whether you were typing in that chat or in the terminal or another view: if you were typing elsewhere, click there to type again.',
  refusedLeftoverProof:
    'Codebook gave the keyboard back to the chat after it could not close the editor groups an earlier window had left: proving them moved the keyboard to another group. The editor does not tell Codebook whether you were typing in that chat or in the terminal or another view: if you were typing elsewhere, click there to type again.',
} as const
/** Workspace-state key that releases before 0.2.201 wrote when Cursor's learner took the Move View step for the Learning summary. It is read only now: nobody can tell whether the learner moved the view or closed the list, so the summary stays in the view there until they choose ({@link SummaryPlaceChoice.place}). */
export const SUMMARY_PLACEMENT_ANSWERED_KEY =
  'codebook.summaryPlacementAnswered.v1'
/** The two buttons of the modal warning that answers a foreign preview tab blocking Open replay; each one retries the open (F158, D33). */
export const FOREIGN_PREVIEW_ACTION = {
  keepOpen: 'Keep Tab Open',
  close: 'Close Tab',
} as const
/** Profile-wide (global state) key that a release before Cycle 0161 wrote after it moved the Learning summary into VS Code's Chat container at the learner's first replay open (F209, D31). It is read only now: a profile that carries it is never moved again by itself, because Codebook cannot tell its own earlier placement from a place the learner chose afterwards (Issue 405, D1, owner decision O2); the learner is asked instead ({@link SUMMARY_IN_CHAT_OFFER}). */
export const SUMMARY_BESIDE_CHAT_MOVED_KEY =
  'codebook.summaryBesideChatMoved.v1'
/**
 * Profile-wide (global state) key holding the one placement status of the Learning summary's own tab in the secondary side bar ({@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS}); a profile that holds no value was never moved by this release (Cycle 0161, Issue 405, D1).
 *
 * One key holds the whole state, so no second key can disagree with it: a write that fails for one value cannot leave another value standing that undoes the learner's placement. The move runs automatically only in a profile with no value, so it runs at most once per profile; a profile whose summary was shown before the learner's first replay open holds {@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.shown} and is offered the move instead. A value this release does not know (a newer Codebook's) is left alone: nothing is moved and nothing is told.
 */
export const SUMMARY_OWN_SIDE_BAR_ENTRY_KEY =
  'codebook.summaryOwnSideBarEntry.v1'
/** The values of {@link SUMMARY_OWN_SIDE_BAR_ENTRY_KEY}, in the order a placement passes through them. */
export const SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS = {
  /** Written, when the profile holds no status and not the older release's flag, the first time the Learning summary view became visible outside the learner's own first replay open (the learner opened its Activity Bar icon, or moved it with the editor's own Move View command, which opens the view where it lands). Codebook cannot tell where the learner left the view, so the learner's first open moves nothing and offers the move instead ({@link SUMMARY_IN_CHAT_OFFER}), in each editor session until a button answers (v9 contract 5A: a manual layout choice is kept). No API reports where a view stands. */
  shown: 'shown',
  /** Written, and read back, before `vscode.moveViews` runs. Found at a later open it means the move gave no answer (the editor ended during it, or the answer was not stored): nobody knows where the summary sits, so the learner is told ({@link SUMMARY_MOVE_UNCONFIRMED_NOTICE}) in each editor session until a button answers, and the move is never run again. */
  pending: 'pending',
  /** Written after `vscode.moveViews` returned. Nothing is moved or told at later opens, and the learner's own place is never changed back. */
  moved: 'moved',
  /** Written when the editor refused or lacked `vscode.moveViews`, or when the profile did not keep {@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.pending}. Each editor session tells the learner once how to place the summary by hand ({@link SUMMARY_MOVE_REFUSED_NOTICE}) until a button answers; the move is never run again. */
  refused: 'refused',
  /** Written after the learner answered a notice: {@link SUMMARY_KEEP_PLACE_ACTION} (nothing is moved), or the Move View list a notice's {@link SUMMARY_PLACEMENT_ACTION} opened. Nothing is moved or told at later opens. */
  answered: 'answered',
} as const
/** One value of {@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS}. */
export type SummaryOwnSideBarEntryStatus =
  (typeof SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS)[keyof typeof SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS]
/** VS Code's internal command that moves views into a container; its argument is {@link SUMMARY_OWN_SIDE_BAR_ENTRY_MOVE_ARGUMENT}. Internal to VS Code, so a missing or refusing command is expected and only reported (F209). */
export const MOVE_VIEWS_COMMAND = 'vscode.moveViews'
/** How long the learner's Open waits for {@link MOVE_VIEWS_COMMAND} to answer: the command answers within milliseconds, and an Open that waited for an editor that never answers would never show the Learning summary. At the bound the Open goes on and the learner is told the move is unconfirmed ({@link SUMMARY_MOVE_UNCONFIRMED_NOTICE}); the profile keeps {@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.pending}, and a late answer changes nothing (Cycle 0161 final-range review). */
export const SUMMARY_MOVE_VIEWS_TIMEOUT_MS = PRESENTATION_READY_TIMEOUT_MS
/**
 * The argument that moves the Learning summary into the empty container `codebookLearningSide` the manifest declares in the secondary side bar: a tab of its own beside the chats, as wide as the column, as the PNG's region 2 shows (Cycle 0161, Issue 405, D1).
 *
 * Why not `workbench.panel.chat` as before: that moved the view into VS Code's Chat container as a pane of about 120-140 px under its Chat view, which hid Open article, the question, the sequence, the steps and I understand this step. Why an empty container: Cursor puts a container with a view in the secondary side bar into its primary side bar as a 120 px Explorer section, so the summary view stays declared in the Activity Bar container `codebookLearning` and only VS Code and Devin Desktop move it (E1, Issue 405).
 */
export const SUMMARY_OWN_SIDE_BAR_ENTRY_MOVE_ARGUMENT = {
  viewIds: ['codebook.learningSummary'],
  destinationId: 'workbench.view.extension.codebookLearningSide',
} as const
/** What a profile the older release moved into VS Code's Chat container, or one whose summary was shown before the learner's first replay open ({@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.shown}), is asked at the learner's replay open, once per editor session and until a button answers, with {@link SUMMARY_OWN_TAB_ACTION} and {@link SUMMARY_KEEP_PLACE_ACTION} as its two buttons. The text claims nothing about where the summary sits now: Codebook cannot tell the older release's move, or a view it never saw placed, from a place the learner chose, and the older move may have been refused (Cycle 0161, Issue 405, D1, R7, owner decision O2). */
export const SUMMARY_IN_CHAT_OFFER =
  'Codebook can give the Learning summary a tab of its own in the secondary side bar, beside the chats, where all of it shows.'
/** The button of {@link SUMMARY_IN_CHAT_OFFER} that answers yes: it runs the move, which writes {@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS} `pending` before it and `moved` or `refused` after it. */
export const SUMMARY_OWN_TAB_ACTION = 'Move to Own Tab'
/** The button of {@link SUMMARY_IN_CHAT_OFFER} that answers no: it writes {@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS} `answered` and moves nothing, so neither the notice nor the move comes again. */
export const SUMMARY_KEEP_PLACE_ACTION = 'Keep Current Place'
/** What the learner of a profile whose move the editor refused or lacked (`vscode.moveViews`) is told, once per editor session until the button answers; its button, {@link SUMMARY_PLACEMENT_ACTION}, opens the editor's own Move View list, because a refused command cannot usefully be run again, and then writes {@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.answered}. */
export const SUMMARY_MOVE_REFUSED_NOTICE =
  'Codebook could not give the Learning summary a tab of its own in the secondary side bar. To place it yourself, choose "New Secondary Side Bar Entry" in the list that opens.'
/** What the learner of a profile whose move gave no answer ({@link SUMMARY_OWN_SIDE_BAR_ENTRY_STATUS.pending} found at a later open) is told, once per editor session until the button answers. It claims nothing about where the summary sits: the move may have finished before the editor ended. Its button is {@link SUMMARY_PLACEMENT_ACTION}, as for {@link SUMMARY_MOVE_REFUSED_NOTICE}. */
export const SUMMARY_MOVE_UNCONFIRMED_NOTICE =
  'Codebook could not confirm that the Learning summary moved into a tab of its own in the secondary side bar. If it is not there, choose "New Secondary Side Bar Entry" in the list that opens to place it yourself.'
/** What the learner is told when the open of a replay brought Run and Debug to the front in the side bar where their Learning summary was in view, once per editor session; {@link SUMMARY_OWN_TAB_ACTION} (VS Code, Devin Desktop) or {@link SUMMARY_PLACEMENT_ACTION} (Cursor) moves the summary. */
export const SUMMARY_COVERED_NOTICE =
  'Run and Debug shows the recorded values where the Learning summary stood. Move the Learning summary to keep both in view.'
/** The Application pane's own title: at its creation, and again when another writer takes its document after a browser replay retitled it (Cycle 0052 task 4). */
export const APPLICATION_PANE_TITLE = 'codebook · Application'
/** The Application pane's title while it shows a browser replay's recorded frames. */
export const RECORDED_APPLICATION_PANE_TITLE = 'codebook · Recorded application'
/** The button of {@link SUMMARY_MOVE_REFUSED_NOTICE} and {@link SUMMARY_MOVE_UNCONFIRMED_NOTICE}; it opens the editor's own Move View list for the Learning summary. */
export const SUMMARY_PLACEMENT_ACTION = 'Move Learning Summary…'
/** The context key the reader turns on in Cursor; while it is on, the manifest shows "Codebook: Move Learning Summary…" in the Learning summary's title and in the Command Palette. */
export const SUMMARY_PLACEMENT_CONTEXT_KEY = 'codebook.learningSummaryMovable'
/** Profile-wide (global state) key of the place the learner chose for the Learning summary in Cursor ({@link SUMMARY_PLACES}); without a value it stands below the application. */
export const SUMMARY_PLACE_KEY = 'codebook.learningSummary.place.v1'
/** The two places of the Learning summary in Cursor: in the Application pane, below the application, or in a view of its own. */
export const SUMMARY_PLACES = { pane: 'pane', view: 'view' } as const
/** Profile-wide (global state) key of the share of the Application pane's height the learner gave the Learning summary in Cursor. */
export const SUMMARY_SHARE_KEY = 'codebook.learningSummary.share.v1'
/** The share the Learning summary takes until the learner moves the divider, and the bounds of a move. */
export const SUMMARY_PART_DEFAULT_SHARE = 0.5
export const SUMMARY_PART_MIN_SHARE = 0.2
export const SUMMARY_PART_MAX_SHARE = 0.8
/** How much one arrow key gives the Learning summary or takes from it. */
export const SUMMARY_PART_SHARE_STEP = 0.05
/** How long closing the reader waits for each pending storage write (saved replay position, archive writes, library queue); a write still pending then keeps running. */
export const READER_CLOSE_STORAGE_TIMEOUT_MS = 5_000
export const STUDY_LAYOUT_STABLE_MISMATCH_MS = 750
/** The height VS Code and Cursor give an editor group at least (their `DEFAULT_EDITOR_MIN_DIMENSIONS`, 220 × 70 px: the tab row and as much again). A hidden editor area reports every stacked group at this height. */
export const EDITOR_GROUP_MINIMUM_HEIGHT_PX = 70
/** The width VS Code and Cursor give an editor group at least (their `DEFAULT_EDITOR_MIN_DIMENSIONS`, 220 × 70 px). Used by {@link hasGroupAtMinimumSize} and {@link spaceGroupsAtOneSize} to keep horizontal splits from collapsing a neighbour on activation. */
export const EDITOR_GROUP_MINIMUM_WIDTH_PX = 220
/** How long a run waits after its window has the focus before it asks again for the output column the editor refused ({@link ProcessOutputTerminalSlot}): the focus the learner's click gives settles first. */
export const RUN_OUTPUT_RETRY_DELAY_MS = 500
/** How many refusals of a run's output column, each in a window that had the focus, make {@link ProcessOutputTerminalSlot} show the output without a reserved column. */
export const RUN_OUTPUT_FOCUSED_REFUSAL_LIMIT = 2
/** How much of a run's output {@link OutputBacklog} keeps while no terminal shows it; the terminal says when the beginning was left out. */
export const RUN_OUTPUT_BACKLOG_MAX_CHARS = 200_000
/** How long the editor's tabs and groups must stay as they are before {@link StudyWorkspace} writes the record of its own groups at the new grid: a run's start and a replay's entry change them several times within a second and write the record themselves. */
export const GRID_RECORD_SETTLE_MS = 1_500
/** The most two editor columns may differ in width for the editor to treat them as evenly spaced and space them evenly again when one comes or goes (`areViewsDistributed`, VS Code 1.151.1); read by {@link columnsWithoutFirst}. */
export const EDITOR_EVEN_COLUMNS_TOLERANCE_PX = 2
/** How long one question for a pane's height waits for the answer. A pane whose document is replaced while it loads loses the question, so it is asked again. */
export const PANE_HEIGHT_READ_TIMEOUT_MS = 150
/** The height HTML gives an iframe nobody laid out (300 × 150): a new pane's document can answer with it before the editor gave the pane its place, so it says nothing of the pane (measured in VS Code 1.151.1). */
export const UNPLACED_IFRAME_HEIGHT_PX = 150
/** The width of such an iframe, which tells it from a page that is really {@link UNPLACED_IFRAME_HEIGHT_PX} high. */
export const UNPLACED_IFRAME_WIDTH_PX = 300
/** The pause before a pane without an answer is asked for its height again: about one frame of the screen. */
export const PANE_HEIGHT_RETRY_DELAY_MS = 16
/** The pause before a pane is asked for its height after a change: one that comes back from behind another tab keeps the size it had there until the editor laid it out, which takes a few frames of the screen. */
export const PANE_HEIGHT_SETTLE_MS = 100
/** How long a new pane may take until its document answers how high it is drawn; the first webview of a window needs the longest. */
export const PANE_HEIGHT_FIRST_ANSWER_TIMEOUT_MS = 1_500

/** The workspace-state key that says whether a replay opened the bottom panel, for the window after a reload ({@link StudyWorkspace}). */
export const REPLAY_PANEL_CLAIM_KEY = 'codebook.replayPanel.v1'
/** The least change of a pane's height that says the bottom panel opened, closed or was resized below it: lower than the lowest panel the editors draw (77 px), more than a tab or status row. */
export const BOTTOM_PANEL_MIN_HEIGHT_CHANGE_PX = 40
/** How often the pane above the bottom panel is asked for its new height after a replay showed its controls there. */
export const BOTTOM_PANEL_PROOF_ATTEMPTS = 8
/** The pause between two of these questions. */
export const BOTTOM_PANEL_PROOF_INTERVAL_MS = 100
/** The editor's Hide Panel. It gives the main editor's active group the keyboard, whoever had it (VS Code 1.151.1 `setPanelHidden`, Cursor alike outside its unified layout). */
export const CLOSE_BOTTOM_PANEL_COMMAND = 'workbench.action.closePanel'
/** The workspace-state key of the height the replay's bottom panel gets back, for the window after a reload ({@link ReplayPanelHeight}). */
export const REPLAY_PANEL_HEIGHT_KEY = 'codebook.replayPanelHeight.v1'
/** How far one of the editor's view height commands moves the border between the editor area and the bottom panel (`BaseResizeViewAction.RESIZE_INCREMENT`, measured in VS Code 1.151.1, Cursor 3.36.4 and Devin Desktop 3.18.13). */
export const PANEL_HEIGHT_STEP_PX = 60
/** The most two readings of one height differ by the editor's rounding to whole screen pixels. */
export const PANEL_HEIGHT_TOLERANCE_PX = 3
/** How long the strip, or the pane above it, may take to show the height a command gave it. */
export const PANEL_HEIGHT_STEP_TIMEOUT_MS = 600
/** How long the end of a window waits until the bottom panel has its earlier height; the record then says it to the next window. */
export const PANEL_HEIGHT_RETURN_TIMEOUT_MS = 1_000
/** Makes the editor area one step higher, and so the bottom panel below it one step lower, whatever has the keyboard. With groups one above the other it resizes the active group instead ({@link isOneRowOfColumns}). */
export const LOWER_BOTTOM_PANEL_COMMAND = 'workbench.action.increaseViewHeight'
/** The way back of {@link LOWER_BOTTOM_PANEL_COMMAND}. */
export const RAISE_BOTTOM_PANEL_COMMAND = 'workbench.action.decreaseViewHeight'
/** Shows the replay's controls in the bottom panel; with `{ preserveFocus: true }` the keyboard stays where it is, also when the panel was hidden (VS Code 1.152 `registerFocusViewAction`). */
export const SHOW_OBSERVED_MOMENTS_COMMAND = 'codebook.observedMoments.focus'
/** The highest title row an editor draws above the views of its bottom panel; measured: 33 to 35 px. */
export const PANEL_TITLE_ROW_MAX_PX = 60
/** Gives the view in front of the secondary side bar the keyboard: the chat, in every supported editor but Cursor. */
export const FOCUS_SECONDARY_SIDE_BAR_COMMAND =
  'workbench.action.focusAuxiliaryBar'
/**
 * The tab input classes of editors besides `TabInputText` and `TabInputWebview`, by the names under which both editors' extension hosts export them on `vscode` (a diff, a custom editor, a notebook and its diff, a terminal in the editor area); a host that exports one of them not is asked for it in vain and skips it. A group that holds such a tab belongs to a part with editors, not to a chat part (Cycle 0046 row 689).
 * Each name must be an export of the editor's API types (`@types/vscode`), so a misspelled name fails the type check instead of being skipped as a missing export (Cycle 0046 T7). The import of those types is erased from the emitted module, which is also loaded where the editor's API does not exist.
 * The editors' runtime-only classes the API types do not name are {@link UNTYPED_EDITOR_TAB_INPUT_KINDS}.
 * @example EDITOR_TAB_INPUT_KINDS.map((kind) => Reflect.get(vscode, kind)) // => [TabInputTextDiff, TabInputCustom, …]
 */
export const EDITOR_TAB_INPUT_KINDS = [
  'TabInputTextDiff',
  'TabInputCustom',
  'TabInputNotebook',
  'TabInputNotebookDiff',
  'TabInputTerminal',
] as const satisfies readonly (keyof typeof vscode)[]
/**
 * The tab input classes of editors that both editors' extension hosts export on `vscode` and build for their tabs although the editor's API types (`@types/vscode`) do not name them: the merge editor, the multi-file diff editor and the interactive window (VS Code 1.142.0 and Cursor 3.23.23 `extensionHostProcess.js`: `TabInputTextMerge`, `TabInputTextMultiDiff` and `TabInputInteractiveWindow` among the API's exports, built by the tab model's `_initInput` from the kinds the workbench's `_editorInputToDto` sends: 3, 11 and 9). A group that holds such a tab belongs to a part with editors, not to a chat part (Cycle 0046 Q7).
 * Read with `Reflect.get` like {@link EDITOR_TAB_INPUT_KINDS}; a host that does not export one skips it. No type check guards these names: they are the hosts' own, as their bundles export them.
 * @example UNTYPED_EDITOR_TAB_INPUT_KINDS.map((kind) => Reflect.get(vscode, kind)) // => [TabInputTextMerge, TabInputTextMultiDiff, TabInputInteractiveWindow]
 */
export const UNTYPED_EDITOR_TAB_INPUT_KINDS = [
  'TabInputTextMerge',
  'TabInputTextMultiDiff',
  'TabInputInteractiveWindow',
] as const
/**
 * The members of a tab's input that say which resource or view the tab shows, read with `Reflect.get` by {@link sameTabTarget}: the resource of a text, custom, notebook or interactive tab (`uri`), the input box of an interactive window (`inputBoxUri`), both sides of a diff (`original`, `modified`), the files of a merge editor (`base`, `input1`, `input2`, `result`), the diffs of a multi-file diff (`textDiffs`, each compared by its own members), the kind of a webview or custom editor (`viewType`) and of a notebook (`notebookType`). A member an input does not have is skipped. The editors give every tab a new object when a group changes, and tabs of different resources can share one label (two `index.ts` of different folders), so these members, not the tab object or its label, tell the tabs apart.
 * @example TAB_INPUT_IDENTITY_FIELDS.map((field) => Reflect.get(diffInput, field)) // => [undefined, undefined, original, modified, undefined, undefined, undefined, undefined, undefined, undefined, undefined]
 */
export const TAB_INPUT_IDENTITY_FIELDS = [
  'uri',
  'inputBoxUri',
  'original',
  'modified',
  'base',
  'input1',
  'input2',
  'result',
  'textDiffs',
  'viewType',
  'notebookType',
] as const
export const PRESENTATION_READING_LIMIT_PX = 10_000_000
export const PRESENTATION_FOCUS_INDEX_LIMIT = 32
export const PRESENTATION_READING_ANCHORS = [
  'title',
  'learning-material',
  'observation',
  'overview',
  'live-content',
  'source-version',
  'flow',
  'moments',
] as const
export const PRESENTATION_READING_DETAILS = [
  'reader-options',
  'presentation-options',
  'playback-options',
  'playback-diagnostics',
  'later-annotations',
  'study-controls',
  'evidence-details',
  'learning-steps-details',
  'replay-more',
] as const
export const PRESENTATION_READING_VISITED = ['source', 'current-file'] as const
export const PRESENTATION_FOCUS_IDS = [
  'previous-moment',
  'next-moment',
  'interpretations',
  'presentation-mode',
  'playback-toggle',
  'playhead',
  'overview-tab',
  'live-tab',
  'recording-tab',
  'understood',
  'learning-step-understood',
  'learning-step-link',
  'learning-step-operation',
  'profiles',
  'studies',
  'delete-study',
] as const
export const PRESENTATION_FOCUS_ACTIONS = [
  'return-wiki',
  'open-article',
  'return-current',
  'continue',
  'stop',
  'retry',
  'reload-recording',
  'source',
  'current-file',
  'run',
  'click',
  'connect',
  'focus-app',
  'focus-context',
  'read-app',
  'read-source',
  'read-context',
  'outline',
  'arrange',
  'enlarge-app',
  'enlarge-context',
  'show-variables',
] as const
/** Native commands the reader's Show Variables control runs in order: open Run and Debug with Variables expanded and focused, then expand its first scope, which holds the recorded values. The two list commands act on the rows of whichever list holds the focus, so they run only once Variables can hold the presented stop's rows and has not listed its values by itself (see {@link SHOW_NATIVE_VARIABLES_SCOPES_TIMEOUT_MS} and {@link SHOW_NATIVE_VARIABLES_VALUES_WAIT_MS}). A host runs only the ones it registers; a host without the first one opens {@link NATIVE_RUN_AND_DEBUG_VIEW_COMMAND} instead. */
export const SHOW_NATIVE_VARIABLES_COMMANDS = [
  'workbench.debug.action.focusVariablesView',
  'list.focusFirst',
  'list.expand',
] as const
/** Longest Show Variables waits, after it focused Variables, for that view to ask for the presented stop's scopes. VS Code 1.140 refreshes a Variables view that missed a stop while hidden 400 ms after it is shown again; its tree holds no row of the stop until then, so list commands that run earlier focus and expand nothing. A view that shows another session never asks, and the wait ends here. */
export const SHOW_NATIVE_VARIABLES_SCOPES_TIMEOUT_MS = 2_000
/** How long Show Variables gives the host's Variables view, once it could ask for the presented stop's scopes, to list the first scope's values by itself before the list commands of {@link SHOW_NATIVE_VARIABLES_COMMANDS} expand that scope. VS Code 1.140 expands it 2 ms after a deferred refresh, and a Variables view opened for the first time in the editor session (which does not expand it) took 60 ms to give its tree the rows the list commands act on. */
export const SHOW_NATIVE_VARIABLES_VALUES_WAIT_MS = 200
/** How many times Show Variables runs the list commands of {@link SHOW_NATIVE_VARIABLES_COMMANDS}, each after {@link SHOW_NATIVE_VARIABLES_VALUES_WAIT_MS} without the values: the second covers a host whose tree had no rows yet at the first. */
export const SHOW_NATIVE_VARIABLES_EXPAND_ATTEMPTS = 2
/** How long the presentation of a replay's first moment waits for the editor to bring Run and Debug forward ({@link ReplayOpenIntents}); an editor that never answers costs the open this second and no moment. */
export const OPENED_REPLAY_VIEW_BOUND_MS = 1_000
/** How long a replay the learner opened gives Variables, once it asked for the stop's scopes, to open the first scope by itself before {@link ReplayOpenIntents} borrows the keyboard for the list commands of {@link SHOW_NATIVE_VARIABLES_COMMANDS}. Longer than {@link SHOW_NATIVE_VARIABLES_VALUES_WAIT_MS}: nobody pressed Show Variables, so a slow editor is waited for before the keyboard is borrowed; both waits stay inside the two seconds an open has for its values. */
export const OPENED_REPLAY_VALUES_WAIT_MS = 600
/** The host's own Run and Debug view command, which Show Variables runs when the host registers no command that focuses Variables. VS Code 1.140 and Cursor 3.23 register `workbench.debug.action.focusVariablesView` (the view's own focus command; a `workbench.debug.variablesView.focus` does not exist in either). */
export const NATIVE_RUN_AND_DEBUG_VIEW_COMMAND = 'workbench.view.debug'
/** Selects the current native debugger model without moving editor keyboard focus; {@link ReplayDebugger} uses it only while its historical session remains the active owner. */
export const NATIVE_DEBUG_FOCUS_SESSION_COMMAND =
  'workbench.action.debug.focusProcess'
/** What Show Variables tells the learner when the host registers neither a Variables focus command nor {@link NATIVE_RUN_AND_DEBUG_VIEW_COMMAND}. */
export const SHOW_NATIVE_VARIABLES_MANUAL_STEP =
  'Open Run and Debug and expand Variables to see the recorded values.'
export const PRESENTATION_MODE_IDS = [
  'study-workspace',
  'living-book',
  'guided-walkthrough',
] as const
/** The only layout a command or agent may still select; Living book and Guided walkthrough are retired and stay only in a reader whose saved preference still names one. */
export const SELECTABLE_PRESENTATION_MODE = 'study-workspace'
/** What an agent reads when it asks for a retired layout through `codebook_presentation`. */
export const RETIRED_PRESENTATION_REFUSAL =
  'The Living book and Guided walkthrough layouts are retired. Select study-workspace; focus, restore and save-preference still accept the mode the reader reports.'
export const STUDY_PRESENTATIONS = {
  'study-workspace': {
    title: 'Study workspace',
    description: 'Application beside source, with explanation alongside.',
    appColumn: 1,
    sourceColumn: 2,
    contextColumn: 3,
    layout: {
      orientation: 0,
      groups: [{ size: 0.35 }, { size: 0.35 }, { size: 0.3 }],
    },
  },
  'living-book': {
    title: 'Living book',
    description: 'Read the explanation with application and source beside it.',
    appColumn: 2,
    sourceColumn: 3,
    contextColumn: 1,
    layout: {
      orientation: 0,
      groups: [
        { size: 0.6 },
        { size: 0.4, groups: [{ size: 0.5 }, { size: 0.5 }] },
      ],
    },
  },
  'guided-walkthrough': {
    title: 'Guided walkthrough',
    description:
      'Follow application and source side by side, with explanation below.',
    appColumn: 1,
    sourceColumn: 2,
    contextColumn: 3,
    layout: {
      orientation: 1,
      groups: [
        { size: 0.55, groups: [{ size: 0.5 }, { size: 0.5 }] },
        { size: 0.45 },
      ],
    },
  },
} as const
/**
 * The name of the Study pane's button that restores the Study layout; the pane writes the same words ({@link STUDY_PRESENTATIONS} title) when it shows the mode, and every agent-facing recovery sentence ({@link PLACEMENT_REFUSED_RECOVERY}) must name exactly this control.
 * @example `Choose ${STUDY_RESTORE_CONTROL_LABEL} in the Study pane`
 */
export const STUDY_RESTORE_CONTROL_LABEL = `Restore ${STUDY_PRESENTATIONS['study-workspace'].title} layout`
// Allow native pixel rounding, not learner-selected split ratios.
export const EDITOR_LAYOUT_ROUNDING_FRACTION = 0.005
export const MAX_UI_TEXT_CHARS = 8_192
/** The most characters of a failure's cause a tooltip, a notification or an MCP message of the test replay shows; the Output › Codebook entry keeps the whole sanitized cause ({@link sanitizeCause}). */
export const UI_CAUSE_MAX_CHARS = 300
/** The most characters of the preload's error message a Next library redirect refusal quotes. */
export const NEXT_LIBRARY_REDIRECT_CAUSE_MAX_CHARS = 300
export const STUDY_SOURCE_SCHEME = 'codebook-source'
/** The first path segment of a test replay's recorded-source slot ({@link nodeSourceSlotPath}): one Codebook-owned source document per opened test replay, whose text follows the selected moment (DS5). */
export const NODE_SOURCE_SLOT_PATH_ROOT = 'node-history-slot'
/** How many hex characters of the source file's folder hash {@link nodeSourceSlotPath} puts between the study id and the tab title, so two files of the same name in different folders get different slots (F200). */
export const NODE_SOURCE_SLOT_DIRECTORY_HASH_CHARS = 12
/** How long a test replay's recorded-source slot may take to show a selected moment's bytes before it is asked to read them again; the slot keeps its loading text meanwhile, never the earlier moment, and the selection is not failed by this bound alone ({@link NODE_HISTORY_SLOT_DEADLINE_MS} fails it) (EN8). */
export const NODE_HISTORY_TRANSITION_BOUND_MS = 1_000
/**
 * How long a test replay's recorded-source slot keeps the earlier stop's bytes after the selection left that stop, so no native view still drawing the earlier stop sits beside the next moment's bytes (F385, F387).
 * The native view that redraws after the leave is the Call Stack: VS Code's applies the debugger's `continued` in a 50 ms scheduler (`CallStackView.onCallStackChangeScheduler`) followed by the thread and stack requests, and Cursor's is slower. The value was set for the slot's CodeLens as well, which the editor refreshed at least 250 ms after a provider change (`LanguageFeatureDebounceService.for(codeLensProvider, 'CodeLensProvide', { min: 250 })`, 1.143.0); that lens is gone (Cycle 0052 task 1), and the 300 ms that N50 and N51 verified natively are kept. The bytes change once, after it.
 */
export const NODE_HISTORY_LEAVE_SETTLE_MS = 300
/** One deadline over a test replay's whole recorded-source show: the document's open, its show, the wait for its bytes and the close of the earlier slot tab. When it passes first, the moment reports its `history-source` row and releases Play's pending selection (closure rule 7 of #118). */
export const NODE_HISTORY_SLOT_DEADLINE_MS = 5_000
/** How long closing the reader waits for the reader position writes of a test replay that are still running (F197): a write that has not returned by then is left to finish in the background, so a stuck disk cannot hold the close. */
export const NODE_HISTORY_POSITION_DRAIN_MS = 2_000
/** Registered view types of the editor panes Codebook creates: Application, Study and Repository Wiki. */
export const CODEBOOK_PANE_VIEW_TYPES: readonly string[] = [
  'codebook.scopedBrowser',
  'codebook.studyContext',
  'codebook.repositoryWiki',
]
/** Prefix the editor's main thread puts before a webview's registered view type when the tab model reports it. */
export const MAIN_THREAD_WEBVIEW_PREFIX = 'mainThreadWebview-'
export const REPOSITORY_SOURCE_SCHEME = 'codebook-repository-source'
export const REPOSITORY_READER_DEBOUNCE_MS = 150
/** Bounds the current-document acknowledgement before {@link RepositoryReader.open} hands native input to the Wiki. */
export const REPOSITORY_READER_READY_TIMEOUT_MS = PRESENTATION_READY_TIMEOUT_MS
export const REPOSITORY_VISITED_CITATIONS_LIMIT = 512
export const REPOSITORY_NARROW_WIDTH_PX = 800
// Intro, citations, observations and learner progress complement authored article sections.
export const REPOSITORY_FIXED_READING_SECTIONS = 4
export const RECORDING_VERSION = 1
export const RECORDING_DIRECTORY = 'recordings.v1'
export const CONFIGURED_RECORDING_VERSION = 2
export const CROSS_RUNTIME_RECORDING_VERSION = 3
export const CONFIGURED_RECORDING_DIRECTORY = 'recordings.v2'
export const RECORDING_STORAGE_FORMATS = [
  { version: CROSS_RUNTIME_RECORDING_VERSION, directory: 'recordings.v3' },
  {
    version: CONFIGURED_RECORDING_VERSION,
    directory: CONFIGURED_RECORDING_DIRECTORY,
  },
  { version: RECORDING_VERSION, directory: RECORDING_DIRECTORY },
] as const
/** The folder of the learning directory that keeps, for each recording a run still writes, the full identity of the editor process that writes it (`<study id>.json`, the record of the storage lock: machine, boot and process start); outside every recording folder, because 0.2.29.0 refuses a recording whose header or folder holds anything it does not know, and it reads no other folder of the learning directory ({@link recordingOwnerRecordPath}). */
export const RECORDING_OWNERS_DIRECTORY = 'recording-owners'
/** How many clock ticks a second has in the start time Linux writes for a process (`USER_HZ`, field 22 of `/proc/<pid>/stat`): 100 on every architecture this extension runs on. */
export const LINUX_CLOCK_TICKS_PER_SECOND = 100
export const RECORDING_HEADER_FILE = 'header.json'
export const RECORDING_JOURNAL_FILE = 'frames.jsonl'
export const RECORDING_SEAL_FILE = 'sealed.json'
export const RECORDING_CONTEXT_FILE = 'context.json'
// Ten minutes at 20 fps, plus explicit phase captures; pending-write memory remains independently bounded.
export const MAX_RECORDING_FRAMES = 12_100
export const MAX_RECORDING_PNG_BYTES = 536_870_912
export const MAX_RECORDING_PENDING_BYTES = 8_388_608
export const MAX_RECORDING_JOURNAL_BYTES = 8_388_608
export const RECORDING_TERMINAL_RESERVE_BYTES = 16_384
export const RECORDING_REASON_LIMIT_CHARS = 1_024
// How many characters of an interrupted or partial test replay's reason the Study section shows on its one line.
export const NODE_CAPTURE_REASON_LIMIT_CHARS = 240

/** The UTF-16 code units of a surrogate pair's first (high) half; a high unit followed by a low one is one code point ({@link isSurrogatePairAt}). */
export const HIGH_SURROGATE_FIRST_UNIT = 0xd800
export const HIGH_SURROGATE_LAST_UNIT = 0xdbff
/** The UTF-16 code units of a surrogate pair's second (low) half. */
export const LOW_SURROGATE_FIRST_UNIT = 0xdc00
export const LOW_SURROGATE_LAST_UNIT = 0xdfff
export const MAX_RECORDING_CONTEXT_BYTES = 8_388_608
export const MAX_RECORDING_HEADER_BYTES = 65_536
export const MAX_RECORDING_TOTAL_BYTES = 570_425_344
export const MAX_RECORDING_METADATA_FILES = 8
/** How many times `RecordingStore.inventory` lists a recording's folder again after one of the store's temporary files of that folder vanished during a scan (its write renamed it into place or removed it, so the scan may have missed the file it became; Cycle 0165). No such scan answers, the last one included: after the bound the inventory fails with the last scan's ENOENT as it came. A save renames its temporary file once, so three fresh listings outlast a context save, a seal and a header write landing in the same moment; a failure needs a different temporary file to vanish in each of four scans in a row, and the read-back then fails as an unreadable recording rather than answer a count it cannot trust. */
export const MAX_RECORDING_INVENTORY_RESCANS = 3
export const RECORDING_SAMPLE_INTERVAL_MS = 50
export const RECORDING_FRAME_PAGE_SIZE = 100
/** How many saved browser recordings one page of the library names to a chat ({@link readLibraryPage}): with the longest titles the page stays under {@link CHAT_ANSWER_LIMIT_BYTES}. */
export const SAVED_LIBRARY_PAGE_SIZE = 8
export const MAX_RECORDING_DIMENSION_PX = 4_096
export const PNG_HEADER_BYTES = 24
export const PNG_WIDTH_OFFSET = 16
export const PNG_HEIGHT_OFFSET = 20
export const PNG_SIGNATURE_HEX = '89504e470d0a1a0a0000000d49484452'
export const PLAYBACK_TICK_INTERVAL_MS = 50
/** How long an explicit move within a loaded recording waits for the next frame's bytes with the shown pixels untouched before the Application pane blanks to its loading line; a frame read that passes it hides the page, a read that ends sooner swaps the pixels without a dark frame (F3, D29). */
export const PLAYBACK_FRAME_READ_BOUND_MS = 1_000
/** The longest Play waits between two events of a test replay, however far apart the journal recorded them (the test ran unrecorded between stops). */
export const NODE_HISTORY_PLAY_MAX_DWELL_MS = 1_500
export const PLAYBACK_PREFERENCE_FILE = 'playback.v1.json'
export const PLAYBACK_PREFERENCE_LIMIT_BYTES = 65_536
/** Converts milliseconds to the seconds that playback labels, seek steps and run failure texts name. */
export const MILLISECONDS_PER_SECOND = 1_000
/** Converts seconds to the minutes the help names for the saved-session confirmation wait. */
export const SECONDS_PER_MINUTE = 60
export const PLAYBACK_PAGE_STEP_MS = 10_000
export const REPLAY_VIEWPORT_RECEIPT_LIMIT = 12
export const REPOSITORY_GIT_TIMEOUT_MS = 5_000

/** How many `package.json` files the search for apps reads at most, those nearest to the root first. It keeps a `codebook_status` short: past it the list says `manifest-cap` with the way to name an app by its folder. 10,000 small files take about two seconds on a busy laptop, inside the five of the search ({@link REPOSITORY_GIT_TIMEOUT_MS}), and only collections of thousands of separate packages hold more. */
export const NEXT_PACKAGE_DISCOVERY_MANIFEST_LIMIT = 10_000
/** How many bytes of one `package.json` the discovery reads; a larger manifest is skipped. */
export const NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES = 256 * 1024
/** How many apps of one kind (Next, Vite, react-scripts, Expo, WXT, plain pages) `codebook_status` lists at most, those nearest to the root first. It keeps the answer small enough for a chat to read whole; past it the list says `limit` with the way to name an app by its folder. */
export const NEXT_PACKAGE_DISCOVERY_APP_LIMIT = 50
/** How many manifests the discovery works on at once. */
export const NEXT_PACKAGE_DISCOVERY_CONCURRENCY = 8
/** The output cap of one `git ls-files` of a search by file name; an overflow ends the search as `git-failed`. It bounds the extension host's memory: 32 MiB holds the paths of about 400,000 files, which only the HTML of generated documentation comes near. */
export const NEXT_PACKAGE_DISCOVERY_GIT_BYTES = 32 * 1024 * 1024
/** The `maxBuffer` of the one `git rev-parse --show-toplevel` that decides where the opened folder lies (a path, far below this). */
export const REPOSITORY_GIT_TOPLEVEL_BYTES = 65_536
/** How long a refusal waits for the discovered `packageRoot` suggestions. */
export const NEXT_PACKAGE_SUGGESTION_TIMEOUT_MS = 2_000
/** How many discovered `packageRoot` values a refusal carries as `details.suggestions`. */
export const NEXT_PACKAGE_SUGGESTION_LIMIT = 5

/** The bound of the repository revision read a server history's header carries: a slow Git costs the header its revision (read as unknown), never the history. */
export const REPOSITORY_REVISION_BOUND_MS = 500
/** How long one Git command may take that lists the repository's files, for the source catalog ({@link RepositorySourceService}) and for the files added since a Wiki was made ({@link inspectDeepWikiFreshness}). It ends a wait on a disk or a network share that never answers; the chat and the Wiki's label then say that the time passed. A list of a million names takes Git about a second, so only such a disk needs longer. */
export const REPOSITORY_LISTING_TIMEOUT_MS = 30_000
/** The most bytes Git may answer with for one of those lists. The extension host holds the text in memory, several times over while a list of names is made from it: with 123 MB of names the process grew for a moment to about 1.2 GB. A longer list is refused whole, and the refusal names this number. It holds a million names of 130 characters. */
export const REPOSITORY_GIT_LIMIT_BYTES = 134_217_728

/** The most tracked files that a source list takes apart into names. It protects the same memory and the chat's wait: a list of a million made-up files took 2.5 seconds, one of 250,000 took one. A repository above it is refused whole, never listed in part, and the refusal names this number; a file is still read by its path. The largest public repositories track some hundred thousand files. */
export const REPOSITORY_MAX_TRACKED_FILES = 1_000_000
export const REPOSITORY_SOURCE_PAGE_SIZE = 100
export const REPOSITORY_PATH_LIMIT_CHARS = 512
/** The most bytes of one cited source, in every language. Its whole text is held in the memory of the extension host, copied into every revision of an article that cites it and into every saved replay; a larger file is refused with this number. Few files that people write are larger. */
export const REPOSITORY_SOURCE_LIMIT_BYTES = 1_048_576
/** The most bytes of a source that one answer gives without a range. A chat that gets more at once loses what it read before; for a longer file the answer says to ask for lines ({@link sourceRangeOf}). */
export const SOURCE_WHOLE_ANSWER_LIMIT_BYTES = 262_144
/** The most lines one `codebook_source` answer gives of a range. */
export const SOURCE_RANGE_MAX_LINES = 2_000
/** Said where an agent reads source text before it cites lines or declares a stop (the description of `codebook_source`, the source-only help and the repository-browser help), so it takes each line from Codebook's numbered copy, the answer's one copy of the lines, instead of counting lines. */
export const NUMBERED_SOURCE_LINES_HELP =
  "numberedText gives the source's lines once, each after its one-based number and a tab: take the line of every citation and every stop from it instead of counting lines."
/** Said where an agent reads the inspection rule before it declares a stop (the description of every `inspections` field of `codebook_start` and the repository-browser help's `inspections`), so it knows that Codebook requests a stop whose own line declares a binding it requires after that declaration's statement, when the stop stays on its line instead, when a partly scanned server stop whose module is not loaded is refused at its arming ({@link ConfiguredBrowserRun.armsInsideDeclarationUnasked}), and what to require for the state before that line. */
export const SELF_DECLARED_BINDING_HELP =
  "A required value is read when the debugger pauses, before the stop's line runs, so a binding that the stop's own line declares has no value there; Codebook then requests the stop on the first line within the stop's citation that can pause after the statement that line begins, and names that line in the inspection's armed and place, so require a value that already exists before the stop's line when you want the state before that line runs; when no later line of the citation can pause, the statement does not end within the citation, Codebook does not recognize the declaration (it reads only the first const or let with an initializer on the stop's line, not a pattern over several lines or a second declarator), or the sealed map is too large to scan completely and the debugger lists no place after the statement where it can pause, the stop stays on its line and the reason of its missing value names the line to follow; a server stop in such a map whose module the server has not loaded when the stop is armed cannot be asked for that place, so it is refused when it is armed, before its breakpoint is set, and its failure names the first line after the statement; when you know the statement spans several lines, declare the stop on a statement after it."
/** Said where an agent reads the inspection rule before it declares a stop (the description of every `inspections` field of `codebook_start` and the repository-browser help's `inspections`, each right after the sentence about a binding the stop's own line declares), unconditionally, and in the reason of a missing required value whose first name V8 answered as not defined in the paused frame (`ReferenceError: <name> is not defined`) when no getter refusal or self-declared-binding hint names the cause ({@link requiredInspectionReason}), so it knows that V8 keeps in a callback's scopes only the callback's parameters, its own bindings and the outer names its code uses, and what to require instead. A required value that is in scope but unbounded, or whose member read threw (a `TypeError`), is explained without it. No code decides whether a stop is inside a callback: the reason adds the sentence only on the debugger's own answer that the name is not defined there. */
export const CALLBACK_SCOPE_HELP =
  "A stop inside a callback (a function passed to map, forEach or then, or an event handler) reads that callback's parameters, the bindings its own body declares and those names of the enclosing functions that the callback's own code uses; an outer name the callback does not use can be unavailable there, so require a name the callback uses, declare the outer value optional (required: false), or declare a stop on a line of the enclosing function for it."
/** Said where an agent reads what refuses a run (the `recovery` of the repository-browser help and of the node-test help), so it knows that a start saves no document, that a cited source open in the editor with other text refuses the start before anything runs and ends a run that is already going ({@link assertConfiguredSourceDocuments}), and what the learner and it do then. */
export const OPEN_CITED_SOURCE_HELP =
  'Codebook starts its debuggers without saving a document of the learner, and a start is refused with SOURCE_CHANGED, before the application, the test, the browser or a debugger is started, while a cited source is open in the editor with text that differs from the text the article cites, and a run that is already going ends with it at its next stop at the latest (a document that is only marked as modified and holds the cited text refuses and ends nothing): the message names the file, so ask the learner to save it, then read the source again and publish the article again, or to revert it, and start a new run.'
/** The most node ids a refused start names of the revision it selected, before the rest is counted ({@link describeMissingBookNode}). */
export const MISSING_BOOK_NODE_IDS_NAMED_LIMIT = 5
/** The files a debugger of Codebook can pause in, by extension; an article cites every other text file too. A file without an extension can be a Bash script, so the run's own check judges it ({@link assertPausableStops}). `.html` holds the inline scripts of a plain page. */
export const PAUSABLE_SOURCE_EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.svelte',
  '.vue',
  '.astro',
  '.html',
  '.rs',
  '.swift',
  '.php',
  '.sh',
  '.bash',
]
/** Extensions that are known to be code. A new file with one of them is source of every Wiki, also of one that indexes no file of its kind yet, such as the first Swift file of a project; every other kind is source where the Wiki indexes it ({@link wikiSourceExtensionsOf}). The same list as `CODE_FILE_EXTENSIONS` of the bundled renderer (`skills/codebook/render-wiki.mjs`), which runs without this extension; a test compares both. */
export const WIKI_CODE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.astro',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.kts',
  '.rb',
  '.php',
  '.cs',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.scala',
  '.sh',
] as const
export const WIKI_QUESTION_LIMIT_CHARS = 2_000
/** The largest source a Wiki question reads, the same bound as {@link REPOSITORY_SOURCE_LIMIT_BYTES}. */
export const WIKI_SOURCE_LIMIT_BYTES = 1_048_576
/** The bytes read of a file without an extension to see whether its first line marks a script; a `#!` line is far shorter. */
export const WIKI_FIRST_LINE_LIMIT_BYTES = 256
/** The longest line, in characters, a Wiki question's excerpt shows; the rest is cut, so a file written on one line cannot fill the prompt. */
export const WIKI_CONTEXT_LINE_MAX_CHARS = 1_000
/** The shortest cut of a line that excerpts too large for the prompt come down to, by halves. */
export const WIKI_CONTEXT_LINE_MIN_CHARS = 62
export const WIKI_SOURCE_MATCH_LIMIT = 6
export const WIKI_ROUTE_CANDIDATE_LIMIT_BYTES = 98_304
/** The most UTF-8 bytes of the `Declared names: {…}` line of the request that chooses the files of a Wiki question: an eighth of the largest request ({@link WIKI_CURSOR_PROMPT_LIMIT_BYTES}), beside the list of {@link WIKI_ROUTE_CANDIDATE_LIMIT_BYTES} and the question. Sources whose names have no room are offered by their path alone. */
export const WIKI_ROUTE_DECLARED_NAMES_LIMIT_BYTES = 16_384
/** The UTF-8 bytes kept free for the instructions of a Wiki route request beside its lists and questions. */
export const WIKI_ROUTE_INSTRUCTIONS_LIMIT_BYTES = 2_048
/** The most code identifiers a Wiki route reply, or the question itself, may name for choosing excerpt lines; more are ignored. */
export const WIKI_ROUTE_TERM_LIMIT = 8
/** The longest code identifier, in characters, a Wiki route reply or the question may name; a longer one is ignored. */
export const WIKI_ROUTE_TERM_MAX_CHARS = 64
/** The shortest code identifier, in characters, a Wiki route reply or the question may name; a one-character name would match most lines of a file, so it is ignored, as the question's own one-character words are. */
export const WIKI_ROUTE_TERM_MIN_CHARS = 2
/** The characters of a Wiki page's first paragraph its route guide entry keeps, enough to say what the page explains. */
export const WIKI_PAGE_GUIDE_SUMMARY_CHARS = 240
/** The characters of a Wiki page's title its route guide entry keeps, so one generated title cannot fill a route request. */
export const WIKI_PAGE_GUIDE_TITLE_CHARS = 120
/** The characters of a Wiki page's article the route guide reads for its first paragraph, from the paragraph's start: a paragraph that never closes, or holds markup a browser would not read, then costs a bounded scan on every question instead of one over the whole article. */
export const WIKI_PAGE_GUIDE_SCAN_CHARS = 4_096
/** The characters of an inline editor source link's query the route guide reads for the link's `path`, enough for a root, a path, a line and a hash; a longer run stops there, so one link costs a bounded read. */
export const WIKI_PAGE_GUIDE_LINK_QUERY_CHARS = 2_048
/** The sources each page offers in a Wiki route request at first; the number doubles while every page still fits {@link WIKI_ROUTE_CANDIDATE_LIMIT_BYTES}. */
export const WIKI_PAGE_ROUTE_FIRST_SOURCES = 4
/** The most UTF-8 bytes of the lines a Wiki question brings of its chosen files at first: half of what one request takes ({@link WIKI_CURSOR_PROMPT_LIMIT_BYTES}), so the definitions and the files the model asks for next have room. A file that does not fit is sent in part, and the page says how many of its lines were read. */
export const WIKI_WIDER_EXCERPTS_LIMIT_BYTES = 65_536
/** The same once the model asked to read more, below {@link WIKI_EXCERPTS_LIMIT_BYTES} with room for definitions. */
export const WIKI_WANTED_EXCERPTS_LIMIT_BYTES = 98_304
/** The part of the room left, as a divisor, that the block of code around one matching line may take of a file that does not fit whole. The outermost block is often the whole file; with a quarter each, the best match gets the most and some ten others still get a block. */
export const WIKI_BLOCK_ROOM_SHARE = 4
/** The part of the whole room, as a divisor, that a file which does not fit whole keeps from the files after it: an eighth of 64 KB is some 200 lines, so a file the reader named never drops out of its own answer. */
export const WIKI_CUT_FILE_ROOM_SHARE = 8
/** The most names of the quoted code whose definitions a Wiki question looks for, those nearest to the question first. It bounds time: each name is looked for in every source of the Wiki, and the editor's extensions wait meanwhile. A name behind it is not looked for; the model can ask for it. */
export const WIKI_QUOTED_NAME_LIMIT = 48
/** The most UTF-8 bytes of the definitions a Wiki question brings on top of the lines chosen for it: an eighth of the largest request ({@link WIKI_CURSOR_PROMPT_LIMIT_BYTES}), and an eighth of a smaller one, so what the question asks about keeps its room. A definition that does not fit is named to the model and on the page as not read. */
export const WIKI_DEFINITIONS_LIMIT_BYTES = 16_384
/** The most names one sentence under a Wiki answer lists before it counts the rest. */
export const WIKI_READING_NOTE_NAME_LIMIT = 5
/** The most characters of an answer a Wiki question shows. It ends a model that does not stop, and keeps the 20 turns of a conversation within {@link WIKI_CONVERSATION_LIMIT_BYTES}; some 2,000 words are more than an answer needs. The learner sees a longer one up to here, with a sentence that says it was cut ({@link cutWikiAnswer}). */
export const WIKI_ANSWER_LIMIT_CHARS = 12_000
/** The most files, places and names a Wiki question's model may ask to read before it answers; it may ask once. */
export const WIKI_WANTED_READING_LIMIT = 4
/** The most lines of one place a Wiki question's model asks to read: four of them fit beside what it read before. */
export const WIKI_WANTED_PLACE_LINE_LIMIT = 200
/** The most files a word brings that a Wiki question's model asks to read and no file declares. */
export const WIKI_WANTED_WORD_FILE_LIMIT = 2
/** How often in one question a model may ask to read more: a second look is for what the first one showed to be elsewhere. */
export const WIKI_WANTED_READING_ROUNDS = 2
/** The most words of a Wiki question that are listed with the files holding them, the rarest first, the files listed for each, and the shortest word. */
export const WIKI_RARE_WORD_LIMIT = 8
export const WIKI_RARE_WORD_FILE_LIMIT = 4
export const WIKI_RARE_WORD_MIN_CHARS = 3
/** The smallest request, in UTF-8 bytes, in which a Wiki question's model may ask to read more; a model that takes less has no room for it. */
export const WIKI_READING_PROMPT_MIN_BYTES = 32_768
/** The most UTF-8 bytes of the list of files a Wiki question's model may ask to read. */
export const WIKI_READABLE_PATHS_LIMIT_BYTES = 8_192
/** How long one Cursor Agent request of a Wiki question may run. It ends an agent that hangs, which writes nothing the page could show; the learner reads that Cursor Agent timed out and may ask again. The largest request has a fixed size ({@link WIKI_CURSOR_PROMPT_LIMIT_BYTES}), and a slow model was measured to need two and a half minutes for one near it: twice that. */
export const WIKI_CURSOR_REQUEST_TIMEOUT_MS = 300_000
/**
 * The Cursor CLI permissions file a Wiki question's temporary workspace holds (`.cursor/cli.json`): every read, write, shell, fetch and MCP tool is denied, so the question agent answers only from the excerpt Codebook sends.
 *
 * Cycle 0125 C1: in Cycle 0124 the question agent read other checkouts and the installed skill outside the opened project. The rules use Cursor CLI's documented formats (`Read(pathOrGlob)`, `Write(pathOrGlob)`, `Shell(commandBase)`, `WebFetch(domain)` and `Mcp(server:tool)`, where `Mcp(*:*)` is every tool of every server; https://cursor.com/docs/cli/reference/permissions). They were verified with cursor-agent `2026.11.11-043ef28` (Issue #320 bounded experiment E0: Read answered "Permission denied" and a shell fallback "Command blocked by permissions configuration"; criterion 6's E1 probes cover the rest), so a Cursor CLI update calls for a native recheck.
 */
export const WIKI_CURSOR_QUESTION_PERMISSIONS = {
  permissions: {
    allow: [],
    deny: [
      'Read(**)',
      'Read(/**)',
      'Write(**)',
      'Write(/**)',
      'Shell(*)',
      'WebFetch(*)',
      'Mcp(*:*)',
    ],
  },
} as const
/**
 * The second permissions file a Wiki question's temporary workspace holds (`.grok/config.toml`), for the Cursor CLI whose engine is Grok Build.
 *
 * That CLI (`Grok 2.0.25`, 2026-12-24) reads {@link WIKI_CURSOR_QUESTION_PERMISSIONS} only in part: Read, Shell and WebFetch rules held, while web search, file listing outside the workspace, subagents and the learner's own MCP servers still ran. With this file beside it every one of them was denied and a plain question was still answered. Older CLIs ignore the file. A Cursor CLI update calls for a native recheck, as for the first file.
 */
export const WIKI_CURSOR_QUESTION_ENGINE_CONFIG = `[permission]
deny = ["WebSearch", "WebFetch", "Read", "Grep", "Edit", "Bash", "MCPTool"]
`
/**
 * What a Wiki question adds to the environment of the Cursor CLI: the one built on Grok Build then leaves out the skills of `~/.cursor` and `~/.claude`, Codebook's own among them, which made the model announce that it reads them before it answered.
 *
 * Its guide names both switches, and `inspect` of 2.0.25 shows them as taken from the environment; whether a run obeys them needs a native check. Older CLIs ignore them, where a flag they do not know would end the call.
 */
export const WIKI_CURSOR_QUESTION_ENVIRONMENT = {
  GROK_CURSOR_SKILLS_ENABLED: 'false',
  GROK_CLAUDE_SKILLS_ENABLED: 'false',
} as const
/** The fewest characters of a hidden part of a source, or of one hidden word, that the words of a Wiki figure must not repeat: shorter ones, such as `abc1`, stand in any sentence by chance. */
export const WIKI_HIDDEN_VALUE_MIN_CHARS = 6
/** The fewest characters of a hidden value that is looked for in the other lines, files and versions of a page's figures: fewer stand in any line. */
export const WIKI_HIDDEN_CODE_VALUE_MIN_CHARS = 3
export const WIKI_CURSOR_TERMINATION_GRACE_MS = 5_000
/** How long a Cursor Wiki update's agent gets to stop by itself when the editor window closes, before its process group is killed; well below the few seconds the extension host itself has left. */
export const WIKI_CURSOR_SHUTDOWN_GRACE_MS = 2_000
/** The abort reason a closing editor window gives a Wiki update run, so the Cursor agent gets {@link WIKI_CURSOR_SHUTDOWN_GRACE_MS} instead of the learner's cancel grace. */
export const WIKI_UPDATE_WINDOW_CLOSING_ABORT_REASON = 'WikiUpdateWindowClosing'
/** File name of the manifest the Wiki publisher writes into an output or candidate folder. */
export const WIKI_MANIFEST_FILE = 'codebook-wiki.json'
/** File name of a generated Wiki's overview page: the page the browser entry opens, the one every Wiki owns and the one a request without a page falls back to. */
export const WIKI_ENTRY_FILE = 'index.html'
/** How deep the syntax of a script may be nested to be read. The readers of a figure walk it by calls, and a sum of 3,000 names is the first that overflows the stack of Node 24 in one of them; the deepest of 7,443 scripts of ten projects has 77 levels. */
export const SCRIPT_SYNTAX_MAX_DEPTH = 1_000
/** The SHA-256 hashes (base64), as a Content-Security-Policy names them, of the inline scripts the publisher's page shell carries: the Wiki reader lets exactly these inline scripts of a page run, so a script written straight into a page file runs nowhere on the reader's origin. A shell whose script changes adds its hash here, and older ones stay, so the Wikis earlier builds published keep their theme button and their offline note. */
export const WIKI_SHELL_SCRIPT_HASHES: readonly string[] = [
  // Every shell from the first reader (0.2.12.0) until Cycle 0046 D2.
  'yZ7XQG21AcjN1eDrvBaukNy20JSJCNwWq5GLQSr8J3s=',
  // The shell since Cycle 0046 D2: its offline note goes to the question status line.
  'IQM/39cvrMJGhTu7L3jOcv4X2HfR2w4pg1fpcbs7+lE=',
  // The shell since Cycle 0055 3b: its offline note names Codebook: Open LLM Wiki in Browser.
  'GoGWOnobpjAQPs0FqLJ0VBDun38ornPsvhcQ6D2WJxI=',
  // The shell since Cycle 0214: a field above the chapter list finds the headings of all pages.
  'rlXOXAU6GL3z297hQbhJwGffqesrVDcthGl7PGPsdKI=',
  // The two scripts of the shell since Cycle 0209: the one in the head sets the theme before the page is drawn, and the field above the chapter list finds a section by the files it cites too.
  'Ev9FlG2ow6jTOdDV3N7XfasRFO6nfhkfaugjKDFySu4=',
  'erzWsfPvWSeYYofg9/xp+qptva4KNuOfv342eXyXpyQ=',
]
/**
 * The SHA-256 hashes (base64) of the inline scripts a published page with figures carries after the shell's own, one for each family of `explainer-families.mjs` that the page needs. The Wiki reader lets exactly these run beside {@link WIKI_SHELL_SCRIPT_HASHES}; each works without the others. A new family adds one line.
 * A changed script adds its hash here and older ones stay, so the figures of Wikis published earlier stay operable. To stop a script found unsafe later, take its hash off this list: the reader then refuses it, its pages show each figure's first state with a sentence that names the newest Codebook, and the next update of the Wiki prints them with the current script.
 */
export const WIKI_FIGURE_SCRIPT_HASHES: readonly string[] = [
  // Decision Table, Code Step Tour and Numbered Callouts (Cycle 0198).
  'GGDgTJ/JBLbBX0GV8Cg8pUlsxnB7ebrcy2xa+L96gzw=',
  // The same three since Cycle 0200.
  'bT4ApEK/4K5s53410Vw5UPbq382zMkK1zLk1g7ncxOY=',
  // The same three, with a Decision Table of up to six conditions.
  'uJo4tYjMNCsL2nT8JZWyhiHNvKOOL5/eVFr8u2OxbzU=',
  // The five small models: Live Figure, Reactive Document, Simulation, Small Multiples and Side-by-side Mechanism (Cycle 0208).
  'Ry1iZvPUWl6exfG3+UeeXq+6L3qSwp3CSyjBoYkAhik=',
  // The structure of a project since Cycle 0211.
  'rItHkG3Mc+dUwaNTPMoDK1ELaG10MUqoA29j633woug=',
  // Before / After Toggle, Literate Diff, Comparison Matrix and Treemap (Cycle 0211).
  'KbfQ/iMTuWKi4KiY+wvA1GIe6E8d5yV7Ab2rENEvGbc=',
  // The same four, with a Comparison Matrix of more than ten things.
  'kIuJn/bm7ntzNWE9mtbYPh42HwyfCTI3jlf7x6kUAZY=',
  // The seven figures that help to read code, from Linked Highlighting to Railroad Diagram (Cycle 0211).
  'm9u8HWgOLhnDzWfGM6bE+yVfj5Tl+GzEZknTXDYuNoM=',
  // The same seven, without the bounds of texts and lines that the script never used.
  'QfCwq4UvFc01HEXA7qfe+hetYWKOqSrY5AiOv0Rykik=',
  // Quiz, Parsons Problem, Scene Player and Scrollytelling (Cycle 0211).
  'WLfE9pxU/kou+TbiNDHzA21XQzzDxSqsI1Z5EULDHQ8=',
]
/** The last code point of Unicode. A browser reads a numeric character reference past it as the replacement character; the Wiki reader reads it as this one. Neither is a letter or a colon of a scheme. */
export const UNICODE_LAST_CODE_POINT = 0x10ffff
/** Route of the Wiki reader that answers the update run's state; the reader hands it to its page script, so both sides take the name from here. */
export const WIKI_UPDATE_STATUS_ROUTE = 'api/update-status'
/** Route of the Wiki reader that answers how the Wiki stands against the source; handed to the page script like {@link WIKI_UPDATE_STATUS_ROUTE}. */
export const WIKI_FRESHNESS_ROUTE = 'api/freshness'
/** Route of the Wiki reader that takes a repository question from its own page and answers with the turn it started. */
export const WIKI_QUESTION_ROUTE = 'api/ask'
/** Route of the Wiki reader that answers the turns of the conversation, once they changed. */
export const WIKI_CONVERSATION_ROUTE = 'api/conversation'
/** Route of the Wiki reader that stops the running question of the conversation. */
export const WIKI_STOP_ROUTE = 'api/stop'
/** Route of the Wiki reader that deletes the conversation. */
export const WIKI_CLEAR_ROUTE = 'api/clear'
/** The most turns a Wiki conversation keeps; the oldest goes first. */
export const WIKI_CONVERSATION_TURN_LIMIT = 20
/** The most UTF-8 bytes a Wiki conversation keeps, in memory and in the editor's workspace storage; the oldest turn goes first. The editor writes a warning to its log for an extension that stores more. */
export const WIKI_CONVERSATION_LIMIT_BYTES = 524_288
/** How long a page's request for the conversation waits for a change while a question runs; the page then asks again. */
export const WIKI_CONVERSATION_WAIT_MS = 20_000
/** How long the text of a running answer is gathered before the pages that wait are told. */
export const WIKI_CONVERSATION_TEXT_GATHER_MS = 150
/** How long a question runs on while no page waits for it: opening another chapter takes under a second, a closed tab never comes back. */
export const WIKI_CONVERSATION_ABSENCE_LIMIT_MS = 15_000
/** How long a page may take to ask for the conversation again after it was answered; one that takes longer has gone, and no chat is opened for its question. */
export const WIKI_PAGE_RETURN_LIMIT_MS = 1_000
/** How long one question may take in all: a consent dialog of the editor, the request that chooses files and the answer. */
export const WIKI_TURN_LIMIT_MS = 600_000
/** The start of the key a Wiki conversation is stored under in the editor's workspace storage; the Wiki's output folder follows. */
export const WIKI_CONVERSATION_STATE_KEY_PREFIX = 'codebook.wikiConversation:'
/** The most files of the last answer a follow-up question reads again. */
export const WIKI_FOLLOW_UP_FILE_LIMIT = 3
/** The most earlier turns a Wiki question tells the model, the characters each answer keeps, and the UTF-8 bytes of all together. */
export const WIKI_EARLIER_TURN_LIMIT = 4
export const WIKI_EARLIER_ANSWER_LIMIT_CHARS = 1_500
export const WIKI_EARLIER_TURNS_LIMIT_BYTES = 8_192
/** How many UTF-8 bytes of a prompt one token of an editor's model is counted for: fewer than code or prose takes, so a prompt within the model's limit is not refused. */
export const WIKI_PROMPT_BYTES_PER_TOKEN = 2
/** How long a model of VS Code may write nothing once its answer has begun. */
export const WIKI_MODEL_SILENCE_LIMIT_MS = 120_000
/** How long the page waits before it asks the reader for the conversation again after a request failed, and how often in a row. */
export const WIKI_CONVERSATION_RETRY_MS = 1_000
export const WIKI_CONVERSATION_RETRY_LIMIT = 5
/** The rules of the conversation above the question field of a Wiki page, which the reader adds to the page of any shell. The conversation and the field take at most 60% of the reading column, beside the 5 px of room the shell keeps below them for the focus rings; the article keeps the rest. */
export const WIKI_CONVERSATION_STYLE = [
  '[data-codebook-widest-label]{display:inline-grid;justify-items:center}[data-codebook-widest-label]::after{content:attr(data-codebook-widest-label);height:0;overflow:hidden;visibility:hidden}',
  '[data-codebook-quiet]{position:absolute!important;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}',
  '@media(min-width:701px){.composer[data-codebook-has-turns]{max-height:calc(60% + 5px);display:flex;flex-direction:column}.composer[data-codebook-has-turns]>*{flex:none}.composer[data-codebook-has-turns]>.wiki-conversation{flex:0 1 auto}}',
  '.wiki-conversation{display:flex;flex-direction:column;min-height:0;margin-bottom:.5rem;font-size:.9rem}',
  '.wiki-conversation-bar{display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex:none}',
  '.wiki-conversation-bar button{font-size:.75rem;border:0;background:none;color:var(--muted,#625f59);padding:.2rem .3rem;border-radius:4px;cursor:pointer}.wiki-conversation-bar button:hover{color:var(--text,CanvasText);text-decoration:underline}',
  '.wiki-conversation-fold::before{content:"▶";font-size:.7em;margin-right:.4em}.wiki-conversation-fold[aria-expanded=true]::before{content:"▼"}',
  '.wiki-turns{overflow:auto;min-height:0;padding:5px;margin:0 -5px;scroll-padding:6px;overflow-wrap:anywhere;border-radius:4px}.wiki-turns:focus-visible{outline:2px solid var(--link,LinkText);outline-offset:-2px}',
  // In one column the page scrolls as a whole: the field stays at the lower edge, so a reader far up in a long article can ask at once. What the keyboard focuses in the article comes to stand above it; a padding of the page itself would move the page while the learner types.
  '@media(max-width:700px){.wiki-article :is(a,button,input,summary,[tabindex]){scroll-margin-bottom:7rem}.composer{position:sticky;bottom:0;z-index:2}.wiki-turns{max-height:45vh}}',
  '.wiki-turn{padding:.5rem 0}.wiki-turn+.wiki-turn{border-top:1px solid var(--border,#d8d5cf)}',
  '.wiki-question{font-weight:650;margin:0;white-space:pre-wrap}',
  '.wiki-turn-state{margin:.25rem 0 0;font-size:.8rem;color:var(--muted,#625f59)}.wiki-turn-state:empty{margin:0}.wiki-turn[data-state=failed] .wiki-turn-state{color:var(--changed,#8a3a1c)}',
  '.wiki-answer{line-height:1.5}.wiki-answer p,.wiki-answer ul,.wiki-answer ol,.wiki-answer blockquote,.wiki-answer pre,.wiki-answer table{margin:.4rem 0 0}.wiki-answer p{white-space:pre-line}.wiki-answer ul,.wiki-answer ol{padding-left:1.4rem}.wiki-answer li>p{margin:.1rem 0 0}',
  '.wiki-answer h4,.wiki-answer h5,.wiki-answer h6{font-size:1em;margin:.7rem 0 0}.wiki-answer blockquote{padding-left:.7rem;border-left:3px solid var(--border,#d8d5cf);color:var(--muted,#625f59)}',
  '.wiki-answer code{font-size:.9em;background:var(--panel-2,#efeeec);border-radius:3px;padding:.05em .25em}.wiki-answer pre{overflow:auto;padding:.5rem .7rem;background:var(--panel-2,#efeeec);border-radius:6px;white-space:pre}.wiki-answer pre code{background:none;padding:0}',
  '.wiki-answer table{border-collapse:collapse;font-size:.95em;display:block;overflow:auto}.wiki-answer th,.wiki-answer td{border-bottom:1px solid var(--border,#d8d5cf);padding:.25rem .8rem .25rem 0;text-align:left;vertical-align:top}',
  '.wiki-chip{font-size:.8em;white-space:nowrap;text-decoration:none;border:1px solid var(--border,#d8d5cf);border-radius:4px;padding:0 .3em;background:var(--panel,#fff)}.wiki-chip:hover{border-color:var(--link,LinkText)}',
  '.wiki-explained{margin:.4rem 0 0;font-size:.8rem}.wiki-explained:empty{margin:0}',
  '.wiki-sources,.wiki-notes,.wiki-gaps{list-style:none;margin:.4rem 0 0;padding:0;font-size:.8rem}.wiki-sources:empty,.wiki-notes:empty,.wiki-gaps:empty{margin:0}.wiki-notes,.wiki-gaps{color:var(--muted,#625f59)}',
  '.wiki-basis{margin:.4rem 0 0;font-size:.8rem;color:var(--muted,#625f59)}.wiki-basis>summary{width:fit-content;border-radius:4px}.wiki-basis>summary:hover{color:var(--text,CanvasText)}.wiki-basis>summary:focus-visible{outline:2px solid var(--link,LinkText);outline-offset:2px}',
].join('')
/** How many lines a section of the Wiki may cite away from a line an answer cites, in the same file, to be named below the answer, and how many sections the answer names. */
export const WIKI_EXPLAINED_IN_NEAR_LINES = 20
export const WIKI_EXPLAINED_IN_LIMIT = 2
/** How many quotes and lists of an answer may stand in one another; deeper ones are read as paragraphs. */
export const WIKI_MARKDOWN_DEPTH_LIMIT = 4
/** What stands in place of an answer that was written from a file the Wiki leaves out by now. */
export const WIKI_EXCLUDED_TURN_NOTE =
  'This answer was written from a file that this Wiki leaves out now, or after an answer that was, so it is not shown. Ask the question again.'
/** What a page is told when it asks while the Wiki's manifest holds an exclusion that cannot be read ({@link areWikiExclusionsReadable}). */
export const WIKI_UNREAD_EXCLUSIONS_REFUSAL =
  'This Wiki leaves files out in a form that Codebook does not read, so no file can be chosen for an answer. Update the Wiki: its list of excluded paths is written anew then.'
/** What a page is told when it asks while another question of the same Wiki runs. */
export const WIKI_QUESTION_RUNNING_REFUSAL =
  'Another question is being answered. Wait for its answer, or stop it.'

/** The reader's status line while a question waits for the editor model; the editor may be asking for consent meanwhile. */
export const WIKI_QUESTION_WAITING_STATUS =
  'Asking the editor model… The editor may first ask you to allow Codebook to use it; answer there.'
/** The rules of the question status line of a Wiki page (`.qa-status`, the empty `role=status` line the progress of a question is told in): the bundled `reader-shell.html` carries the same rules, and the reader's page script adds them to a page published before the shell had the line, when it adds the line there. Empty, the line takes no room. */
export const WIKI_QUESTION_STATUS_STYLE =
  '.qa-status{font-size:.85rem;margin:.4rem 0 0;overflow-wrap:anywhere}.qa-status:empty{margin:0}'
/** The host names of an address on this machine; an address the editor forwards the Wiki reader to is accepted as the reader's own page only under one of them. */
export const WIKI_LOOPBACK_HOSTS: readonly string[] = [
  '127.0.0.1',
  'localhost',
  '[::1]',
]
/** File name of the Wiki publisher's receipt in an output or candidate folder. */
export const WIKI_PUBLICATION_RECEIPT_FILE = 'codebook-publication.json'
/** What the Wiki publisher appends to the output folder's path for the journal of a publish in progress or left unfinished. */
export const WIKI_PUBLISH_JOURNAL_SUFFIX = '.publish-journal.json'
/** What the Wiki publisher appends to the output folder's path for the publish lock a publish or a preview (`--render-only`) holds while it writes, and that a stopped one leaves for `--recover`. */
export const WIKI_PUBLISH_LOCK_SUFFIX = '.publish-lock.json'
/** What the Wiki publisher puts between the output folder's name and a random id for the backup of the generation it replaced (`wiki.previous-<uuid>`); such a sibling is never a candidate and never added source. */
export const WIKI_PUBLISH_BACKUP_INFIX = '.previous-'
/** What the Wiki publisher puts between the output folder's name and a random id for a candidate it prepares by default (`wiki.stage-<uuid>`). */
export const WIKI_PUBLISH_STAGE_INFIX = '.stage-'
/** Largest manifest or publication receipt of a Wiki folder the update flow reads; a manifest carries every page's text, so the bound is generous, and it only keeps a link to an endless device from filling memory. */
export const WIKI_METADATA_FILE_LIMIT_BYTES = 67_108_864
/** How many bytes one further read of a bounded Wiki file read ({@link readUpToLimit}) asks for when the file grew after its size was checked; the first read takes the size it had then. Every such read uses it: a Wiki manifest, receipt or update marker, a recording's header and writer record, and every page file the Wiki reader serves. */
export const WIKI_FILE_READ_CHUNK_BYTES = 65_536
/** How many indexed sources a freshness check hashes at the same time. */
export const WIKI_FRESHNESS_HASH_CONCURRENCY = 16
/** The longest entry of a Wiki's `excludedPaths` that is read, in characters: no path that a Wiki reads is this long. The renderer's `MAX_EXCLUSION_CHARS`. */
export const WIKI_EXCLUSION_LIMIT_CHARS = 1_000
/** The most characters that all entries of a Wiki's `excludedPaths` have together, so that no list of a cloned repository keeps the extension host busy. The renderer's `MAX_EXCLUSIONS_CHARS`. */
export const WIKI_EXCLUSIONS_LIMIT_CHARS = 50_000
/** How long a loop over a repository's files runs before it lets the other work of the extension host go on. */
export const LOOP_SLICE_MS = 20
/** How long a watched Wiki update lets a newly published manifest stay unreadable before it ends as a publish Codebook cannot read; a manifest that is still being written becomes readable well within it. */
export const WIKI_UPDATE_UNREADABLE_MANIFEST_GRACE_MS = 10_000
/** The source-qualified Devin Local slash skill prefix that resolves deterministically to `~/.config/devin/skills/codebook/SKILL.md`. */
export const DEVIN_SKILL_COMMAND = '/devin:codebook'
/** What a running Wiki update appends to the output folder's path for its marker file, which tells other editor windows that this Wiki is being updated. */
export const WIKI_UPDATE_RUN_MARKER_SUFFIX = '.update-run.json'
/** How long past its host's longest run a running Wiki update's marker still counts for other editor windows, before {@link WIKI_UPDATE_MARKER_CLOCK_TOLERANCE_MS} is added; it covers the stop of the agent and the end's own file work, and after both a marker whose owner cannot be judged by its process start (one of another machine, or of 0.2.29.0 whose process id still answers) is nobody's run. */
export const WIKI_UPDATE_MARKER_EXPIRY_GRACE_MS = 60_000
/** How far the clocks of two windows on one Wiki, or one clock before and after a correction, may differ without changing what a marker means: a run's marker expires this much later than its bound, a marker whose run starts further ahead of the reader's clock is nobody's, and a marker file without content that was written further ahead is not taken for one being written. */
export const WIKI_UPDATE_MARKER_CLOCK_TOLERANCE_MS = 300_000
/** How long a marker file without readable content counts as one another window is writing at this moment; an older one was left by a killed window and is nobody's. A window of this build links a complete marker into place, so only a window of 0.2.29.0, or one on a file system without hard links, shows such a file, for the time of one write. */
export const WIKI_UPDATE_MARKER_WRITE_GRACE_MS = 2_000
/** The mode a Wiki update's marker file is created with: that of any file a project holds, which the process's file mode mask narrows, so a window of another user on a shared project folder can read whose update runs. */
export const WIKI_UPDATE_MARKER_FILE_MODE = 0o666
/** The mode the claim folder beside a Wiki update's marker is created with: that of any folder a project holds, which the process's file mode mask narrows. With {@link WIKI_UPDATE_MARKER_FILE_MODE} for the claim file inside it, a window of another user on a shared project folder can judge the claim a killed window left, and remove it where the folder's modes let it write. */
export const WIKI_UPDATE_MARKER_CLAIM_DIRECTORY_MODE = 0o777
/** How often the end of a Wiki update asks for the exclusive claim on its marker file before it leaves the marker as it is; another window holds that claim for the time of one read and one removal. */
export const WIKI_UPDATE_MARKER_CLAIM_ATTEMPTS = 20
/** How long the end of a Wiki update waits between two attempts to claim its marker file; with the attempts about half a second. */
export const WIKI_UPDATE_MARKER_CLAIM_RETRY_DELAY_MS = 25
/** How long a window waits before it asks once more to remove its own Wiki update marker, or to turn it into a stopped watch's reservation, after the change could not be made: the claim on the marker could not be had at any of {@link WIKI_UPDATE_MARKER_CLAIM_ATTEMPTS} attempts (another window held it, or the system refused it), or the file system refused the change. Until then other windows read the marker as it stands. */
export const WIKI_UPDATE_MARKER_CHANGE_RETRY_DELAY_MS = 10_000
/** How often a window asks once more for such a change of its marker before it leaves the marker to its own expiry; with {@link WIKI_UPDATE_MARKER_CHANGE_RETRY_DELAY_MS} two minutes, longer than {@link WIKI_UPDATE_MARKER_CLAIM_EXPIRY_MS}, after which the claim a killed window of another machine left no longer counts. */
export const WIKI_UPDATE_MARKER_CHANGE_RETRIES = 12
/** How old a claim on a Wiki update's marker file must be to count as left by a killed window, where its owner cannot be judged by this process ({@link canJudgeOwnerHere}: a claim of another machine, of 0.2.29.0, or of a window whose process start could not be read); a running window holds the claim for milliseconds. The age counts by this window's clock and by the clock that stamped the claim (a file server's, the Windows host's under WSL2), so a local clock that runs ahead does not age a claim placed a moment ago. */
export const WIKI_UPDATE_MARKER_CLAIM_EXPIRY_MS = 60_000
/** The coarsest step in which a file system that may hold a project folder stamps a file's modification time (FAT stores 2 s); a new file whose stamp lies less than this behind the wall clock is rounded, and only one further behind shows a clock of the file system that lags ({@link claimWikiUpdateMarker}). */
export const WIKI_UPDATE_MARKER_STAMP_STEP_MS = 2_000
/** How recently the publisher's journal or publish lock must have been written for the start check to take it for a publish or a preview that may be ending right now and look once more before it reports the record. */
export const WIKI_PUBLISH_JOURNAL_FRESH_MS = 10_000
/** How long a VS Code Wiki update waits, from handing its request to the editor's chat, for the first sign that the chat works on it (its reply or its wait for a confirmation, a step of the update the editor reports, a folder the publisher prepares) before the run ends as failed and the request is left in the chat. */
export const WIKI_CHAT_OPEN_TIMEOUT_MS = 30_000
/** How long a VS Code Wiki update gives each of the two editor commands that start a chat session of its own (the reveal of the chat and New Chat) to return before it sends the request into the session the learner has open. */
export const WIKI_CHAT_SESSION_START_TIMEOUT_MS = 5_000
/** How many characters of the error VS Code's chat command threw the failure sentence of a Wiki update quotes; the sentence is shown whole with its next step, so the editor's text inside it is bounded. */
export const WIKI_CHAT_OPEN_CAUSE_LIMIT_CHARS = 120
/** What a Wiki update says when it was blocked by a conflict that names no file, so that the learner cannot be told what to move: the reason of the `failed` state {@link WikiUpdateRun} records for a finished update and for a refused start alike. */
export const WIKI_UPDATE_UNNAMED_BLOCK_REASON =
  'The update was blocked, but no blocking file was named.'
/** Key of the workspace state that keeps how this window's last Wiki update ended, so a reloaded window still knows its own leftover candidate. */
export const WIKI_UPDATE_LAST_RUN_STATE_KEY = 'codebook.wikiUpdateLastRun'
/** What a VS Code Wiki update says when its output folder lies outside the opened project: in the confirmation and, handed to {@link describeWikiUpdate} as `outsideOutputApprovalsNote`, the running line of the page. The watch's status bar entry does not carry it ({@link WIKI_CHAT_WATCH_TOOLTIP}). */
export const WIKI_OUTSIDE_OUTPUT_APPROVALS_NOTE =
  'This Wiki’s output lies outside the project, so the chat will ask to approve each step there; an output inside the project (codebook.wikiOutputDirectory) needs none.'
/** What a learner does after they refused a step VS Code's chat asked them to approve, as a clause without its full stop: once the chat has asked, Codebook does not see it stop, so the watch goes on until Stop watching. Handed to {@link describeWikiUpdate} as `refusedStepAdvice`, the running line of the page goes on from it with where Stop watching is, the watch's status bar entry ({@link WIKI_CHAT_WATCH_STATUS_TEXT}), which names only its Stop watching. */
export const WIKI_REFUSED_STEP_ADVICE =
  'If you refuse a step of the chat, press Stop watching'
/** The text of the status bar entry that is shown for as long as Codebook watches a VS Code Wiki generation or update, for every entry of the run: a spinning icon, what is watched and its Stop watching (Cycle 0055 D4: it stops the watch, not the chat, so it is not called Cancel), which a press on the entry runs ({@link WIKI_CHAT_WATCH_CANCEL_COMMAND}). The watch shows no notification: the editor stacks notifications at the window's lower right, over the Chat view in its default place, so any other notification pushes one that lasts the whole watch over the Allow and Skip buttons of an approval the chat asks for (measured in VS Code 1.140.0 with a notification of two lines and the editor's own recommendation below it). The status bar lies below every notification. */
export const WIKI_CHAT_WATCH_STATUS_TEXT =
  '$(sync~spin) Watching for the LLM Wiki · Stop watching'
/** The tooltip and accessible name of the watch's status bar entry ({@link WIKI_CHAT_WATCH_STATUS_TEXT}). It says what is watched and what its Stop watching stops, in words that are true wherever the request went: a new chat, the chat the Chat view restored, or the chat that was open. Where the request went, when the watch ends and what to do after a refused step are said by the confirmation, the page's running line and the README. */
export const WIKI_CHAT_WATCH_TOOLTIP =
  'Watching the editor chat for the LLM Wiki. Stop watching stops Codebook’s watch, not the chat.'
/** The tooltip and accessible name of the watch's status bar entry in Antigravity, where the Agent panel runs the LLM Wiki request. */
export const WIKI_ANTIGRAVITY_WATCH_TOOLTIP =
  'Watching Antigravity’s Agent panel for the LLM Wiki. Stop watching stops Codebook’s watch, not the Agent panel.'
/** The tooltip and accessible name of the watch's status bar entry in Devin Desktop, where Codebook prefills Devin Local and watches for the published Wiki. */
export const WIKI_DEVIN_WATCH_TOOLTIP =
  'Watching Devin Local for the LLM Wiki. Press Enter in Devin Local if you have not sent the request yet. Stop watching stops Codebook’s watch, not Devin Local.'
/** The tooltip and accessible name of the watch's status bar entry while the request is in the Claude Code extension's chat. */
export const WIKI_CLAUDE_WATCH_TOOLTIP =
  'Watching Claude Code for the LLM Wiki. Press Enter in Claude Code if you have not sent the request yet. Stop watching stops Codebook’s watch, not Claude Code.'
/** The tooltip and accessible name of the watch's status bar entry while a request was copied for Codex, or runs in its chat; it stays for the whole watch, so it names the press that copies the request again and never says that the request is on the clipboard. */
export const WIKI_CODEX_WATCH_TOOLTIP =
  'Watching Codex for the LLM Wiki. If you have not sent the request yet, press Copy Request Again in the LLM Wiki view, paste it into a new Codex chat and press Enter. Stop watching stops Codebook’s watch, not Codex.'
/** The command a press on the watch's status bar entry runs: it stops the VS Code watch this window shows, not the chat. Registered at activation and not contributed to the Command Palette: the entry is its one way in. */
export const WIKI_CHAT_WATCH_CANCEL_COMMAND = 'codebook.cancelWikiChatWatch'
/** The identifier of the watch's status bar entry, under which the editor keeps whether the learner hid it. */
export const WIKI_CHAT_WATCH_STATUS_ID = 'codebook.wikiChatWatch'
/** The name of the watch's status bar entry in the status bar's context menu. */
export const WIKI_CHAT_WATCH_STATUS_NAME = 'Codebook LLM Wiki run'
/** Milliseconds in one minute, for naming a bound in minutes in the update request and, through {@link formatWaitEnd}, the end of a start's wait or of an unreadable marker's refusal as a whole minute. */
export const MS_PER_MINUTE = 60_000
/** The first character code that is no C0 control character; the LLM Wiki run's Output record escapes the codes below it ({@link wikiRunRecord}). */
export const CONTROL_CHARACTER_CODE_LIMIT = 0x20
/** The DEL control character's code, which the LLM Wiki run's Output record escapes too. */
export const DELETE_CHARACTER_CODE = 0x7f
/** What Codebook says when Stop LLM Wiki Run or a no-Wiki notice meets a run of this window that is still starting (its checks, the confirmation, the claim): nothing can be stopped yet, and its progress shows once it runs (/ship review, Cycle 0055 pt1). */
export const WIKI_RUN_STARTING_SENTENCE =
  'Codebook is starting an LLM Wiki run in this window. Once it runs, its progress shows and Stop LLM Wiki Run stops it.'
/** How long an LLM Wiki generation or update may write nothing before Codebook ends it: no output of Cursor's agent, and no file in the new Wiki's folder or the chat's scratch folder. It frees the Wiki for the next start when a chat died or waits for an answer nobody gives; the learner reads that nothing was written for this long, and what to do. 20 minutes, because a chat can read a large project for a long time before it writes. How long the whole run takes does not count: a large project takes longer and is no failure. The chat of a stopped watch is waited for as long. */
export const WIKI_RUN_SILENCE_LIMIT_MS = 1_200_000
/** The longest an LLM Wiki run goes on while it still writes: the last guard against an agent that never finishes and uses up the learner's plan. The learner reads that the run was stopped after this time. 4 hours, far above what a very large project takes. */
export const WIKI_RUN_TOTAL_LIMIT_MS = 14_400_000
/** The gap between two looks at an LLM Wiki run from which on the computer slept, and the agent with it: that time counts for no limit. Looks come every {@link WIKI_UPDATE_WATCH_POLL_MS}. */
export const WIKI_RUN_SLEEP_GAP_MS = 60_000
/** The folder of a project in which each chat that writes a Wiki gets a scratch folder from the publisher. */
export const WIKI_SCRATCH_FOLDER = '.codebook/scratch'
/** What stands between the Wiki folder's name and the id of a scratch folder that the publisher made beside a Wiki outside the project (`wiki.scratch-3f6c…`), where the project's own scratch folder cannot be used. */
export const WIKI_SCRATCH_SIBLING_INFIX = '.scratch-'
/** How long an unfinished Wiki draft has to rest before its generation counts as stopped, in the LLM Wiki view and for the next generation ({@link wikiDraftRestLeftMs}): within this time the chat that writes it may still be thinking. 10 minutes, the time after which the publisher lets another chat go on with it. */
export const WIKI_DRAFT_RESTING_MS = 600_000
/** Longest the managed Cursor skill's verify and deploy may take while a start holds its marker: 30 seconds, after which the start ends without an agent and leaves the marker (removed, or a taken-over reservation written back) (Cycle 0056 task 13). */
export const WIKI_SKILL_STEP_TIMEOUT_MS = 30_000
/** The abort reason of a Cursor skill step the learner ended (Stop LLM Wiki Run) or the closing window ended; {@link describeWikiSkillStepEnd} words it. */
export const WIKI_SKILL_STEP_STOPPED_REASON = 'stopped'
/** The abort reason of a Cursor skill step that passed {@link WIKI_SKILL_STEP_TIMEOUT_MS}. */
export const WIKI_SKILL_STEP_BOUND_REASON = 'bound'
/** How a start's own bound ended it while it still waited for an earlier skill step of this window that never settled; not an abort reason (the abort says `bound`), {@link describeWikiSkillStepEnd} words it. */
export const WIKI_SKILL_STEP_EARLIER_RUNNING_END = 'earlier-step-running'
/** What {@link WIKI_SKILL_STEP_EARLIER_RUNNING_END} says happened and what ends it, without the next press; {@link describeWikiSkillStepEnd} adds `, then press <Generate|Update> LLM Wiki again.` (Cycle 0056 RT-B). */
export const WIKI_SKILL_STEP_EARLIER_RUNNING_SENTENCE =
  'Codebook could not ready the Cursor skill: an earlier Cursor skill step in this window is still running. Reload the window (Developer: Reload Window) to end it'
/** How a start ended when its Cursor skill step began while Remove Managed Cursor Skill was under way in this window, so it neither verifies nor deploys the skill the removal takes away; not an abort reason, {@link describeWikiSkillStepEnd} words it (Cycle 0056 pass 3). */
export const WIKI_SKILL_STEP_REMOVAL_END = 'skill-removal'
/** What Codebook says when Remove Managed Cursor Skill meets a Cursor skill step of this window that is still running after the grace, so a late deploy could write the skill again; nothing is removed (Cycle 0056 RT3-C). */
export const WIKI_SKILL_REMOVAL_STEP_RUNNING_SENTENCE =
  'Codebook did not remove the managed Cursor skill: a Cursor skill step of this window is still running and could write the skill again. Reload the window (Developer: Reload Window) to end it, then run Codebook: Remove Managed Cursor Skill again.'
/** What Codebook says when Remove Antigravity Setup meets an Antigravity Wiki skill step of this window that is still running after the grace, so a late deploy could write the skill again; nothing is removed. */
export const WIKI_ANTIGRAVITY_SKILL_REMOVAL_STEP_RUNNING_SENTENCE =
  'Codebook did not remove its Antigravity setup: an Antigravity skill step of this window is still running and could write the skill again. Reload the window (Developer: Reload Window) to end it, then run Codebook: Remove Antigravity Setup again.'
/** What Codebook says when a Wiki generate/update hand-over and a browser Wiki Q&A hand-over target Antigravity's Agent panel at the same moment; the second request is refused before it touches the panel so the two commands never interleave on the shared conversation input. */
export const WIKI_ANTIGRAVITY_PANEL_BUSY_SENTENCE =
  'Antigravity’s Agent panel is receiving another Codebook request right now. Wait a moment and try again.'
/** What Codebook says when Remove Devin Desktop Setup meets a Devin Desktop Wiki skill step of this window that is still running after the grace, so a late deploy could write the skill again; nothing is removed. */
export const WIKI_DEVIN_SKILL_REMOVAL_STEP_RUNNING_SENTENCE =
  'Codebook did not remove its Devin Desktop setup: a Devin Desktop skill step of this window is still running and could write the skill again. Reload the window (Developer: Reload Window) to end it, then run Codebook: Remove Devin Desktop Setup again.'
/** What Codebook says when a Wiki generate/update hand-over and a browser Wiki Q&A hand-over target Devin Local at the same moment; the second request is refused before it touches Devin Local so the two sequences never interleave. */
export const WIKI_DEVIN_PANEL_BUSY_SENTENCE =
  'Devin Local is receiving another Codebook request right now. Wait a moment and try again.'
/** What Codebook says when a prior Devin Local command timed out or was stopped yet its `executeCommand` promise has still not settled; the guard stays held so a late draft cannot interleave, and retrying alone cannot recover a stalled command. */
export const WIKI_DEVIN_PANEL_STALLED_SENTENCE =
  'An earlier Codebook request to Devin Local has not finished responding. Check Devin Local and reload this window (Developer: Reload Window) before trying again.'
/** What Codebook says when a Wiki run and a Wiki question reach the Claude Code extension at the same moment; the second is refused before it touches the prompt box. */
export const WIKI_CLAUDE_PANEL_BUSY_SENTENCE =
  'Claude Code is receiving another Codebook request right now. Wait a moment and try again.'
/** What Codebook says while an earlier command to the Claude Code extension timed out or was stopped and still has not settled, so a late draft cannot replace a newer one. */
export const WIKI_CLAUDE_PANEL_STALLED_SENTENCE =
  'An earlier Codebook request to Claude Code has not finished responding. Check Claude Code and reload this window (Developer: Reload Window) before trying again.'
/** Notice shown when the Claude Code extension's side bar cannot be opened by Open Chat of the LLM Wiki view. */
export const LLM_WIKI_CLAUDE_OPEN_CHAT_FALLBACK_NOTICE =
  'Codebook could not open Claude Code automatically. Open it from its icon to check the prepared LLM Wiki request.'
/** What Codebook says when a Wiki run and a Wiki question reach Codex at the same moment; the second is refused before it touches the clipboard. */
export const WIKI_CODEX_PANEL_BUSY_SENTENCE =
  'Codex is receiving another Codebook request right now. Wait a moment and try again.'
/** What Codebook says while an earlier command to the Codex extension timed out or was stopped and still has not settled, so a chat that opens late never gets the wrong request. */
export const WIKI_CODEX_PANEL_STALLED_SENTENCE =
  'An earlier Codebook request to Codex has not finished responding. Check Codex and reload this window (Developer: Reload Window) before trying again.'
/** Notice shown when Codex cannot be opened by Open Chat of the LLM Wiki view. */
export const LLM_WIKI_CODEX_OPEN_CHAT_FALLBACK_NOTICE =
  'Codebook could not open Codex automatically. Open it from its icon to look for the LLM Wiki request.'
/** Notice shown when Devin Desktop's `windsurf.cascadePanel.focus` command is absent or throws when clicking Open Chat in the LLM Wiki view. */
export const LLM_WIKI_DEVIN_OPEN_CHAT_FALLBACK_NOTICE =
  'Codebook could not focus Devin Local automatically. Open Devin Local manually to check the prepared LLM Wiki draft.'
/** The button of the notices that ask for a reload in Devin Desktop, whose Devin Local loads its MCP servers only when a window loads (Cycle 0142, observation O6). */
export const RELOAD_WINDOW_ACTION = 'Reload Window'
/** The editor command the {@link RELOAD_WINDOW_ACTION} button runs. */
export const RELOAD_WINDOW_COMMAND = 'workbench.action.reloadWindow'
/** What Set Up AI Chat answers in a Windows Devin Desktop window, where Devin's skill folder and the editor itself are unchecked (Cycle 0143, decision D6). */
export const DEVIN_WINDOWS_UNSUPPORTED_SENTENCE =
  'Devin Desktop setup on Windows is not supported yet.'
/** What a Devin Desktop window says after it brought Codebook's MCP entry to this installation (an update moved the bridge, or the configured Node changed): Devin Local runs the new entry only after a reload. */
export const DEVIN_ENTRY_REFRESHED_SENTENCE =
  'Codebook updated its MCP server entry for Devin Local to this installation. Reload this window so Devin Local starts the updated server.'
/** What a Devin Desktop window says after it brought Codebook's MCP entry to this installation while Devin's Customize keeps the entry turned off: a reload alone starts no server for it. */
export const DEVIN_ENTRY_REFRESHED_DISABLED_SENTENCE =
  "Codebook updated its MCP server entry for Devin Local to this installation, but the codebook server is turned off in Devin's Customize. Turn it on there, then reload this window so Devin Local starts the updated server."
/** The Output line of a Devin Desktop window whose setup was removed (from another window): it reconnects nothing and writes no file until Set Up AI Chat runs again. */
export const DEVIN_SETUP_REMOVED_LINE =
  "Codebook's Devin Desktop setup was removed, so this window did not reconnect Devin Local. Run Codebook: Set Up AI Chat to set it up again."
/** The modal question of Remove Devin Desktop Setup: the skill and the MCP config are shared by every Devin Desktop window of this user. */
export const DEVIN_REMOVAL_QUESTION =
  "Remove the Codebook-owned Devin Desktop skill and Codebook's entry in Devin's MCP config? Every Devin Desktop window of this user shares them."
/** The confirming button of {@link DEVIN_REMOVAL_QUESTION}. */
export const DEVIN_REMOVAL_ACTION = 'Remove Devin setup'
/** The longest an LLM Wiki run can last from its marker's start: the chat's opening and the run's last guard. A marker, and a marker file that cannot be read, counts this long when nothing tells whether its owner still runs. */
export const LONGEST_WIKI_RUN_MS =
  WIKI_CHAT_OPEN_TIMEOUT_MS + WIKI_RUN_TOTAL_LIMIT_MS
/** The chat request a learner can paste to see what the Cursor agent of an update said; the update sentences of a Cursor run name it. */
export const WIKI_UPDATE_CHAT_REQUEST = '/codebook Update LLM Wiki'
/** The command that generates the LLM Wiki of the opened project through the editor agent (Codebook: Generate LLM Wiki). */
export const GENERATE_DEEP_WIKI_COMMAND = 'codebook.generateDeepWiki'
/** The command that stops this window's LLM Wiki run (Codebook: Stop LLM Wiki Run): the VS Code watch, which is not the chat, or the Cursor agent. */
export const CANCEL_WIKI_RUN_COMMAND = 'codebook.cancelWikiRun'
/** The command that opens Output › Codebook, where each LLM Wiki generation or update writes the record of its end. */
export const SHOW_WIKI_OUTPUT_COMMAND = 'codebook.showWikiOutput'
/** The button of the no-Wiki notices and of a failed generation's notice that starts {@link GENERATE_DEEP_WIKI_COMMAND}. */
export const GENERATE_WIKI_ACTION = 'Generate LLM Wiki'
/** The button of the generation's confirmation that starts it. */
export const GENERATE_CONFIRM_ACTION = 'Generate'
/** The button of the generation's confirmation that opens the output setting and starts nothing. */
export const CHANGE_WIKI_LOCATION_ACTION = 'Change location'
/** The button of a refusal that names an earlier chat's leftover before a generation: it starts the generation with that leftover ignored. */
export const GENERATE_ANYWAY_ACTION = 'Generate anyway'
/** What a press on Stop LLM Wiki Run, or on a row of the LLM Wiki view that is out of date, says while nothing runs. */
export const WIKI_NO_RUN_SENTENCE =
  'No LLM Wiki run is going on in this window.'
/** The button of the offer a Generate gives where an LLM Wiki already exists: it starts {@link WIKI_UPDATE_CHAT_REQUEST}'s update instead. */
export const UPDATE_WIKI_ACTION = 'Update LLM Wiki'
/** The button of a generation's notices that opens the new Wiki in the browser. */
export const OPEN_WIKI_IN_BROWSER_ACTION = 'Open in Browser'
/** How many characters of a commit hash the generation line of the LLM Wiki view's Wiki row shows. */
export const WIKI_SHORT_REVISION_CHARS = 7
/** How many characters of the revision a run's library line shows, as a short Git revision does by default. */
export const LIBRARY_SHORT_REVISION_CHARS = 7
/** VS Code's command that reveals the chat a request would go to (the chat focused last when it can be shown, the Chat view otherwise) and makes it the chat focused last; with a query it sends the query as a request into that chat and, with `blockOnResponse`, returns when the response completes or waits for a confirmation. Without one it only reveals the chat: the LLM Wiki view's Open Chat action runs it, so a chat that waits for an approval, or never started the skill, is one click away. */
export const OPEN_CHAT_COMMAND = 'workbench.action.chat.open'
/** Antigravity IDE's built-in Jetski command that opens the Agent panel if closed and starts a fresh conversation (leaving prior conversations in conversation history). */
export const ANTIGRAVITY_NEW_CONVERSATION_COMMAND =
  'antigravity.startNewConversation'
/** Antigravity IDE's built-in Jetski command that focuses the Agent panel and inserts text or scope items into its input box. */
export const ANTIGRAVITY_ADD_CONTEXT_COMMAND = 'antigravity.addContext'
/** Antigravity IDE's built-in Jetski command that submits the current Agent panel input immediately without waiting for the agent reply. */
export const ANTIGRAVITY_TRIGGER_SEND_COMMAND = 'antigravity.triggerSend'
/** Antigravity IDE's built-in command that focuses the Agent panel view (`antigravity.panel`), used by the LLM Wiki view's Open Chat action in Antigravity. */
export const ANTIGRAVITY_PANEL_FOCUS_COMMAND = 'antigravity.panel.focus'
/** Devin Desktop's built-in command that opens Devin Local if closed and starts a fresh conversation (passing `false` skips attaching the active editor selection). */
export const DEVIN_NEW_CONVERSATION_COMMAND =
  'devin.prioritized.chat.openNewConversation'
/** The Claude Code extension's command that opens its side bar; with `{ prompt }` it fills the prompt box of a new session and leaves the learner's preferred location alone (documented at https://code.claude.com/docs/en/vs-code-settings). */
export const CLAUDE_SIDE_BAR_OPEN_COMMAND = 'claude-vscode.sidebar.open'
/** The first version of the Claude Code extension whose {@link CLAUDE_SIDE_BAR_OPEN_COMMAND} takes a prompt. */
export const CLAUDE_PROMPT_MIN_VERSION = '2.1.330'
/** The Codex extension's command that opens a new chat in its side bar; it takes no text, and it answers also when the side bar could not be opened, which the extension only logs. */
export const CODEX_NEW_CHAT_COMMAND = 'chatgpt.newChat'
/** The Codex extension's command that opens its side bar with the chat that is there. */
export const CODEX_OPEN_COMMAND = 'chatgpt.openSidebar'
/** The editor's own command that focuses the Codex view of the secondary side bar, used by Open Chat of the LLM Wiki view. It fails only where the editor has no such view, as after Codex was turned off; {@link CODEX_OPEN_COMMAND} is gone then too. It answers before the view is opened (`registerFocusViewAction` of VS Code 1.151.1 waits for nothing), so its answer is no proof that Codex is shown. */
export const CODEX_VIEW_FOCUS_COMMAND = 'chatgpt.sidebarSecondaryView.focus'
/** The step of a hand-over to Codex that writes the clipboard. No editor knows it as a command: the guard over Codex runs it as `vscode.env.clipboard.writeText`, so that a copy which ends late holds the guard like a late command. */
export const CODEX_COPY_STEP = 'codebook.copyForCodex'
/** From how many characters on Codex turns a pasted text into the attachment "Pasted text.txt", in which `$codebook` calls no skill (the composer of `openai.chatgpt` 26.1218.102019). */
export const CODEX_PASTED_FILE_MIN_CHARS = 5_000
/** The editor's own command that focuses the Claude Code view of the secondary side bar, used by Open Chat of the LLM Wiki view; {@link CLAUDE_SIDE_BAR_OPEN_COMMAND} without a prompt would also change the learner's `claudeCode.preferredLocation`. */
export const CLAUDE_VIEW_FOCUS_COMMAND = 'claudeVSCodeSidebarSecondary.focus'
/** The key below `codebook` of the setting that names the VS Code chat for LLM Wiki requests ({@link createWikiChatChoice}). */
export const WIKI_CHAT_SETTING_KEY = 'wikiChat'
/** Devin Desktop's built-in command that inserts plain text into the focused Devin Local composer when invoked with 1 argument (`query`, no label). */
export const DEVIN_SEND_TEXT_TO_CHAT_COMMAND = 'devin.sendTextToChat'
/** Devin Desktop's built-in command that focuses Devin Local without toggling the sidebar closed when already open, used by the LLM Wiki view's Open Chat action in Devin Desktop. */
export const DEVIN_PANEL_FOCUS_COMMAND = 'windsurf.cascadePanel.focus'
/** The editor's own command that opens settings, with a setting's id as its argument. */
export const OPEN_SETTINGS_COMMAND = 'workbench.action.openSettings'
/** The id of the setting that names the Wiki output folder. */
export const WIKI_OUTPUT_DIRECTORY_SETTING = 'codebook.wikiOutputDirectory'
/** The settings search that shows the setting naming the Wiki output folder, the argument of {@link OPEN_SETTINGS_COMMAND}. */
export const WIKI_OUTPUT_SETTINGS_QUERY = `@id:${WIKI_OUTPUT_DIRECTORY_SETTING}`
/** The id of the Learning Library tree view, the first in Codebook's Activity Bar container; the editor makes `<id>.focus` of it. */
export const LEARNING_LIBRARY_VIEW_ID = 'codebook.learningLibrary'
/** The context key that says what the Learning Library shows, so its welcome text shows for an empty library only. */
export const LEARNING_LIBRARY_STATE_CONTEXT_KEY =
  'codebook.learningLibrary.state'
/** How long the Learning Library waits after the first change of this window's Study reader before it reads the rows again: the changes inside this time become one read. */
export const LEARNING_LIBRARY_REFRESH_DEBOUNCE_MS = 200
/** The Command Palette's way to the Learning Library view. */
export const OPEN_LEARNING_LIBRARY_COMMAND = 'codebook.openLearningLibrary'
/** The command that offers the saved replays in a Quick Pick. */
export const OPEN_SAVED_REPLAY_COMMAND = 'codebook.openSavedReplay'
/** The command that reads the saved replays from the storage again; the view's title and its failure row run it. */
export const REFRESH_LEARNING_LIBRARY_COMMAND =
  'codebook.refreshLearningLibrary'
/** The command of a Learning Library row that opens its replay; the click, Enter and the row's Open action run it. */
export const LEARNING_LIBRARY_OPEN_COMMAND =
  'codebook.learningLibrary.openReplay'
/** The command of a Learning Library row whose catalog file is missing or out of date: it writes the file again, as Retry storage / refresh does. */
export const LEARNING_LIBRARY_REPAIR_COMMAND =
  'codebook.learningLibrary.repairStudy'
/** The command of a Learning Library row that deletes its study after the usual confirmation. */
export const LEARNING_LIBRARY_DELETE_COMMAND =
  'codebook.learningLibrary.deleteStudy'
/** The command of the Learning Library's answer *Show them here*: the replays of the moved project become this folder's. Run by its row and by the notice of Open Saved Replay… */
export const LEARNING_LIBRARY_SHOW_MOVED_COMMAND =
  'codebook.learningLibrary.showMovedReplays'
/** The command of the Learning Library's answer *No*: the replays of that project are not offered to this folder again. */
export const LEARNING_LIBRARY_REFUSE_MOVED_COMMAND =
  'codebook.learningLibrary.refuseMovedReplays'
/** The answer that brings the replays of a moved project to the opened folder: a row of the Learning Library, and a button of the notice of Open Saved Replay… */
export const SHOW_MOVED_REPLAYS_ACTION = 'Show them here'
/** The answer that says the opened folder is another project. */
export const REFUSE_MOVED_REPLAYS_ACTION = 'No'
/** Why an answer about moved replays changed nothing: this window or another one saved a replay, answered the question or brought the folder back meanwhile. */
export const MOVED_REPLAYS_NOT_SHOWN_MESSAGE =
  'The Learning Library changed meanwhile, so nothing was done. Look at it again.'
/** Why Show them here waits for a run: the run is saved in the library this window has now, which the window no longer opens afterwards. */
export const MOVED_REPLAYS_WAIT_FOR_RUN_MESSAGE =
  'Stop the run in this window first. Its replay would not be listed after the reload.'
/** Why Show them here waits for a replay that is not on the disk yet: the reload would lose it. */
export const MOVED_REPLAYS_WAIT_FOR_SAVE_MESSAGE =
  'A replay of this window is not saved yet, and the reload would lose it. Press Retry storage / refresh in the Study pane, then try again.'
/** Why an answer about moved replays was not taken: a disk did not say in time whether the question still stands. */
export const MOVED_REPLAYS_NOT_CHECKED_MESSAGE =
  'Codebook could not check in time whether the old folder is still gone, so nothing was done. Try again.'
/** Why an answer about moved replays was not taken: the file that says whose they are can no longer be read. */
export const MOVED_REPLAYS_NOT_READABLE_MESSAGE =
  'Codebook can no longer read which folder these replays belong to, so nothing was done. Try again.'
/** Why no run starts between Show them here and the reload it needs; also where the editor was kept from reloading. */
export const RUN_WAITS_FOR_RELOAD_MESSAGE =
  'This window has to reload before a run can start: it was told to list replays that another folder used. Nothing was started.'
/** What a chat does then ({@link RUN_WAITS_FOR_RELOAD_MESSAGE}). */
export const RUN_WAITS_FOR_RELOAD_RECOVERY =
  'The window reloads by itself. When it does not, tell the learner to run Developer: Reload Window. Then start again.'
/** The file names of a saved replay without a page, in its folder; its store, its writer and the search for a moved project ({@link citesFilesOf}) read them. */
export const HISTORY_HEADER_FILE = 'header.json'
export const HISTORY_JOURNAL_FILE = 'events.jsonl'
export const HISTORY_SEAL_FILE = 'sealed.json'
/** The folder of the global storage that holds a library for each project, named by its key ({@link ProjectLibrary}). */
export const LEARNING_DIRECTORY = 'learning'
/** The file of a library that says which folder on the disk it belongs to; Codebook 0.2.217.0 is the first to write it. */
export const PROJECT_RECORD_FILE = 'project.json'
export const PROJECT_RECORD_VERSION = 1
/** The largest `project.json` that is read or written: {@link NOTED_FOLDERS_LIMIT} and {@link PROJECT_RECORD_REFUSALS_LIMIT} folders with paths of the longest length a system allows. */
export const PROJECT_RECORD_LIMIT_BYTES = 262_144
/** How many `project.json` files are read at the same time. */
export const PROJECT_RECORDS_READ_AT_ONCE = 16
/** How many of the folders that used a library its `project.json` names, the ones opened last. */
export const NOTED_FOLDERS_LIMIT = 16
/** How many folders that refused a library's replays its `project.json` names, the latest ones. */
export const PROJECT_RECORD_REFUSALS_LIMIT = 16
/** How long Git may take to name a project's first commit. */
export const PROJECT_COMMIT_BOUND_MS = 5_000
/** How long one look at a folder outside the opened project is waited for; a folder on a disk that is connected answers within milliseconds. */
export const OUTSIDE_LOOK_BOUND_MS = 1_000
/** How many such looks may hang at once, each on a disk of its own; Node reads files with four threads. */
export const HANGING_LOOKS_LIMIT = 2
/** How long the search for the replays of a moved project may take before the Learning Library shows as empty. */
export const MOVED_PROJECT_SEARCH_BOUND_MS = 3_000
/** The file in which the editor keeps the address of a folder it opened, one for each folder below `workspaceStorage`; the editor promises neither its place nor its shape. */
export const EDITOR_FOLDER_RECORD_FILE = 'workspace.json'
/** The largest such file that is read: an address of the longest length a system allows, with every sign escaped. */
export const EDITOR_FOLDER_RECORD_LIMIT_BYTES = 16_384
/** How many of the folders the editor remembers are read. */
export const EDITOR_FOLDERS_READ_LIMIT = 4_096
/** How many of a library's newest articles, and of its newest replays without a page, are read to tell which project they were made in. */
export const MOVED_PROJECT_FILES_READ = 5
/** How many of the files that a library cites are compared with the opened folder. */
export const MOVED_PROJECT_CITATIONS_COMPARED = 40
/** The longest label of a saved replay, in characters: more than a wide side bar shows, less than a pasted question can hold. */
export const SAVED_REPLAY_LABEL_MAX_CHARS = 120
/** After how many names read from saved files the lists are drawn again. */
export const SAVED_STUDY_NAMES_PER_UPDATE = 8
/** How long the Quick Pick of saved replays waits for the names that are still being read; after that it offers the replays with the names it has. */
export const SAVED_STUDY_NAMES_WAIT_MS = 1_500
/** What a learner without a saved replay is told by Open Saved Replay… and Show Learning Summary. */
export const NO_SAVED_REPLAY_MESSAGE =
  'No learning replay is saved in this project yet. Ask the chat about your code with /codebook ($codebook in Codex, /devin:codebook in Devin Local), then press Save learning replay in the status bar.'
/** Where the learner opens a saved replay of any kind, in the words a chat repeats; every help, answer and refusal names it from here. */
export const SAVED_REPLAY_ROUTE =
  "the Learning Library (Codebook's icon in the Activity Bar) or Codebook: Open Saved Replay… (Command Palette)"
/** What a chat is told once a run without a page is saved: no tool opens its replay, so a chat asked to open it names the learner's way. */
export const OPEN_SAVED_REPLAY_HELP = `Only the learner opens the replay: when they ask you to, name ${SAVED_REPLAY_ROUTE}.`
/** Why a row that was pressed opens or deletes nothing: another window deleted its study meanwhile. */
export const SAVED_REPLAY_GONE_MESSAGE =
  'This saved replay is no longer in the Learning Library. It was deleted, or its files were moved.'
/** Why the replay of a run in progress does not open yet. */
export const SAVED_REPLAY_RECORDING_MESSAGE =
  'This run is still being recorded. Its replay opens here once the run has ended and is saved.'
/** Why a browser study does not open that has no recording, and where its explanation is read. */
export const SAVED_REPLAY_WITHOUT_RECORDING_MESSAGE =
  'This study was saved without a recording, so there is nothing to replay. To read its explanation, run Codebook: Open Study Workspace and choose it in Saved studies.'
/** What Repair Saved Study tells when the study it was pressed on still does not open. */
export const SAVED_REPLAY_NOT_REPAIRED_MESSAGE =
  'Codebook could not repair this study. Its files are unchanged. Output › Codebook names the cause; once it is gone, repair the study again.'
/** Why a replay does not open whose store gives no reason of its own. */
export const SAVED_REPLAY_UNREADABLE_MESSAGE =
  'The files of this replay could not be read.'
/** The button that reads the saved replays again after a storage failure. */
export const RETRY_ACTION = 'Retry'
/** The button that copies the paths of a study's files, in a window without a Trash. */
export const COPY_PATHS_ACTION = 'Copy Paths'
/** The id of the LLM Wiki tree view in the Activity Bar (Cycle 0055 pt2). */
export const LLM_WIKI_VIEW_ID = 'codebook.llmWiki'
/** The context key that says what the LLM Wiki view shows, so its welcome content shows in the empty state only: `loading` until the first read ends, `none` when the folder holds no Wiki and no run, `other` for every row. */
export const LLM_WIKI_STATE_CONTEXT_KEY = 'codebook.llmWiki.state'
/** The context key that names the editor host (`vscode` or `cursor`), so the welcome content words the runner of the host it runs in. */
export const CODEBOOK_HOST_CONTEXT_KEY = 'codebook.host'
/** How long the LLM Wiki view waits after the last event that asks for a read before it reads: events inside this time coalesce into one read, and the last event always reads. */
export const LLM_WIKI_REFRESH_DEBOUNCE_MS = 1_000
/** How often the LLM Wiki view reads its state again while a row of a run (this window's, another window's or a stopped watch's reservation) or the kept pages of a stopped generation are shown: a marker whose window died leaves no file event, and neither does a chat that goes on with those pages. */
export const LLM_WIKI_POLL_MS = 30_000
/** The editor's command that sets a context key (`setContext`, key, value). */
export const SET_CONTEXT_COMMAND = 'setContext'
/** The editor's command that shows a file or folder in the system's file manager. */
export const REVEAL_FILE_IN_OS_COMMAND = 'revealFileInOS'
/** The editor's command that opens its folder dialog. */
export const OPEN_FOLDER_COMMAND = 'vscode.openFolder'
/** The command that updates the published LLM Wiki; the Wiki row's Update action and the notices' Update button run it. */
export const UPDATE_DEEP_WIKI_COMMAND = 'codebook.updateDeepWiki'
/** The command that opens the published Wiki in the browser; the Wiki row of the LLM Wiki view runs it on click. */
export const OPEN_DEEP_WIKI_COMMAND = 'codebook.openDeepWiki'
/** The window id the LLM Wiki view passes when it reads a run marker: one no window has, so this window's own reservation is seen as a stopped watch's too. */
export const LLM_WIKI_VIEW_WINDOW_ID = '\u0000llm-wiki-view'
/** The message above the LLM Wiki tree while a VS Code watch is shown: Stop watching ends Codebook's watch only. */
export const LLM_WIKI_WATCHING_MESSAGE =
  'Codebook is watching the chat. Stop watching does not stop the chat; stop it in the chat.'
/** The LLM Wiki view's wrapping message (VS Code) while only a stopped watch's reservation stands: Codebook no longer watches, the chat may still publish. */
export const LLM_WIKI_RESERVATION_MESSAGE =
  'Codebook stopped watching the chat, which may still publish this Wiki. To stop it, stop the request in the chat.'
/** The message above the LLM Wiki tree while an Antigravity watch is shown: Stop watching ends Codebook's watch only, not Antigravity's Agent panel. */
export const LLM_WIKI_ANTIGRAVITY_WATCHING_MESSAGE =
  'Codebook is watching Antigravity’s Agent panel. Stop watching does not stop the Agent panel; stop it in the Agent panel.'
/** The LLM Wiki view's wrapping message in Antigravity while only a stopped watch's reservation stands: Codebook no longer watches, and the Agent panel may still publish. */
export const LLM_WIKI_ANTIGRAVITY_RESERVATION_MESSAGE =
  'Codebook stopped watching Antigravity’s Agent panel, which may still publish this Wiki. To stop it, stop the request in the Agent panel.'
/** The message above the LLM Wiki tree in Devin Desktop while opening Devin Local and placing the request, before it is safe to ask the learner to press Enter. */
export const LLM_WIKI_DEVIN_OPENING_MESSAGE =
  'Preparing the LLM Wiki request in Devin Local…'
/** The message above the LLM Wiki tree while a Devin Desktop watch is shown after placement: Codebook prefilled Devin Local and the learner presses Enter there if the request is still a draft. */
export const LLM_WIKI_DEVIN_WATCHING_MESSAGE =
  'Codebook placed the request in Devin Local — press Enter there if it is still a draft. Stop watching ends Codebook’s watch, not Devin Local.'
/** The LLM Wiki view's wrapping message in Devin Desktop while only a stopped watch's reservation stands: Codebook no longer watches, and Devin Local may still publish if the session is running or sent later. */
export const LLM_WIKI_DEVIN_RESERVATION_MESSAGE =
  'Codebook stopped watching Devin Local, which may still publish this Wiki if the request is running or sent later. To stop it, stop or clear the request in Devin Local.'
/** What the Wiki page says to a question that several chats of the editor could take while none is chosen: the learner looks at the browser, so no question comes up in the editor. */
export const WIKI_QUESTION_CHAT_UNDECIDED_SENTENCE =
  'Codebook can send your question to Claude Code or to Codex, and none is chosen. Choose one in the editor’s setting codebook.wikiChat, then ask again.'
/** The message above the LLM Wiki tree while Codebook opens Claude Code and places the request, before it is safe to ask the learner to press Enter. */
export const LLM_WIKI_CLAUDE_OPENING_MESSAGE =
  'Preparing the LLM Wiki request in Claude Code…'
/** The message above the LLM Wiki tree while a run is watched whose request waits in Claude Code's prompt box or runs there. */
export const LLM_WIKI_CLAUDE_WATCHING_MESSAGE =
  'Codebook placed the request in Claude Code — press Enter there if it is still a draft. Stop watching ends Codebook’s watch, not Claude Code.'
/** The LLM Wiki view's wrapping message while only the reservation of a stopped watch of Claude Code stands. */
export const LLM_WIKI_CLAUDE_RESERVATION_MESSAGE =
  'Codebook stopped watching Claude Code, which may still publish this Wiki if the request is running or sent later. To stop it, stop or clear the request in Claude Code.'
/** The message above the LLM Wiki tree while Codebook opens Codex and copies the request, before there is something to paste. */
export const LLM_WIKI_CODEX_OPENING_MESSAGE =
  'Preparing the LLM Wiki request for Codex…'
/** The message above the LLM Wiki tree while a run is watched whose request the learner pastes into Codex. The clipboard may hold something else by the time it is read, so it names the press that copies the request again first. */
export const LLM_WIKI_CODEX_WATCHING_MESSAGE =
  'Codebook copied the request for Codex. If you have not sent it yet, press Copy Request Again, paste it into a new chat there and press Enter. Stop watching ends Codebook’s watch, not Codex.'
/** The message above the LLM Wiki tree once Codex works on the request, when nothing is left to paste. */
export const LLM_WIKI_CODEX_WORKING_MESSAGE =
  'Codex is preparing the LLM Wiki. Stop watching ends Codebook’s watch, not Codex.'
/** The LLM Wiki view's wrapping message while only the reservation of a stopped watch of Codex stands. */
export const LLM_WIKI_CODEX_RESERVATION_MESSAGE =
  'Codebook stopped watching Codex, which may still publish this Wiki if the request is running or sent later. To stop it, stop or clear the request in Codex.'
/** The command of the LLM Wiki view's title bar Refresh action. */
export const REFRESH_LLM_WIKI_COMMAND = 'codebook.refreshLlmWiki'
/** The command that a click on the view's attention or last-attempt row runs: it shows the row's full sentence, with Copy details. */
export const SHOW_LLM_WIKI_ATTENTION_COMMAND = 'codebook.showLlmWikiAttention'
/** The command that copies the chat request of the publisher's recovery ({@link wikiRequestsOf}). */
export const COPY_WIKI_RECOVERY_REQUEST_COMMAND =
  'codebook.copyWikiRecoveryRequest'
/** The command that reveals the Wiki folder in the system's file manager. */
export const REVEAL_WIKI_FOLDER_COMMAND = 'codebook.revealWikiFolder'
/** The button of the attention notice that copies its sentence. */
export const COPY_DETAILS_ACTION = 'Copy details'
/** The editor's command that manages workspace trust. Native trial N56 (2026-10-27): VS Code 1.142.0 and Cursor 3.27.12 both open their Workspace Trust editor with it; Cursor's Keyboard Shortcuts editor lists `workbench.trust.manage` and registers no `workbench.action.manageTrust`. */
export const MANAGE_WORKSPACE_TRUST_COMMAND = 'workbench.trust.manage'
/** What one inline action of an LLM Wiki view row is: the command it runs and the words of its title. The row function names an action by its key, the manifest contributes each command with a menu entry that tests `viewItem` for the key. */
export const LLM_WIKI_ROW_ACTIONS = {
  update: { command: UPDATE_DEEP_WIKI_COMMAND, title: 'Update LLM Wiki' },
  'stop-watching': {
    command: 'codebook.llmWiki.stopWatching',
    title: 'Stop Watching',
  },
  'cancel-run': { command: 'codebook.llmWiki.cancelRun', title: 'Cancel' },
  'open-chat': { command: 'codebook.llmWiki.openChat', title: 'Open Chat' },
  'copy-request': {
    command: 'codebook.llmWiki.copyRequest',
    title: 'Copy Request Again',
  },
  'show-output': { command: SHOW_WIKI_OUTPUT_COMMAND, title: 'Show Output' },
  'try-again': { command: GENERATE_DEEP_WIKI_COMMAND, title: 'Try Again' },
  'change-location': {
    command: 'codebook.llmWiki.changeLocation',
    title: 'Change Location',
  },
  'copy-recovery': {
    command: COPY_WIKI_RECOVERY_REQUEST_COMMAND,
    title: 'Copy Recovery Request',
  },
  'reveal-folder': {
    command: REVEAL_WIKI_FOLDER_COMMAND,
    title: 'Reveal Wiki Folder',
  },
  refresh: { command: REFRESH_LLM_WIKI_COMMAND, title: 'Refresh' },
  'open-folder': {
    command: 'codebook.llmWiki.openFolder',
    title: 'Open Folder',
  },
  'manage-trust': {
    command: 'codebook.llmWiki.manageTrust',
    title: 'Manage Workspace Trust',
  },
} as const

/** What the pane of the replay controls says in a folder the learner has not trusted yet, where nothing can be read ({@link studyHtml}). */
export const UNTRUSTED_FOLDER_PANE_TEXT =
  'Codebook shows your studies here once you trust this folder.'

/** What the LLM Wiki view says when the editor's command list lacks (or cannot list) its Manage Workspace Trust command ({@link MANAGE_WORKSPACE_TRUST_COMMAND}, run by {@link registerLlmWikiCommands}). */
export const LLM_WIKI_MANAGE_TRUST_FALLBACK_NOTICE =
  'Run "Workspaces: Manage Workspace Trust" from the Command Palette to trust this folder.'

/** What the LLM Wiki view says when the editor has the Manage Workspace Trust command ({@link MANAGE_WORKSPACE_TRUST_COMMAND}) but it failed to open; the cause is in Output › Codebook. */
export const LLM_WIKI_MANAGE_TRUST_FAILED_NOTICE =
  'Manage Workspace Trust could not open. Try "Workspaces: Manage Workspace Trust" from the Command Palette; the cause is in Output › Codebook.'

/**
 * What the LLM Wiki view says once the recovery request is copied.
 * @param chat - The chat that knows the request ({@link wikiRequestsOf}).
 * @returns The sentence that names it.
 * @example llmWikiRecoveryRequestCopiedNotice('Codex') // => 'Copied the recovery request. Paste it into Codex.'
 */
export const llmWikiRecoveryRequestCopiedNotice = (chat: string): string =>
  `Copied the recovery request. Paste it into ${chat}.`

/**
 * Sentence for a Wiki folder that does not exist, so Reveal Wiki Folder opens nothing.
 * @param outputLabel - The folder as the learner reads it.
 * @returns `The LLM Wiki folder <label> does not exist (yet). Generate LLM Wiki creates it.` (the first sentence is Issue #135 task 21's; the second names the next step)
 * @example llmWikiFolderMissingNotice('.codebook/wiki') // => 'The LLM Wiki folder .codebook/wiki does not exist (yet). Generate LLM Wiki creates it.'
 */
export const llmWikiFolderMissingNotice = (outputLabel: string): string =>
  `The LLM Wiki folder ${outputLabel} does not exist (yet). Generate LLM Wiki creates it.`

/**
 * Sentence for a Wiki output path where a file stands, so Reveal Wiki Folder opens nothing.
 * @param outputLabel - The path as the learner reads it.
 * @returns `The LLM Wiki folder <label> is a file, not a folder. Remove or rename that file, or change the location.`
 * @example llmWikiFolderIsFileNotice('.codebook/wiki') // => 'The LLM Wiki folder .codebook/wiki is a file, not a folder. Remove or rename that file, or change the location.'
 */
export const llmWikiFolderIsFileNotice = (outputLabel: string): string =>
  `The LLM Wiki folder ${outputLabel} is a file, not a folder. Remove or rename that file, or change the location.`

/**
 * Sentence for a Wiki output path whose entry is a link to nothing, so Reveal Wiki Folder opens nothing and does not promise that Generate LLM Wiki creates it (generation refuses a link).
 * @param outputLabel - The path as the learner reads it.
 * @returns `The LLM Wiki folder <label> is a link whose target is missing. Remove or fix the link, or change the location.`
 * @example llmWikiFolderDanglingLinkNotice('.codebook/wiki') // => 'The LLM Wiki folder .codebook/wiki is a link whose target is missing. Remove or fix the link, or change the location.'
 */
export const llmWikiFolderDanglingLinkNotice = (outputLabel: string): string =>
  `The LLM Wiki folder ${outputLabel} is a link whose target is missing. Remove or fix the link, or change the location.`

/**
 * Sentence for a Wiki output path that cannot be looked at, so Reveal Wiki Folder opens nothing and does not claim the folder is missing.
 * @param outputLabel - The path as the learner reads it.
 * @param code - The system error name of the failed look (`EACCES`, `ENOTDIR`, `ETIMEDOUT`, …).
 * @returns `The LLM Wiki folder <label> cannot be read (<code>). Check the path and its permissions, or change the location.`
 * @example llmWikiFolderUnreadableNotice('.codebook/wiki', 'EACCES') // => 'The LLM Wiki folder .codebook/wiki cannot be read (EACCES). Check the path and its permissions, or change the location.'
 */
export const llmWikiFolderUnreadableNotice = (
  outputLabel: string,
  code: string,
): string =>
  `The LLM Wiki folder ${outputLabel} cannot be read (${code}). Check the path and its permissions, or change the location.`

/**
 * Sentence for a Wiki location that cannot be worked out (the setting is empty or points outside the project), so Reveal Wiki Folder does not fail without a word.
 * @param reason - The message of the failure, as the setting check words it; one closing full stop is dropped.
 * @returns `Reveal Wiki Folder could not find the Wiki folder (<reason>). Change the location.`
 * @example llmWikiFolderLocationFailedNotice('Choose a nonempty local DeepWiki output directory.') // => 'Reveal Wiki Folder could not find the Wiki folder (Choose a nonempty local DeepWiki output directory). Change the location.'
 */
export const llmWikiFolderLocationFailedNotice = (reason: string): string =>
  `Reveal Wiki Folder could not find the Wiki folder (${reason.replace(/\.$/, '')}). Change the location.`

/** How long Reveal Wiki Folder waits for the file system to look at the Wiki output path (ms): a dead network mount never answers, and the learner is told it cannot be read instead of getting no feedback. */
export const WIKI_FOLDER_STAT_TIMEOUT_MS = 3_000

/** The cap on the text two failed reads are compared by, so a message that embeds a long dump keeps the memory of the last failure small. */
export const FAILURE_KEY_MAX_LENGTH = 500

/**
 * Sentence for a Wiki folder in a remote window, where Reveal Wiki Folder opens folders of this computer only.
 * @param remoteName - The editor's `env.remoteName`.
 * @returns `Reveal Wiki Folder opens folders on this computer only; the Wiki folder is on <remote name>. Open it from a terminal in this window, which runs in that remote environment, not on this computer.` (the first sentence is Issue #135 task 21's; the second names the next step)
 * @example llmWikiFolderRemoteNotice('ssh-remote') // => 'Reveal Wiki Folder opens folders on this computer only; the Wiki folder is on ssh-remote. Open it from a terminal in this window, which runs in that remote environment, not on this computer.'
 */
export const llmWikiFolderRemoteNotice = (remoteName: string): string =>
  `Reveal Wiki Folder opens folders on this computer only; the Wiki folder is on ${remoteName}. Open it from a terminal in this window, which runs in that remote environment, not on this computer.`

/** How often the extension looks for a newly published manifest while a Wiki update is watched. */
export const WIKI_UPDATE_WATCH_POLL_MS = 2_000
/** How often the reader page asks for the update state while a run is active. */
export const WIKI_UPDATE_STATUS_POLL_MS = 2_000
/** How many conflict paths an update sentence names before "and N more". */
export const WIKI_UPDATE_SHOWN_PATH_LIMIT = 3
/** How many characters of one repository file name the Wiki update request quotes; a cloned repository chooses its names, so a long one is cut instead of filling the request. */
export const WIKI_UPDATE_PROMPT_PATH_LIMIT_CHARS = 200
/** How many characters of a reason an agent, the CLI or a thrown error supplied an update sentence shows before the full text moves to its disclosure, and how many of a freshness reason the label shows; the Wiki's rail is 170 to 210 px wide and "On this page" sits below. A sentence Codebook writes itself ends with its next step and stays whole. */
export const WIKI_UPDATE_REASON_LIMIT_CHARS = 160
/** How long after a press of Update LLM Wiki the reader page keeps asking quickly for the run the learner still has to confirm in the editor. */
export const WIKI_UPDATE_START_WAIT_MS = 120_000
/** How often the reader page asks for the update state while no run is active and its tab is visible. */
export const WIKI_UPDATE_IDLE_POLL_MS = 15_000
/** How long the Wiki reader gathers reported file changes before its source-change stamp rises once: a checkout or an agent writes many files in one burst. */
export const WIKI_SOURCE_CHANGE_DEBOUNCE_MS = 1_000
/** How long after a freshness check the reader page does not ask for another one when the learner only comes back to it; a finished run, a publish or a changed source still asks at once. A check hashes every indexed source and runs Git. */
export const WIKI_FRESHNESS_MIN_INTERVAL_MS = 5_000
/** How many failed status reads in a row the reader page lets a running update survive before it says it lost contact with the editor. */
export const WIKI_UPDATE_STATUS_RETRY_LIMIT = 3
/** The id of the visually hidden element that names, as written, the file and line the rail's entry of a Wiki page opens. The entry's link refers to it as its description; the target shown beside the link carries no id and is hidden from assistive technology, because Chrome reads its wrap points as spaces. The publisher prints the same id (a page has one entry), and the reader gives it to the description it adds to a site published without one. */
export const WIKI_OPEN_TARGET_ELEMENT_ID = 'codebook-open-target'
/** The ids of the reader's own page: those of its shell (`reader-shell.html`) and of its page scripts. The publisher prints an element of an article that carries one with `page-` before it (`contentIdRenames` in `render-wiki.mjs`), so a link to such a heading needs that id. A test holds the shell's ids equal to these. */
export const WIKI_READER_ELEMENT_IDS: ReadonlySet<string> = new Set([
  'article-title',
  'codebook-heading-hits',
  'codebook-heading-query',
  'qa-form',
  'qa-input',
  'qa-response',
  'theme-toggle',
  WIKI_OPEN_TARGET_ELEMENT_ID,
  'codebook-update-status',
  'shortcut-title',
  'shortcut-tooltip',
])
/** What the reader's 403 says to a request whose Host is not its own loopback host or a loopback forward of it, which a learner sees in the browser when the editor forwards the reader to another host (a tunnel, a browser-based editor). */
export const WIKI_READER_FOREIGN_HOST_REFUSAL =
  'The Wiki reader answers only on this computer, at its own loopback address or at the loopback address the editor forwards it to. This address is neither, so the reader shows no page.'
/** How many UTF-8 bytes the reader may add to one page beside its rail entries' links (the shown target and its description, each printing the path escaped), counted by `Buffer.byteLength` and not in UTF-16 code units; the bound counts only these targets and not the bytes the filter ({@link withServedAddresses}) adds afterwards when it renames a refused attribute (for example `referrerpolicy` to `data-codebook-unlinked`) or puts in the caller's tag. An entry past it keeps its link alone, as an entry whose address names no target does. A path of quotes written raw in a single-quoted address prints as six characters in each of the two copies, so a page of 2 MB made of such entries was served at 24.7 MB, about 12 times its file, where the reader's limits count about twice ({@link WIKI_PAGE_FILE_LIMIT_BYTES}); with this bound the targets make a page at most one page file limit larger than its file. An ordinary page has one entry that adds a few hundred bytes. */
export const WIKI_OPEN_TARGET_ADDED_BYTES_LIMIT = 2_097_152
/** How long after the window's `load` event the reader page writes the sentence into the line that says the overview stands in for a missing page. The line is in the page, empty, before that, so its text is a change of a status region that already exists; a screen reader speaks the page itself while it loads. */
export const WIKI_MISSING_PAGE_TEXT_DELAY_MS = 150
/** How many characters of the page path named in the address the missing-page line shows at most; anyone can write the address, so a longer value gets the sentence without the path instead of filling the reading column. */
export const WIKI_MISSING_PAGE_PATH_LIMIT_CHARS = 200
/** The longest line of the Cursor CLI's event stream a Wiki question reads: its longest one repeats the whole request ({@link WIKI_CURSOR_PROMPT_LIMIT_BYTES}), written as JSON. */
export const WIKI_CURSOR_STREAM_LINE_LIMIT_BYTES = 1_048_576
export const WIKI_CURSOR_PROMPT_LIMIT_BYTES = 131_072
/** The most UTF-8 bytes of a Wiki question's excerpts, which leaves room for the instructions and the longest question ({@link WIKI_QUESTION_LIMIT_CHARS}) below {@link WIKI_CURSOR_PROMPT_LIMIT_BYTES}. */
export const WIKI_EXCERPTS_LIMIT_BYTES = 114_688
export const WIKI_HTTP_BODY_LIMIT_BYTES = 8_192
/** How long the Wiki reader lets a worker thread prepare one page (bind its addresses and read its tags) before it stops the worker and answers the learner that the page is not shown. An ordinary page of more than 1 MB took 0.17 to 0.22 s through a new worker on the development host (16 CPUs, Node 24), the worker's start included, and 0.48 to 0.54 s under coverage; a two-core runner takes several times as long. A page built to make the HTML parser slow takes from 13 s to minutes. Ten seconds leave an ordinary page a margin of about eighteen times under coverage, and a crafted page stops its worker by then while the editor's own thread runs on. */
export const WIKI_PAGE_SERVE_DEADLINE_MS = 10_000
/** How much old-generation heap a Wiki page worker may use, in megabytes; a worker that needs more ends with `ERR_WORKER_OUT_OF_MEMORY`, and the reader answers its page with the refusal page of a page that needs more memory (`memory-limit`), whose sentence advises no reload, which would only run another worker to the same end, and asks the editor chat to split the page, which an update alone renders the same again. The worker runs in the editor's extension host process, where a page of 20 MB took 1.6 GB and one of 60 MB 4.1 GB before the deadline without a limit, and {@link WIKI_PAGE_WORKER_CONCURRENCY_LIMIT} workers may run at once; Electron's V8 may also keep every isolate of the process in one pointer-compression area. Why not less than 512 MB: on a Node build without pointer compression (the system Node, or a remote's Node, where the extension runs in a WSL or SSH window), a worker that reached a limit of 256 MB with a page of 2 MiB of nested formatting elements (`<b>`, `<i>`, `<u>`, `<s>`) aborted the whole process (`FATAL ERROR: Reached heap limit`) in about half the runs, which ends every extension of the window, instead of ending its thread; at 512 MB the nested `<b>` page ended as `memory-limit` in every run, and 29 crafted shapes of 2 MiB ended cleanly (refused, served or stopped at the deadline). A build with pointer compression (Electron's) did not abort under either limit. Under 512 MB (Node 24.21.0 without pointer compression, the development host; peak of the process's resident memory) the ordinary page of 1.14 MB was served at 0.22 GB, pages of 2 MiB of sections or dense links at 0.38 GB and an attribute-heavy page or a page of table cells of 2 MiB at 0.61 to 0.63 GB, and the nested `<b>` page was refused at 0.69 GB; the page file limit ({@link WIKI_PAGE_FILE_LIMIT_BYTES}) keeps a page within that size, so two workers at once stay under about 1.4 GB. The editor hosts themselves (VS Code, Cursor) are not measured here. */
export const WIKI_PAGE_WORKER_HEAP_LIMIT_MB = 512
/** The largest page file the Wiki reader reads and prepares, in bytes (2 MiB); a larger one is answered with the refusal page before any byte of it is read, as its size is looked at first, and its read stops one byte past the limit. A generated page has a few hundred kilobytes at most; the ordinary page of the timing tests has 1.14 MB. Under {@link WIKI_PAGE_WORKER_HEAP_LIMIT_MB} a page of 2 MiB of sections or dense links is served (at 0.38 GB peak of the process, Node 24), and a page of this size built to take more is refused by the heap limit or stopped at the deadline, at 0.69 GB at most in the shapes measured; under the same heap limit the former file limit of 8 MB let a page take 0.5 to 0.75 GB of the editor's process. Without this limit a file of any size was read whole into the editor's process and copied twice (a string and the worker's copy) before the worker refused it. The bundled skill's renderer (`render-wiki.mjs`) refuses a rendered page larger than this before it writes any page, with a sentence that tells the agent to split the page, and counts the page as it can stand on disk, one byte more for each line end that a checkout with CRLF line ends (Git's `core.autocrlf` on Windows) writes as two, so a page this build publishes is never refused for its size, also in such a checkout of a committed Wiki; the publisher of 0.2.30.0 and earlier wrote a page of any size (the reader of 0.2.30.0 read up to 8 MB of it, and earlier readers read a page whole, whatever its size), so the refusal's sentence names an earlier Codebook beside a hand edit; a test holds its number equal to this one, since a skill script imports nothing of the extension. */
export const WIKI_PAGE_FILE_LIMIT_BYTES = 2_097_152
/** How many Wiki page workers prepare pages at once; a page asked for while all of them are busy waits for the first one free. A page built to make the parser slow keeps its worker's core busy until the deadline, so pages opened at once (tabs restored, or a page that names others) take two cores at most, whatever the machine. */
export const WIKI_PAGE_WORKER_CONCURRENCY_LIMIT = 2
/** How many Wiki pages may wait for a page worker at once, besides the {@link WIKI_PAGE_WORKER_CONCURRENCY_LIMIT} prepared; a page asked for while that many wait is refused at once with the refusal page that says to reload it in a moment, and the Wiki reader refuses it before it reads its file ({@link takeWikiPagePlace}). Each waiting page keeps its page (up to {@link WIKI_PAGE_FILE_LIMIT_BYTES}, and a string of up to twice that) in the editor's extension host, and without a bound a probe kept 100 pages waiting beside two workers. The bound also bounds the wait: each worker answers its page by {@link WIKI_PAGE_SERVE_DEADLINE_MS}, so the last of four pages waiting for two workers gets one within two deadlines (20 s), and a page that has waited {@link WIKI_PAGE_WAIT_LIMIT_MS} without a worker is answered as busy. A worker stopped after its page keeps its place until its thread has ended or is counted as lost ({@link WIKI_PAGE_WORKER_STOP_LIMIT_MS}), and meanwhile the line takes one more page for it, so the pages prepared and waiting stay within the pages the reader holds at once, and a page the reader admitted is not refused while a worker ends. Four is twice the workers: tabs restored at once, or a page and the pages it names, still get their pages. */
export const WIKI_PAGE_WAITING_LIMIT = 4
/** How long a Wiki page may wait for a page worker, in milliseconds; a page that has waited this long without a worker leaves the line of waiting pages and is answered with the refusal page that says to reload it in a moment, so the reader gives its place back ({@link takeWikiPagePlace}). Its deadline ({@link WIKI_PAGE_SERVE_DEADLINE_MS}) still counts from when a worker takes it. A page waits so long only where stopped threads do not end (a Node defect): while as many threads are lost as {@link WIKI_PAGE_WORKER_CONCURRENCY_LIMIT}, a further stopped worker keeps its place until a thread has ended ({@link WIKI_PAGE_WORKER_STOP_LIMIT_MS}), and the pages behind it waited for good. Otherwise the last of {@link WIKI_PAGE_WAITING_LIMIT} pages waiting for two workers gets one within two deadlines (20 s) when the stopped threads end at once, as they did in about 2 ms on the development host; 30 seconds leave that wait a third more and the learner an answer instead of a page that never loads (the owner's choice, Cycle 0047 D7). */
export const WIKI_PAGE_WAIT_LIMIT_MS = 30_000
/** How long a stopped Wiki page worker keeps its place among the busy ones while its thread ends, in milliseconds. A stop of a busy thread took about 2 ms on the development host, and `terminate` settles once the thread has ended; a thread that has not ended by then is counted as lost and gives its place back, so the pages waiting behind it get a worker instead of waiting for good, as they did behind a thread that never emitted its exit (only a Node defect does so). A lost thread may still hold its heap (up to {@link WIKI_PAGE_WORKER_HEAP_LIMIT_MB}); so while as many threads are lost as {@link WIKI_PAGE_WORKER_CONCURRENCY_LIMIT}, a further stop past this time keeps its place until its thread has ended or a lost thread has ended, and the threads alive at once are never more than twice that limit. A lost thread that ends later is counted as lost no more, and the oldest stop that kept its place past this time is counted as lost in its stead and gives its place back. */
export const WIKI_PAGE_WORKER_STOP_LIMIT_MS = 5_000
/** How long a Wiki page worker that answered its page waits for the next one before it is stopped, in milliseconds; every page it serves starts the wait again. A waiting worker prepares the next page without loading the reader's code again (on the development host an 18 KB page took 34 to 46 ms through a new worker and 4 to 6 ms through a waiting one, a page of 1.14 MB 150 to 210 ms and 133 to 148 ms). It keeps its thread and the heap its pages grew it to, not only its last page's, which is why only a worker within {@link WIKI_PAGE_WORKER_REUSE_HEAP_LIMIT_BYTES} waits; a worker nobody uses gives both back when the wait ends. */
export const WIKI_PAGE_WORKER_IDLE_MS = 60_000
/** The largest heap (V8's `total_heap_size`, the heap the thread holds) with which a Wiki page worker that answered its page waits for the next one, in bytes; a worker that holds more after its page is stopped, and the next page gets a new worker. A waiting worker keeps the heap its pages grew it to: on the development host (Node 24) one page of 18 KB left 18 to 20 MB, of 256 KB about 51 MB, of 1.14 MB 150 to 190 MB, of 2 MB 150 to 240 MB, and six pages of 256 KB in a row 142 MB, so without this bound a worker that keeps getting pages held the heap of its largest page for good (about 0.64 GB after an 8 MB page). 64 MiB keeps the reuse for the small pages it pays off for (an 18 KB page took 6 ms through a waiting worker against about 50 ms through a new one), and a few such pages in a row. */
export const WIKI_PAGE_WORKER_REUSE_HEAP_LIMIT_BYTES = 67_108_864
/** How long an answer of the Wiki reader may make no progress, in milliseconds: a page, a refusal page, a file of the Wiki, its own script or a JSON answer whose connection takes none of it for this long is ended, and its connection closed. The time counts from when the reader starts to send the answer, and again from each part of it ({@link WIKI_RESPONSE_PART_BYTES}) the connection takes, so a browser that keeps reading, however slowly, receives the whole answer. A page keeps its place among the pages in hand ({@link takeWikiPagePlace}) until its answer is received or ended. Why: a client that stopped reading kept a prepared page's bytes in the extension host, past the pages the reader holds at once, for as long as its connection lived (Codex measured twelve such answers keeping about 24 MiB); a limit on the whole send instead cut every answer larger than a slow link carries within it, such as an image over a remote window's forwarded port. A file of the Wiki is open only while one part of it is read, not while its answer waits for the browser, so neither a slow nor a stalled browser keeps a file open, which on Windows refuses the publisher's swap of the folder (the swap gives up after about 2.25 s). Over loopback a client on the development host received 64 MiB in 94 to 151 ms (Node 24 `fetch`), so a browser that reads takes far less than 30 seconds for any part. */
export const WIKI_RESPONSE_SEND_LIMIT_MS = 30_000
/** How many bytes of an answer the Wiki reader hands its connection at a time, in bytes: a body larger than this (a page, a file of the Wiki) is sent in parts of this size, each once the connection has taken the one before, and each part taken counts as progress for the send limit ({@link WIKI_RESPONSE_SEND_LIMIT_MS}). A file of the Wiki is opened for each part and closed before the part is sent, so its answer holds one part in the extension host and no open file while it waits. 64 KiB is the part a file's read stream reads at a time: over a link of 70 KB/s, as a remote window's forwarded port may be, a part is taken in about a second, far within the send limit, and a file of 16 MiB costs 256 opens. */
export const WIKI_RESPONSE_PART_BYTES = 65_536
/** The values of a request's `Sec-Fetch-Dest` header for which the Wiki reader prepares and serves a page: the browser opens it as a document, or in a frame (an editor's browser preview). Its pages make no other request for a page: their policy refuses frames and objects, no script of theirs runs, and the reader's own script fetches only its routes. A page asked for as anything else (an image, media, a style sheet, a font, a track, a script, a fetch) would start a page worker for nothing, many at a time from one page; a request without the header (a client that is no browser) is served. */
export const WIKI_PAGE_NAVIGATION_DESTINATIONS: readonly string[] = [
  'document',
  'iframe',
]
export const BOOK_SCHEMA_VERSION = 1
export const BOOK_SCHEMA_VERSION_V2 = 2
export const BOOK_STORAGE_FORMATS = [
  { version: BOOK_SCHEMA_VERSION_V2, suffix: '.book.v2.json' },
  { version: BOOK_SCHEMA_VERSION, suffix: '.book.v1.json' },
] as const
export const BOOK_ID_LIMIT_CHARS = 64
export const BOOK_MAX_NODES = 64
export const BOOK_MAX_EDGES = 128
export const BOOK_MAX_SECTIONS = 12
export const BOOK_MAX_ANCHORS = 8
export const BOOK_MAX_LINKS = 8
export const BOOK_MAX_SOURCES = 32
export const BOOK_SECTION_LIMIT_CHARS = 12_000
export const BOOK_TITLE_LIMIT_CHARS = 160
export const BOOK_MAX_REVISIONS = 20
/** How many books stand in a library's own folder; the ones published later go to {@link BOOK_LATER_FOLDER}. It stays at this number: a Codebook before 0.2.212 reads no library with more books in that folder. */
export const BOOK_OWN_FOLDER_LIMIT = 64
/** The folder below a library's own one for every book published once that one is full; {@link RepositoryBookStore} makes it. */
export const BOOK_LATER_FOLDER = 'books'
/** What a refusal calls {@link BOOK_LATER_FOLDER} when something else stands at its path ({@link describeNoStorageFolder}). */
export const BOOK_LATER_FOLDER_SUBJECT = 'Folder for later books'
/** How many books a library's list describes, the ones written last: each of them is read whole for it ({@link RepositoryBookStore.list}). */
export const BOOK_LIST_LIMIT = 64
/** How many ids of the books that the list leaves out one answer names to a chat, the ones written last ({@link readRepositoryResource}). */
export const BOOK_UNLISTED_IDS_LIMIT = 256
/** How a learner reaches a book that the lists leave out; the Repository Wiki pane and the editor's view of it say so. */
export const OLDER_BOOKS_ROUTE =
  'Every book is kept. To open an older one, press Open article in a browser replay that used it, or ask your agent for it.'
export const BOOK_REVISION_LIMIT_BYTES = 4_194_304
export const BOOK_FILE_LIMIT_BYTES = 8_388_608
export const BOOK_PREPARE_TIMEOUT_MS = 20_000
export const BOOK_SOURCE_CONCURRENCY = 4
export const REPOSITORY_BROWSER_PROFILE = 'repository-browser'
/** The item the reader selects while no study is shown. A study may name an article with the same id, so {@link isNoStudySelection} tells the two apart. */
export const NO_STUDY_ITEM_ID = 'repository/workspace/overview'
/** The `repository-browser` adapters a version 1 or 2 configuration may name; `adapter` stays the Next default for older readers. */
export const REPOSITORY_BROWSER_ADAPTERS = [
  'next-dev-webpack',
  'vite-dev',
] as const
/** The adapters a version 3 configuration may name: those of versions 1 and 2 plus `react-scripts-dev` (Cycle 0083, decision D7: version 3 only), `expo-web-dev` (Cycle 0089, DX-1: version 3 only) and `static-page` (Cycle 0105: version 3 only). The one list that the version 1/2 and version 3 schemas and the profile contract derive from. */
export const OPERATIONS_REPOSITORY_BROWSER_ADAPTERS = [
  ...REPOSITORY_BROWSER_ADAPTERS,
  'react-scripts-dev',
  'expo-web-dev',
  'static-page',
] as const
export const NODE_TEST_PROFILE = 'node-test'
/** The profile of a run of the repository's own Node HTTP server: one declared request, stopped in its handler source. */
export const NODE_SERVER_PROFILE = 'node-server'
/** The profile of one run of a repository-owned Node script: no port and no request, stopped in the script's own source, ended by the script's exit. */
export const NODE_SCRIPT_PROFILE = 'node-script'
/** The profile of one run of a repository-owned Rust crate test under Codebook's built-in `codebook-lldb` adapter (API 1.52, Cycle 0176). */
export const RUST_TEST_PROFILE = 'rust-test'
/** The profile of one run of a repository-owned Rust Cargo binary under Codebook's built-in `codebook-lldb` adapter (API 1.54, Cycle 0180). */
export const RUST_BIN_PROFILE = 'rust-bin'
/** Debug type contributed by Codebook for owner-gated `lldb-dap` sessions. */
export const RUST_LLDB_DEBUG_TYPE = 'codebook-lldb'
/** Prefix of the debug session name of a `rust-test` run (`codebook rust test <runId>`). */
export const RUST_LLDB_SESSION_NAME_PREFIX = 'codebook rust test '
/** Prefix of the debug session name of a `rust-bin` run (`codebook rust bin <runId>`). */
export const RUST_BIN_LLDB_SESSION_NAME_PREFIX = 'codebook rust bin '
/**
 * How long the learner's own program may run in all during one run, its pauses left out: a test, a script or a binary of any language until it ends, a test until the stop it is asked for, and Vitest while it lists its test files.
 * It protects the machine and the next run from a program that never ends; the run then fails with a sentence that names this time. Five minutes, because a test file that first builds its data or starts a database takes minutes, and half of a run's ten ({@link REPOSITORY_RUN_TIMEOUT_MS}) stay for its pauses.
 */
export const PROGRAM_RUNNING_TIMEOUT_MS = 300_000
/** Maximum number of CLI arguments a `rust-bin` declaration may pass. */
export const RUST_BIN_MAX_ARGS = 32
/** Maximum character length of a single CLI argument in a `rust-bin` declaration. */
export const RUST_BIN_ARG_MAX_CHARS = 1_024
/** Maximum total UTF-8 byte length across all CLI arguments in a `rust-bin` declaration. */
export const RUST_BIN_ARGS_MAX_BYTES = 8_192
/** Maximum character length of the full redacted argument preview shown inside a `rust-bin` confirmation modal; longer previews are refused before confirmation so no trailing option is ever hidden. */
export const RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS = 1_024
/** Maximum size in bytes of a `.cargo/config.toml` or `.cargo/config` file inspected before a `rust-bin` build. */
export const RUST_BIN_CARGO_CONFIG_MAX_BYTES = 1024 * 1024
/** Maximum length of a `rustc -vV` host target triple. */
export const RUST_HOST_TRIPLE_MAX_CHARS = 128
/** Maximum time allowed for `cargo metadata --no-deps --format-version 1` during a `rust-test` start. */
export const RUST_TEST_METADATA_TIMEOUT_MS = 15_000
/** The longest a Cargo build of a Rust run may take in all; a first build of a workspace with several hundred crates takes minutes on a small machine. */
export const RUST_BUILD_TIMEOUT_MS = 1_200_000
/** The longest a Cargo build may say nothing, on either channel. Cargo speaks at the start and at the end of each compile step, so a silence is one long step, or a wait for another Cargo that holds the lock. It is as long as the longest whole build an earlier version allowed, so no build that ended well then ends now. */
export const RUST_BUILD_SILENCE_TIMEOUT_MS = 300_000
/** Makes Cargo report how many compile steps are done although nobody looks at a terminal (it writes `Building [==>  ] 143/390: …` and a carriage return); it must state a width then. Given as `--config`, not as environment variables, so build scripts do not inherit it. */
export const RUST_CARGO_PROGRESS_ARGUMENTS = [
  '--config',
  'term.progress.when="always"',
  '--config',
  'term.progress.width=100',
] as const
/** The most characters of an unfinished Cargo line kept while its end is awaited. */
export const RUST_CARGO_LINE_LIMIT_CHARS = 65_536
/** The most characters of a line of Cargo's that stands for the state of a build, once its private folders are hidden. */
export const RUST_BUILD_STATE_LIMIT_CHARS = 160
/** The longest line of Cargo's that is taken for a state at all; a longer one is left out whole, never cut before its private folders are hidden. */
export const RUST_BUILD_STATE_LINE_LIMIT_CHARS = 2_048
/** The most features one Rust declaration names. */
export const RUST_MAX_FEATURES = 32
/** The most characters of one declared Cargo feature. */
export const RUST_FEATURE_NAME_LIMIT_CHARS = 128
/** Maximum time allowed for `<test-binary> --list --format terse` to verify exact test existence. */
export const RUST_TEST_LIST_TIMEOUT_MS = 10_000
/** Maximum time allowed for the `cargo test` run whose runner records the test's environment instead of running it; the binary is already fresh, so nothing compiles. */
export const RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS = 30_000
/** Maximum time allowed for the probed `rustc` to compile Codebook's environment recorder (a few dozen lines, std only) before the capture's `cargo test` starts it as the test runner. */
export const RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS = 30_000
/** Largest record file the environment capture reads; one record is bounded by the system's limit on a program's arguments and environment (1 MiB on macOS, 2 MiB on a default Linux), so a larger file is no record of Codebook's recorder. */
export const RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES = 4 * 1024 * 1024
/** Maximum time allowed for `codebook-lldb` to start and answer its initial launch handshake. */
export const RUST_TEST_LAUNCH_TIMEOUT_MS = 15_000
/** Maximum time for an isolated Rust tool version/status probe (`cargo`, `rustc`, `lldb-dap`, `DevToolsSecurity`). */
export const RUST_TOOLCHAIN_PROBE_TIMEOUT_MS = 5_000
/** Maximum bytes accepted from a single Rust tool version or path probe line. */
export const RUST_TOOLCHAIN_PROBE_MAX_LINE_BYTES = 16_384
/** Maximum bytes accepted from all of a Rust tool version or path probe's stdout. */
export const RUST_TOOLCHAIN_PROBE_MAX_STDOUT_BYTES = 65_536
/** The longest version read from a Rust tool's `--version` answer (its first line; for `lldb-dap` the line that holds `version`, with the `liblldb:` build) that counts as its version; with a longer one the probe tries the next candidate. */
export const RUST_TOOLCHAIN_VERSION_LINE_MAX_CHARS = 200
/** Maximum length of a Rust test path (`module::submod::test_name`) accepted in a configuration. */
export const RUST_TEST_NAME_LIMIT_CHARS = 240
/** Cap for `cargo metadata --no-deps --format-version 1` stdout (single JSON line), per line and in all. */
export const RUST_TEST_METADATA_MAX_BYTES = 16 * 1024 * 1024
/** The largest package `Cargo.toml` a `rust-test` plan reads to learn whether the selected target sets `harness = false`; a larger manifest refuses the run before any of it is parsed. */
export const RUST_TEST_MANIFEST_MAX_BYTES = 1024 * 1024
/** How many workspace package names a `rust-test` refusal for an unknown declared package lists, so a large workspace keeps the refusal short. */
export const RUST_TEST_MAX_AVAILABLE_PACKAGES = 20
/** Maximum bytes of one Cargo JSON message line of `cargo test --no-run --message-format=json`. */
export const RUST_TEST_CARGO_JSON_MAX_LINE_BYTES = 1024 * 1024
/** Maximum bytes of the whole Cargo JSON stream of `cargo test --no-run --message-format=json`. */
export const RUST_TEST_CARGO_JSON_MAX_STDOUT_BYTES = 32 * 1024 * 1024
/** How many of Cargo's last stderr lines a `RUST_TEST_BUILD_FAILED` message quotes, so it names the compile error without the whole log. */
export const RUST_TEST_BUILD_FAILURE_STDERR_LINES = 6
/** Maximum bytes of one line of `<exe> --list --format terse` output. */
export const RUST_TEST_LIST_MAX_LINE_BYTES = 16_384
/** Maximum bytes of all `<exe> --list --format terse` output. */
export const RUST_TEST_LIST_MAX_STDOUT_BYTES = 4 * 1024 * 1024
/** The most test names, or package folders, an error suggests in place of a declared one that does not exist. It keeps the error short enough to read whole; the closest names come first. */
export const MAX_SUGGESTED_TESTS = 8
/** Maximum bytes of one line the environment capture's commands (the recorder's `rustc` compile and `cargo test`) may print; neither the compiler nor Codebook's recorder writes stdout, so it stays small. */
export const RUST_TEST_ENVIRONMENT_CAPTURE_MAX_LINE_BYTES = 65_536
/** Maximum bytes the environment capture's commands (the recorder's `rustc` compile and `cargo test`) may print in all; neither the compiler nor Codebook's recorder writes stdout, so it stays small. */
export const RUST_TEST_ENVIRONMENT_CAPTURE_MAX_STDOUT_BYTES = 1024 * 1024
/** Maximum lifetime of an unclaimed `codebookRustOwner` launch token before automatic expiry. */
export const RUST_LLDB_LAUNCH_TOKEN_TTL_MS = 30_000
/** The longest DAP message body (its declared `Content-Length`, 16 MiB) Codebook reads from `lldb-dap`; a longer one fails the session's message stream. */
export const LLDB_DAP_MAX_BODY_BYTES = 16 * 1024 * 1024
/** The longest DAP message header Codebook reads from `lldb-dap` before its blank line (a header is `Content-Length: <n>`); a longer one fails the session's message stream. */
export const LLDB_DAP_MAX_HEADER_BYTES = 1_024
/** The blank line that ends a DAP message header from `lldb-dap`; the message body starts right after it. */
export const LLDB_DAP_HEADER_SEPARATOR = '\r\n\r\n'
/** The shortest wait after `SIGTERM` to `lldb-dap`'s process group before `SIGKILL`, so the group gets time to exit on its own when half the stop budget is shorter. */
export const LLDB_DAP_SIGTERM_MIN_WAIT_MS = 50
/** The longest wait between checks whether `lldb-dap`'s process group is gone while Codebook ends it; the shorter of it and {@link EXTENSION_BUILD_TREE_POLL_MS} applies. */
export const LLDB_DAP_TREE_POLL_MAX_MS = 50
/** Timeout waiting for `lldb-dap` to acknowledge the updated `setBreakpoints` after disarming a reached stop. */
export const RUST_LLDB_DISARM_ACK_TIMEOUT_MS = 3_000
/** How many stack frames the `stackTrace` request of a reached `rust-test` stop asks `lldb-dap` for while no history records the run; only the top one is compared with the stop. While a history records the run, the same request asks for {@link RUST_REPLAY_DEBUG_MAX_FRAMES}, the replay's frames. */
export const RUST_LLDB_STACK_TRACE_LEVELS = 5
/** How long each `stackTrace`, `scopes` or `variables` read of a reached `rust-test` stop waits for `lldb-dap`; a `stackTrace` past it fails the run (`pause-failed`), a `scopes` or `variables` read past it leaves the stop's values unavailable and the run goes on. */
export const RUST_LLDB_INSPECTION_TIMEOUT_MS = 20_000
/** How many levels deep the toolchain's Rust formatters nest one struct's summary once Codebook bounds them ({@link rustSummaryBoundCommand}); below it a field reads `…`. Measured at a stop whose local owned a parsed program: no answer in 5 minutes without a bound, 3.9 s for the whole Locals list with this one. */
export const RUST_SUMMARY_NESTING_LIMIT = 3
/** The most bytes the toolchain's Rust formatters read for one text ({@link rustSummaryBoundCommand}); a longer one ends in `…`. A variable without a value yet can claim billions. */
export const RUST_SUMMARY_TEXT_LIMIT = 65_536
/** The most elements they read one by one for the text of an `OsString` or a path: longer than any path a system takes. */
export const RUST_SUMMARY_LIST_LIMIT = 4_096
/** Maximum captured stdout/stderr bytes buffered in memory for the libtest verdict of a `rust-test` run; the output tail rolls on past it. */
export const RUST_TEST_VERDICT_OUTPUT_MAX_BYTES = 256 * 1024
/** How long a failed `rust-test` run waits for its output terminal to close before it reports the failure's cleanup. */
export const RUST_TEST_FAILED_RUN_TERMINAL_CLOSE_MS = 2_000
/** How many of the last output lines of a Rust test the run resource shows. */
export const RUST_OUTPUT_TAIL_LINES = 80
/** The longest output line, in characters as the channel's redactor released it, that the Rust output tail shows; a longer line, whole or while it waits for its end, reads as one marker line and is never shown in part ({@link createRustOutputTail}). Bounds the tail's memory when a test prints a long line. */
export const RUST_OUTPUT_TAIL_LINE_CHARS = 4_096
/** How long one `codebook_status` waits for the passive Rust toolchain probe before it names the check as still running; the probe itself ends at its own deadlines ({@link RUST_TOOLCHAIN_PROBE_TIMEOUT_MS} per program) and its answer serves the next call, so a hanging rustup proxy never holds the status call longer than this, as the node-test and Bun readiness waits do ({@link NODE_TEST_READINESS_TIMEOUT_MS}, {@link BUN_TEST_STATUS_WAIT_MS}). A `rust-test` start waits for the probe's own answer. */
export const RUST_TOOLCHAIN_STATUS_WAIT_MS = 2_000

/** How long Codebook waits for `lldb-dap` to acknowledge the `continue` that resumes a `rust-test` pause; past it the test's state is unknown and the run fails (`pause-failed`) instead of leaving `codebook_continue` waiting. */
export const RUST_LLDB_CONTINUE_ACK_TIMEOUT_MS = 10_000
/** The same wait while `lldb-dap` still works on a read of the stop that ran out of time: it takes one request after the other, so the `continue` waits behind that read, and the run is not over because of it. */
export const LLDB_BUSY_CONTINUE_ACK_TIMEOUT_MS = 60_000

/** The folder of rust-test histories beside `node-scripts.v1`, so older Codebooks never read it. */
export const RUST_TEST_HISTORY_DIRECTORY = 'rust-tests.v1'
/** The `formatVersion` of a rust-test or rust-bin history header; a header above it fails, so an older reader of a newer history neither lists nor deletes it. */
export const RUST_HISTORY_FORMAT_VERSION = 1
/** The header format of a rust-test or rust-bin history whose declaration names a Cargo folder, features or an example; every other history keeps format 1, which older versions read. */
export const RUST_CARGO_OPTIONS_HISTORY_FORMAT_VERSION = 2
/** The `version` of a rust-test history's seal, separate from the header format so a header change never rejects existing seals. */
export const RUST_TEST_HISTORY_SEAL_VERSION = 1
/** How a rust-test run ended, as the `end` entry of its history records it: the test exited by itself (with libtest's verdict), `codebook_stop`, Save or a window close stopped it, or the run itself failed (a debugger failure or the whole-run deadline). */
export const RUST_TEST_END_KINDS = ['exited', 'stopped', 'failed'] as const
/** The most characters of a verdict's reason sentence an `end` entry keeps. */
export const RUST_TEST_END_TEXT_LIMIT_CHARS = 1_024
/** The most characters of one tool version (`1.100.0`, `1.101.0-nightly`) a `target` entry keeps. */
export const RUST_TEST_TOOL_VERSION_LIMIT_CHARS = 64
/** The error codes of a rust-test run's own failure an `end` entry may name; any other code is left out, so no free text reaches the history. */
export const RUST_TEST_END_FAILURE_CODES = [
  'RUST_TEST_SOURCE_REFUSED',
  'RUST_TEST_BUILD_FAILED',
  'RUST_TEST_NOT_FOUND',
  'RUST_TEST_FAILED',
] as const
/** Every `details.reason` word the rust-test run modules throw, as the recovery texts of the four `RUST_TEST_*` codes list them; an `end` entry keeps a failure's reason only when it is one of these. */
export const RUST_TEST_FAILURE_REASONS = [
  'stop-file',
  'metadata-failed',
  'cargo-folder-invalid',
  'package-not-found',
  'outside-package',
  'target-not-found',
  'target-ambiguous',
  'harness-false',
  'manifest-unreadable',
  'binary-outside-target',
  'build-error',
  'required-features',
  'timeout',
  'cancelled',
  'artifact-missing',
  'artifact-ambiguous',
  'source-changed',
  'environment-capture-failed',
  'workspace-runner',
  'cleanup-unconfirmed',
  'launch-timeout',
  'launch-failed',
  'binary-changed',
  'breakpoint-unbound',
  'pause-failed',
  'run-timeout',
  'run-deadline',
  'debugger-exited',
  'developer-mode-disabled',
] as const
/** The profile of one run of a Bash script of the opened repository. */
export const BASH_SCRIPT_PROFILE = 'bash-script'
/** The largest script a bash-script run starts. It need not be cited, so a check script of some megabytes can run while the stop lies in a file it sources. */
export const BASH_SCRIPT_FILE_LIMIT_BYTES = 16 * 1024 * 1024
/** The debug type of a Bash run, whose debugger runs inside the extension host ({@link BashDebugServer}). */
export const BASH_DEBUG_TYPE = 'codebook-bash'
/** The debug session name of a bash-script run starts with this; the run's id follows. */
export const BASH_SCRIPT_SESSION_NAME_PREFIX = 'codebook bash '
/** The most bytes a paused shell's connection may leave unread; one report holds a command and up to 256 arguments. */
export const BASH_DEBUG_CONNECTION_LIMIT_BYTES = 8 * 1024 * 1024
/** The lowest limit of open files (`ulimit -n`) under which `codebook-debug.bash` can open its descriptors, 211 and 212. */
export const BASH_DEBUG_MIN_OPEN_FILES = 213
/** A function with a longer name is not looked for in a file; the shell cuts the list of names in parts of 2,000. */
export const BASH_FUNCTION_NAME_MAX_CHARS = 1_000
/** How long a connection to a debugger of Codebook's own (Bash, PHP) may take to name its run's secret. */
export const DEBUG_GREETING_TIMEOUT_MS = 5_000
/** How long a stop waits for a paused shell to answer what it was just asked; a shell that its traps let go on does so after this time. */
export const BASH_QUESTION_WAIT_MS = 500
/** How long after the learner or Codebook asked a debugged program to end it is killed; an `EXIT` trap of a script has that time. */
export const DEBUGGED_PROCESS_END_DEADLINE_MS = 5_000
/** How long after its first `SIGTERM` a web server gets a second one: a worker that its main process was just forking can have missed the first. */
export const DEBUGGED_SERVER_SECOND_TERM_MS = 250
/** How long Codebook waits after the program's end for output that a process it left behind still holds open. */
export const DEBUGGED_PROCESS_OUTPUT_DRAIN_MS = 1_000
/** How long what a debugged program left in its process group may take to end after `SIGTERM`, before `SIGKILL`. */
export const DEBUGGED_PROCESS_LEFTOVER_TERM_WAIT_MS = 2_000
/** How long Codebook waits after that `SIGKILL` until the group is gone; then the run says that something is still running. */
export const DEBUGGED_PROCESS_LEFTOVER_KILL_WAIT_MS = 1_000
/** The exit code of a Bash that could not reach the debugger, set by `codebook-debug.bash` before the script's first line. */
export const BASH_NO_CONTACT_EXIT_CODE = 97
/** A file shorter than this is never taken for a copy of a cited one. */
export const BASH_SOURCED_COPY_MIN_CHARS = 200
/** The longest value of a variable Codebook shows; of a longer one it says the length alone, since a part could hold half a secret. */
export const BASH_VALUE_MAX_CHARS = 4_096
/** How the text begins that stands for a longer value of Bash or PHP; a value of the program stands in quotes. {@link isReplayValueStandIn} knows it by this start. */
export const BASH_VALUE_NOT_SHOWN_START = '[not shown: '
/** The scope a paused Bash script has in every frame, with `$?` and what else the shell keeps; {@link BashStopValues} writes it, and {@link createVariableCheck} knows a Bash stop by it. */
export const BASH_SHELL_SCOPE_NAME = 'Shell'
/** The name of the row that says in the Variables view that some variables, elements or members are not listed; no variable of Bash has a space in its name, and no value of PHP the row's type `text`. */
export const BASH_NOT_LISTED_NAME = 'not listed'
/** How many variables of a paused script one scope lists; each is a question to the shell, and the view reads them all when it opens. */
export const BASH_LISTED_VARIABLES_LIMIT = 256
/** The longest version text of a Bash, and the longest first line of a script, a history keeps. */
export const BASH_VERSION_MAX_CHARS = 64
export const BASH_FIRST_LINE_MAX_CHARS = 256
/** The folder of bash-script histories beside `swift-tests.v1`, so older Codebooks never read it. */
export const BASH_SCRIPT_HISTORY_DIRECTORY = 'bash-scripts.v1'
/** The `formatVersion` of a bash-script history header; a header above it fails, so an older reader neither lists nor deletes it. */
export const BASH_SCRIPT_HISTORY_FORMAT_VERSION = 1
/** The `version` of a bash-script history's seal. */
export const BASH_SCRIPT_HISTORY_SEAL_VERSION = 1
/** How a run under a debugger of Codebook's own ended (bash-script, php-test), as the `end` entry of its history records it. */
export const DEBUGGED_RUN_END_KINDS = ['exited', 'stopped', 'failed'] as const
/** Who stopped such a run: the learner in the debugger's toolbar, or Codebook (the chat, the window's close, a limit). */
export const DEBUGGED_RUN_STOPPERS = ['learner', 'codebook'] as const
/** Why a line that ran was not shown as a stop: Codebook could not prove that the text it has for the line is what Bash ran ({@link describeBashStopDoubt}). */
export const BASH_STOP_DOUBTS = [
  'text-changed',
  'two-files',
  'which-file',
  'read-unseen',
  'other-command',
] as const
/** The error codes of a bash-script run's own failure an `end` entry may name; any other code is left out, so no free text reaches the history. */
export const BASH_SCRIPT_END_FAILURE_CODES = [
  'BASH_SCRIPT_SOURCE_REFUSED',
  'BASH_SCRIPT_NOT_CONFIRMED',
  'BASH_SCRIPT_FAILED',
] as const
/** Every `details.reason` word the bash-script run modules throw, as the recovery texts of the `BASH_SCRIPT_*` codes list them; an `end` entry keeps a failure's reason only when it is one of these. */
export const BASH_SCRIPT_FAILURE_REASONS = [
  'script-file',
  'interpreter',
  'debugger-conflict',
  'cwd-invalid',
  'args-preview-too-long',
  'stop-file',
  'stop-line',
  'declined',
  'debugger-not-reached',
  'launch-timeout',
  'launch-failed',
  'binary-changed',
  'cwd-changed',
  'breakpoint-unbound',
  'pause-failed',
  'run-timeout',
  'run-deadline',
  'debugger-exited',
  'cleanup-unconfirmed',
] as const
/** The most variables one recorded stop of a bash-script or php-test run holds, an array's elements counted. */
export const STOP_REPLAY_MAX_VARIABLES = 256
/** How many of the first elements of an array, and of the first members of a PHP object, such a stop records. */
export const STOP_REPLAY_MAX_ELEMENTS = 16
/** The most characters all values of one recorded stop may have together, so eight stops fit the journal beside a large script. */
export const STOP_REPLAY_MAX_VALUE_CHARS = 131_072
/** What a variable of such a stop reads when its value found no room within {@link STOP_REPLAY_MAX_VALUE_CHARS}. */
export const STOP_REPLAY_VALUES_TOO_LONG =
  '[not recorded: the values of this stop are too long together]'
/** The profile of a run of one PHP test of the opened repository. */
export const PHP_TEST_PROFILE = 'php-test'
/** What a php-test declaration can start a test with: the project's PHPUnit, or its Pest, which also runs the project's PHPUnit classes. */
export const PHP_TEST_ADAPTERS = ['phpunit', 'pest'] as const
/** The oldest Pest from 2 on that a run starts: the first that names a running test as every later one does. With an older one Codebook would not know the chosen test again, and no stop would pause. The releases of Pest 1 share another rule, which Codebook knows too. */
export const PEST_MINIMUM_VERSION = '2.2.1'
/** The first PHP that reports the way Pest 1 declares its optional arguments as deprecated. */
export const PHP_TOO_NEW_FOR_PEST_ONE = '8.4'
/** How the method begins that Pest makes for a test written with `it()` or `test()`. */
export const PEST_METHOD_PREFIX = '__pest_evaluable_'
/** The debug type of a PHP run, whose debugger runs inside the extension host and speaks DBGp to Xdebug. */
export const PHP_DEBUG_TYPE = 'codebook-php'
/** The debug session name of a php-test run starts with this; the run's id follows. */
export const PHP_TEST_SESSION_NAME_PREFIX = 'codebook php test '
/** The oldest PHP a php-test run starts: the oldest one PHPUnit 10 runs on, and the first with enums, which the reader of values names. */
export const PHP_MINIMUM_VERSION = '8.1'
/** The oldest Xdebug a run uses: 3 is the first with `xdebug.mode` and `xdebug.start_with_request`. */
export const XDEBUG_MINIMUM_VERSION = '3.0'
/** Where a learner reads how to install Xdebug; Codebook installs nothing. */
export const XDEBUG_INSTALL_PAGE = 'https://xdebug.org/docs/install'
/** The longest `testName` a php-test declaration takes. It keeps a declaration, the editor's question and a replay's row readable; a longer name is refused with this number. A test of Pest is named by a sentence, behind those of the blocks around it, so there is room for several. */
export const PHP_TEST_NAME_LIMIT_CHARS = 1_000
/** How long the started PHP may take until Xdebug connects; it took 15 to 187 ms when measured. */
export const PHP_CONTACT_TIMEOUT_MS = 10_000
/** How long one PHP process may take that only answers a question before the learner is asked: its version, what a test file declares, which lines hold code. */
export const PHP_CHECK_TIMEOUT_MS = 10_000
/** The most bytes one such process may answer: the names of every method of a very long test file, or a whole PHPUnit configuration. */
export const PHP_CHECK_MAX_ANSWER_BYTES = 8 * 1024 * 1024
/** The memory one such process may use, whatever the learner's settings allow: the tokens of a test file of 500 KB take more than PHP's usual 128 MB. */
export const PHP_CHECK_MEMORY_LIMIT = '1G'
/** The folder of Laravel Herd that holds an Xdebug for each PHP version it ships. */
export const HERD_XDEBUG_FOLDER =
  '/Applications/Herd.app/Contents/Resources/xdebug'
/** The oldest major version of Xdebug that Codebook's debugger speaks to. */
export const XDEBUG_MINIMUM_MAJOR = 3
/** Where `artisan config:cache` keeps every setting of a Laravel application with its value, relative to the application's folder; while it is there no `.env` file is read. */
export const LARAVEL_CACHED_CONFIG = 'bootstrap/cache/config.php'
/** The same file of an application with a folder `.laravel`, which Laravel then takes in place of `bootstrap`. */
export const LARAVEL_HIDDEN_CACHED_CONFIG = '.laravel/cache/config.php'
/** The setting by which a Laravel project moves {@link LARAVEL_CACHED_CONFIG}: a path from the root of the file system, or one below the application's folder. */
export const LARAVEL_CACHED_CONFIG_SETTING = 'APP_CONFIG_CACHE'
/** The PHPUnit configurations a folder can have, each read for what it sets. */
export const PHPUNIT_CONFIGURATION_FILES = [
  'phpunit.xml',
  'phpunit.dist.xml',
  'phpunit.xml.dist',
] as const
/** The most command lines that the scripts of one `composer.json` or `package.json` may come to, each counted in every place where another script calls it. It protects the editor: scripts that each call the next one twice double at every step, and about thirty of them fill its memory until it ends. A start beyond it is refused with this number, and `codebook_status` says that its lists are not complete. Hundreds of scripts that share others stay far below it, and this many are read in less than a second. */
export const SCRIPT_COMMAND_LINES_LIMIT = 100_000
/** The largest PHPUnit configuration a run reads. */
export const PHPUNIT_CONFIGURATION_LIMIT_BYTES = 1_048_576
/** The shortest value of a project's settings that a run hides; a shorter one would blank ordinary words everywhere. */
export const PHP_MASKED_VALUE_MIN_CHARS = 8
/** The shortest value of a cookie that a page's run hides in what PHP shows: the cookies of a session are long, and a short one (`theme=dark`) is an ordinary word. */
export const PHP_MASKED_COOKIE_MIN_CHARS = 16
/** The longest text of a request that is hidden by its value when its name calls it a secret; a longer one stays readable where the program gives it another name. */
export const PHP_REQUEST_SECRET_LIMIT_BYTES = 16_384
/** The largest body in which a page's run looks for such texts itself, and how much text of one request it takes in at most. */
export const PHP_REQUEST_BODY_LIMIT_BYTES = 1_048_576
/** How PHP's own web server names itself in `PHP_SAPI`. */
export const PHP_WEB_SERVER_SAPI = 'cli-server'
/** How many escapes inside each other are read back in a text of a PHP program: JSON in JSON in JSON writes a quote behind seven backslashes, and once more in JSON behind fifteen. */
export const PHP_ESCAPE_LAYERS_MAX = 16
/** The longest value that can only be a choice among known words, such as a driver's name. */
export const PHP_CHOICE_VALUE_MAX_CHARS = 32
/** How long the test of a killed editor has after `SIGTERM` before `SIGKILL`, when the next run ends it. */
export const PHP_LEFT_RUN_TERM_WAIT_MS = 5_000
/** How old a run's folder is that never said whose it is, before the next run takes it away: a run writes that first, within milliseconds. */
export const PHP_LEFT_FOLDER_MIN_AGE_MS = 60_000
/** How long the port of a killed editor's web server may take to accept a connection before that server counts as gone. */
export const PHP_LEFT_SERVER_ANSWER_MS = 1_000
/** The largest file by which a run says which processes are its own. */
export const PHP_RUN_OWNER_LIMIT_BYTES = 4_096
/** How many methods, or tests of Pest, a refusal names. */
export const PHP_REFUSAL_LISTED_NAMES = 20
/** How long Xdebug waits for Codebook's port to answer; its own default of 200 ms is short for a busy machine. */
export const XDEBUG_CONNECT_TIMEOUT_MS = 2_000
/** How many of PHP's first lines a run that Xdebug never reached quotes, and how long they may be together. */
export const PHP_FIRST_LINES = 5
export const PHP_FIRST_LINES_MAX_CHARS = 2_000
/** How long a process may live on after its connection closed without a word; a longer life means that the debugger lost it. */
export const PHP_CONNECTION_LOSS_GRACE_MS = 1_000
/** The name of a run's private folder in the system's temporary folder (PHP's settings for the run, PHPUnit's cache) starts with this; the extension host's process id and a random part follow, so a later run can take away what a killed editor left. */
export const PHP_RUN_FOLDER_PREFIX = 'codebook-php-'
/** The whole name of such a folder: the prefix, the editor's process id, and the six characters that the system adds. */
export const PHP_RUN_FOLDER_NAME = /^codebook-php-\d+-[\da-zA-Z]{6}$/
/** The largest DBGp message Codebook reads; the reader's answers stay far below it. */
export const DBGP_MESSAGE_LIMIT_BYTES = 16 * 1024 * 1024
/** The variables PHP itself keeps for every program: requests, cookies, sessions, the environment. They are full of secrets, so no list shows them and no declared path begins with one. */
export const PHP_SUPERGLOBALS = [
  'GLOBALS',
  '_SERVER',
  '_GET',
  '_POST',
  '_FILES',
  '_COOKIE',
  '_SESSION',
  '_REQUEST',
  '_ENV',
] as const
/** The classes of Laravel whose objects hold nothing but secrets, under names that do not say so: `key` is the application's key as bytes, `id` is what the session's cookie stands for. No member of such an object is shown, nor of one of a class that descends from it (`EncryptedStore`). */
export const PHP_SECRET_HOLDER_CLASSES = [
  'Illuminate\\Encryption\\Encrypter',
  'Illuminate\\Session\\Store',
] as const
/** The functions of PHP that the reader of values calls. PHP lets a program replace one that `disable_functions` turns off, and the reader would then run code of the program, so a PHP that turns one off is refused before a run. */
export const PHP_READER_FUNCTIONS = [
  'array_diff_key',
  'array_flip',
  'array_key_exists',
  'base64_decode',
  'base64_encode',
  'class_exists',
  'count',
  'debug_backtrace',
  'gc_disable',
  'gc_enable',
  'gc_enabled',
  'get_debug_type',
  'get_defined_vars',
  'get_mangled_object_vars',
  'ini_get',
  'ini_set',
  'is_array',
  'is_bool',
  'is_float',
  'is_int',
  'is_object',
  'is_string',
  'json_decode',
  'json_encode',
  'memory_get_usage',
  'method_exists',
  'restore_error_handler',
  'set_error_handler',
  'str_ends_with',
  'strcspn',
  'strlen',
  'substr',
  'var_export',
] as const
/**
 * Where an object of Laravel keeps what its `__get` answers from, in the order it looks: the columns and the loaded relations of an Eloquent model, the form and the query of a request.
 * A declared path such as `$order->id` names no property of the model, and what stands here can be read without running the program's code.
 */
export const PHP_KEPT_BEHIND_GET = [
  ['->attributes'],
  ['->relations'],
  ['->request', '->parameters'],
  ['->query', '->parameters'],
] as const
/** How far above and below a stop Codebook asks PHP which lines hold code, so a refusal can name the nearest ones. */
export const PHP_LINE_WINDOW = 10
/** The most elements or properties one opened value lists; the next ones are asked for from there. */
export const PHP_READ_PAGE_MEMBERS = 100
/** The most values one answer of the reader holds, whatever their depth. */
export const PHP_READ_MAX_VALUES = 2_000
/** The longest PHP text the reader sends; of a longer one only its size leaves the program, so no part of a secret can. The bound of {@link BASH_VALUE_MAX_CHARS}. */
export const PHP_READ_TEXT_LIMIT_BYTES = 4_096
/** What a program has to have free below its `memory_limit` before a look. PHP takes about 340 KB to read the reader, which happens under the program's own limit, and a program that runs into it is over. */
export const PHP_READER_FREE_BYTES = 1_048_576
/** The block of memory PHP takes from the system at once. */
export const PHP_MEMORY_BLOCK_BYTES = 2_097_152
/** What stands for a property of PHP that only a hook computes; reading it would run code of the program. */
export const PHP_HOOK_NOT_RUN = '[computed by a property hook, not run]'
/** What stands for a property that a class of PHP's own computes when it is read, such as `length` of a DOM list. */
export const PHP_COMPUTED_NOT_READ = '[computed by PHP itself, not read]'
/** The most bytes one answer of the reader holds, so a list of long texts stays far below {@link DBGP_MESSAGE_LIMIT_BYTES}. */
export const PHP_READ_MAX_BYTES = 1_048_576
/** The longest name of a variable, a property or an array key the reader sends; of a longer key only its size leaves the program. */
export const PHP_READ_NAME_LIMIT_BYTES = 1_000
/** The longest name of a class a history keeps. */
export const PHP_NAME_MAX_CHARS = 1_000
/** The longest name of a data set a pause or a replay shows. */
export const PHP_DATA_SET_MAX_CHARS = 200
/** How deep a recorded stop keeps the values of the paused function: a local, its members, and theirs. */
export const PHP_REPLAY_MAX_DEPTH = 3
/** How many frames from the top a recorded stop keeps; below them it keeps only the project's own ones, up to {@link REPLAY_DEBUG_MAX_FRAMES} in all. */
export const PHP_REPLAY_TOP_FRAMES = 16
/** The folder of php-test histories beside `bash-scripts.v1`, so older Codebooks never read it. */
export const PHP_TEST_HISTORY_DIRECTORY = 'php-tests.v1'
/** The `formatVersion` of a php-test history header whose test PHPUnit ran: every version that knows the profile reads it. */
export const PHP_TEST_HISTORY_FORMAT_VERSION = 1
/** The `formatVersion` of a php-test history header whose test Pest ran; an older version says that a newer Codebook recorded it, and neither lists nor deletes it. */
export const PHP_TEST_HISTORY_PEST_FORMAT_VERSION = 2
/** The `version` of a php-test history's seal. */
export const PHP_TEST_HISTORY_SEAL_VERSION = 1
/** The longest version of PHP, Xdebug, PHPUnit or Pest a history keeps. */
export const PHP_VERSION_MAX_CHARS = 64
/** How the project starts PHPUnit: its program or phar, Symfony's `simple-phpunit`, which adds arguments of its own, or `pest`, which runs on PHPUnit. */
export const PHPUNIT_RUNNERS = ['phpunit', 'simple-phpunit', 'pest'] as const
/** The error codes of a php-test run's own failure an `end` entry may name; any other code is left out, so no free text reaches the history. */
export const PHP_TEST_END_FAILURE_CODES = [
  'PHP_TEST_SOURCE_REFUSED',
  'PHP_TEST_NOT_CONFIRMED',
  'PHP_TEST_FAILED',
] as const
/** Every `details.reason` word the php-test run modules throw, as the recovery texts of the `PHP_TEST_*` codes list them; an `end` entry keeps a failure's reason only when it is one of these. */
export const PHP_TEST_FAILURE_REASONS = [
  'cwd-invalid',
  'dependencies-missing',
  'phpunit-missing',
  'phpunit-unknown',
  'settings-unreadable',
  'config-cached',
  'pest',
  'test-file',
  'test-class',
  'test-name',
  'syntax-error',
  'stop-file',
  'stop-line',
  'declined',
  'debugger-not-reached',
  'connection-lost',
  'launch-timeout',
  'launch-failed',
  'binary-changed',
  'cwd-changed',
  'breakpoint-unbound',
  'pause-failed',
  'run-timeout',
  'run-deadline',
  'debugger-exited',
  'cleanup-unconfirmed',
] as const
/**
 * The `repository-browser` adapter of a page that a Laravel application serves: its modules come from Vite, its requests go to PHP.
 *
 * It stands beside {@link OPERATIONS_REPOSITORY_BROWSER_ADAPTERS} and not in it: its configuration has a shape of its own ({@link laravelRepositoryConfigSchema}), which a start checks and `codebook://help/laravel-dev` publishes, and the profile lists both ({@link CONFIGURED_PROFILE}).
 */
export const LARAVEL_ADAPTER = 'laravel-dev'
/** The development servers a saved session can start; react-scripts is not among them in this version, so setup never offers or starts it, and its runs have a new profile each. */
export const SAVED_SESSION_ADAPTER_NAMES = [
  'next-dev-webpack',
  'vite-dev',
  LARAVEL_ADAPTER,
] as const
/** The MCP API that first accepts a `laravel-dev` configuration. */
export const LARAVEL_API = '1.75'
/** The format of every study saved from a `laravel-dev` configuration ({@link declaresLaravelPage}), whatever else it declares (a press, a text typed key by key, `devServer`): an older Codebook refuses the adapter, and one rule needs no combination of formats. It follows the format 8 rules and keeps every field that formats 26 to 32 keep, plus the source of a pause in PHP. The suffix `.study.v33.json` makes an older Codebook list such a study as saved by a newer one and keep it. */
export const LARAVEL_STUDY_VERSION = 33
/** How long the application may take from the start of PHP until its entry page answered. */
export const LARAVEL_READY_TIMEOUT_MS = 60_000
/** The file by which Laravel finds the Vite dev server, below the application's folder; laravel-vite-plugin writes its address there while it listens. */
export const LARAVEL_HOT_FILE = 'public/hot'
/** The largest such file that is read: it holds one address. */
export const LARAVEL_HOT_FILE_LIMIT_BYTES = 4_096
/** The package whose plugin joins a Laravel project to Vite. */
export const LARAVEL_VITE_PLUGIN_PACKAGE = 'laravel-vite-plugin'
/** Where laravel-vite-plugin 3.2 writes the project's fonts while Vite listens, beside {@link LARAVEL_HOT_FILE}; it deletes the file at the end, whoever wrote it. */
export const LARAVEL_FONTS_FILE = 'public/fonts-manifest.dev.json'
/** The largest such file that is kept for a dev server of the learner: it holds the styles of each font with its addresses. */
export const LARAVEL_FONTS_FILE_LIMIT_BYTES = 8_388_608
/** The npm package by which an application takes its scripts from Laravel Mix, webpack's wrapper for Laravel before Vite; it reads {@link LARAVEL_HOT_FILE} too. */
export const LARAVEL_MIX_PACKAGE = 'laravel-mix'
/** How many PHP files of an application are looked through for a use of Vite before it counts as using it: `codebook_status` waits for the answer. */
export const LARAVEL_SEARCH_FILE_LIMIT = 10_000
/** How many files and folders of any kind that search looks at before the application counts as using Vite: folders of pictures or data can hold any number, and a look at this many takes about a quarter of a second. */
export const LARAVEL_SEARCH_ENTRY_LIMIT = 100_000
/** How many entries of a folder the system is asked for at once. */
export const DIRECTORY_READ_BUFFER_ENTRIES = 1_024
/** A longer PHP file is no page or class somebody wrote; it counts as one that may use Vite. */
export const LARAVEL_SEARCH_FILE_LIMIT_BYTES = 1_048_576
/** The longest manifest of a build that is read; one of 20,000 files takes about 4 MB. */
export const LARAVEL_BUILD_MANIFEST_LIMIT_BYTES = 8_388_608
/** How long the address in {@link LARAVEL_HOT_FILE} may take to accept a connection before its server counts as gone. */
export const LARAVEL_HOT_FILE_ANSWER_MS = 1_000
/** What laravel-vite-plugin gives Vite as `server.origin` until it knows the address, in its present form and in that of its releases before 1.0. */
export const LARAVEL_VITE_PLACEHOLDER_ORIGINS: readonly string[] = [
  'http://__laravel_vite_placeholder__.test',
  '__laravel_vite_placeholder__',
]
/** How many requests PHP's web server answers at the same time: while one stands at a stop, the page's others go on. */
export const LARAVEL_SERVER_WORKERS = 4
/** What a run's server adds to PHP's settings: with OPcache on, a file that is loaded for the first time while others come out of the cache gets its breakpoints on wrong lines. */
export const LARAVEL_SERVER_SETTINGS: readonly string[] = ['opcache.enable=0']
/** How many of the last lines of PHP's output a message quotes, and how many characters of them. */
export const LARAVEL_OUTPUT_TAIL_LINES = 20
export const LARAVEL_OUTPUT_TAIL_MAX_CHARS = 4_000
/** The longest line of PHP's output that is kept; a longer one reads as a sentence that says so. */
export const LARAVEL_OUTPUT_LINE_MAX_CHARS = 65_536
/** The longest answer to the second question about a page that failed, which Laravel gives as JSON, and how much of an exception's message is told. */
export const LARAVEL_ERROR_ANSWER_LIMIT_BYTES = 1_048_576
export const LARAVEL_ERROR_MESSAGE_MAX_CHARS = 500
/** How often the start of PHP's web server looks whether it accepts. */
export const LARAVEL_START_POLL_MS = 25
/** The name of the debug session of a page's PHP starts with this, the run's short id follows; it is none of the names by which a page's run finds its JavaScript sessions. */
export const LARAVEL_SESSION_NAME_PREFIX = 'codebook laravel '
/** Every `details.reason` of `LARAVEL_REFUSED`; nothing of the project was run. */
export const LARAVEL_REFUSAL_REASONS = [
  'not-laravel',
  'dependencies-missing',
  'web-root',
  'env-missing',
  'settings-unreadable',
  'config-cached',
  'vite-missing',
  'assets-missing',
  'dev-server-running',
  'hot-file-left',
  'stop-file',
  'stop-line',
  'syntax-error',
] as const
/** Every `details.reason` a page's run gives `LARAVEL_SERVER_FAILED`; the debugger's own reasons ({@link PHP_TEST_FAILURE_REASONS}) can stand there too. */
export const LARAVEL_SERVER_FAILURE_REASONS = [
  'hot-file',
  'dev-server-running',
  'server-not-started',
  'debugger-not-reached',
  'entry-error',
  'entry-not-found',
  'not-answered',
  'server-exited',
  'connection-lost',
  'script-changed',
] as const
/** Every `details.reason` a `LARAVEL_SERVER_FAILED` can carry: those of a page's run, and those of PHP's debugger when it can no longer follow PHP. */
export const EVERY_LARAVEL_SERVER_FAILURE_REASON = [
  ...LARAVEL_SERVER_FAILURE_REASONS,
  ...PHP_TEST_FAILURE_REASONS,
] as const
/** The profile of a run of one Swift test of the opened repository: a test of a package, or of a program the project's own command builds with bare `swiftc`. */
export const SWIFT_TEST_PROFILE = 'swift-test'
/** The `codebook-lldb` session name of a swift-test run starts with this; the run's id follows. */
export const SWIFT_TEST_LLDB_SESSION_NAME_PREFIX = 'codebook swift test '
/** The longest `testName` a swift-test declaration takes. */
export const SWIFT_TEST_NAME_LIMIT_CHARS = 240
/** The longest name of a package's test. It is shown whole in the learner's confirmation and in Saved studies, and a longer one is refused with the declaration. The names of the module, the nested suites and the parameters add up, so it is far above any name a person writes. */
export const SWIFT_PACKAGE_TEST_NAME_LIMIT_CHARS = 1_024
/** How long `swift build --build-tests` may take in all. It ends a build nobody waits for any more; the learner reads how far it had come, and what was compiled is kept for the next run. A first build compiles every dependency of the package, which takes minutes on a small machine. */
export const SWIFT_PACKAGE_BUILD_TIMEOUT_MS = 1_200_000
/** How long that build may write nothing. It ends a build that hangs, or waits for another one that holds the package's build folder, long before {@link SWIFT_PACKAGE_BUILD_TIMEOUT_MS}; the message says that nothing was written. SwiftPM writes a line for each step, so this is longer than one long step. */
export const SWIFT_PACKAGE_BUILD_SILENCE_TIMEOUT_MS = 300_000
/** How long one short question to SwiftPM may take after the build (`--show-bin-path`, `swift test list`, `dump-package`). It ends a call that hangs; the run fails and names the call. SwiftPM reads the manifest again and loads each test bundle once, which takes seconds. */
export const SWIFT_PACKAGE_QUERY_TIMEOUT_MS = 120_000
/** How many lines above `testLine` the declared `testName` may stand: the call that names a test and opens its body can span several lines. */
export const SWIFT_TEST_NAME_SEARCH_LINES = 40
/** How long the compile of Codebook's command recorder (one small C file) may take. */
export const SWIFT_RECORDER_COMPILE_TIMEOUT_MS = 30_000
/** How long the project's command may take from its start until it starts the program it built; it compiles nothing meanwhile, so this is the command's own work. */
export const SWIFT_COMMAND_RECORD_TIMEOUT_MS = 30_000
/** How often Codebook looks whether the recorder wrote a record. */
export const SWIFT_COMMAND_RECORD_POLL_MS = 20
/** How long a recorder waits for Codebook before it ends by itself, so none outlives an editor that went away; longer than {@link SWIFT_COMMAND_RECORD_TIMEOUT_MS}. */
export const SWIFT_RECORDER_HOLD_SECONDS = 60
/** The most bytes of the recorder's file Codebook reads: a few records of one environment and one argument list each. */
export const SWIFT_COMMAND_RECORD_MAX_BYTES = 8 * 1024 * 1024
/** The most bytes of one line, and of the whole standard output, a recorded command or a `swiftc` call may write. */
export const SWIFT_COMMAND_MAX_LINE_BYTES = 1024 * 1024
export const SWIFT_COMMAND_MAX_STDOUT_BYTES = 16 * 1024 * 1024
/** How long the one `swiftc` build of a swift-test run may take. */
export const SWIFT_TEST_BUILD_TIMEOUT_MS = 300_000
/** How many error lines of `swiftc` a `SWIFT_TEST_BUILD_FAILED` message quotes. */
export const SWIFT_TEST_BUILD_FAILURE_LINES = 6
/** The first number of the requests {@link LldbTestScope} sends `lldb-dap` itself; the editor numbers its own from 1. */
export const LLDB_TEST_SCOPE_FIRST_REQUEST_SEQ = 1_000_000_000
/** How many frames of a stack are searched for the test's body: more than any stack that is no endless recursion. */
export const LLDB_TEST_SCOPE_STACK_LEVELS = 1_024
/** How many threads are searched for the test's body when the paused one does not hold it. */
export const LLDB_TEST_SCOPE_MAX_THREADS = 64
/** How many hits on threads without the test's body are looked at before the declared stops are taken back: each one pauses the program for a moment, and work spread over threads can reach a line thousands of times. */
export const LLDB_TEST_SCOPE_MAX_UNATTRIBUTED_HITS = 100
/** How far the scan of a Swift source looks for a function's name after `func`. */
export const SWIFT_FUNCTION_NAME_GAP_CHARS = 200
/** How far it looks for the quotes after the number signs of a raw string. */
export const SWIFT_STRING_OPENING_CHARS = 64
/** The longest regular expression literal it reads. */
export const SWIFT_REGEX_LITERAL_CHARS = 2_000
/** How much of the text before a `/` it reads to tell a regular expression from a division. */
export const SWIFT_REGEX_CONTEXT_CHARS = 40
/** How many of a collection's first elements a swift-test replay records. */
export const SWIFT_REPLAY_MAX_ELEMENTS = 16
/** The longest collection of texts a swift-test replay reads whole, to see whether an element behind the cut names one before it a secret; LLDB took under 2 ms for an element when measured, and a longer one is not recorded. */
export const SWIFT_REPLAY_MAX_JUDGED_ELEMENTS = 256
/** How many levels below a local a swift-test replay opens: a struct's fields, their fields, and once more for the entries of a dictionary. */
export const SWIFT_REPLAY_CHILD_LEVELS = 3
/** The most reads one stop asks for its replay, and how long they may take in all; each took 3 to 20 ms when measured. */
export const SWIFT_REPLAY_MAX_READS = 64
export const SWIFT_REPLAY_READS_BUDGET_MS = 1_000
/** The most bytes of a test program's output Codebook reads for the lines that name the test. */
export const SWIFT_TEST_RESULT_OUTPUT_MAX_BYTES = 4 * 1024 * 1024
/** The most output lines naming the test a result quotes, and the most characters of one. */
export const SWIFT_TEST_RESULT_LINES = 8
export const SWIFT_TEST_RESULT_LINE_CHARS = 1_024
/** The folder of swift-test histories beside `rust-bins.v1`, so older Codebooks never read it. */
export const SWIFT_TEST_HISTORY_DIRECTORY = 'swift-tests.v1'
/** The `formatVersion` of a swift-test history header for a test that the project's command builds: every version that knows the profile reads it. */
export const SWIFT_TEST_HISTORY_FORMAT_VERSION = 1
/** The `formatVersion` of a swift-test history header for a package's test, which names no command, test file or line; older versions neither list nor delete such a history. */
export const SWIFT_TEST_HISTORY_PACKAGE_FORMAT_VERSION = 2
/** The `version` of a swift-test history's seal. */
export const SWIFT_TEST_HISTORY_SEAL_VERSION = 1
/** How a swift-test run ended, as the `end` entry of its history records it. */
export const SWIFT_TEST_END_KINDS = ['exited', 'stopped', 'failed'] as const
/** The error codes of a swift-test run's own failure an `end` entry may name; any other code is left out, so no free text reaches the history. */
export const SWIFT_TEST_END_FAILURE_CODES = [
  'SWIFT_TEST_SOURCE_REFUSED',
  'SWIFT_TEST_NOT_CONFIRMED',
  'SWIFT_TEST_BUILD_FAILED',
  'SWIFT_TEST_FAILED',
] as const
/** Every `details.reason` word the swift-test run modules throw, as the recovery texts of the `SWIFT_TEST_*` codes list them; an `end` entry keeps a failure's reason only when it is one of these. */
export const SWIFT_TEST_FAILURE_REASONS = [
  'package-root',
  'command-file',
  'test-file',
  'test-name',
  'stop-file',
  'declined',
  'recorder-failed',
  'swiftc-not-called',
  'unsupported-tool',
  'several-compiles',
  'unsupported-argument',
  'optimized',
  'input-outside-repository',
  'source-not-compiled',
  'output-in-repository',
  'output-exists',
  'output-folder',
  'program-not-started',
  'build-error',
  'xcode-needed',
  'platform-unsupported',
  'test-not-found',
  'bundle-missing',
  'debug-info-missing',
  'source-changed',
  'timeout',
  'cancelled',
  'cleanup-unconfirmed',
  'launch-timeout',
  'launch-failed',
  'binary-changed',
  'breakpoint-unbound',
  'pause-failed',
  'run-timeout',
  'run-deadline',
  'debugger-exited',
  'developer-mode-disabled',
] as const
/** The most stack frames a rust-test stop's replay snapshot keeps, the levels the attribution's one `stackTrace` asks for while a history records the run; a starting value the native check sets. */
export const RUST_REPLAY_DEBUG_MAX_FRAMES = 16
/** The most locals of the stopped frame a rust-test replay snapshot lists; a Locals scope with more reads as not listed, never cut in the middle. A starting value the native check sets. */
export const RUST_REPLAY_DEBUG_MAX_VARIABLES = 256
/** The folder of rust-bin histories beside `rust-tests.v1`, so older Codebooks never read it. */
export const RUST_BIN_HISTORY_DIRECTORY = 'rust-bins.v1'
/** The `version` of a rust-bin history's seal. */
export const RUST_BIN_HISTORY_SEAL_VERSION = 1
/** How a rust-bin run ended, as the `end` entry of its history records it: the binary exited by itself (with exit code), `codebook_stop`/Save/window close stopped it, or the run failed. */
export const RUST_BIN_END_KINDS = ['exited', 'stopped', 'failed'] as const
/** The error codes of a rust-bin run's own failure an `end` entry may name; any other code is left out, so no free text reaches the history. */
export const RUST_BIN_END_FAILURE_CODES = [
  'RUST_BIN_SOURCE_REFUSED',
  'RUST_BIN_NOT_CONFIRMED',
  'RUST_BIN_BUILD_FAILED',
  'RUST_BIN_FAILED',
] as const
/** Every `details.reason` word the rust-bin run modules throw; an `end` entry keeps a failure's reason only when it is one of these. */
export const RUST_BIN_FAILURE_REASONS = [
  'cwd-invalid',
  'stop-file',
  'metadata-failed',
  'package-not-found',
  'bin-not-found',
  'bin-ambiguous',
  'cargo-folder-invalid',
  'outside-package',
  'cross-target',
  'cargo-config-unreadable',
  'args-preview-too-long',
  'binary-outside-target',
  'build-error',
  'required-features',
  'timeout',
  'cancelled',
  'artifact-missing',
  'artifact-ambiguous',
  'source-changed',
  'environment-capture-failed',
  'workspace-runner',
  'cleanup-unconfirmed',
  'launch-timeout',
  'launch-failed',
  'binary-changed',
  'cwd-changed',
  'cargo-folder-changed',
  'breakpoint-unbound',
  'pause-failed',
  'run-timeout',
  'run-deadline',
  'debugger-exited',
  'developer-mode-disabled',
] as const

/** The folder of node-script histories beside `node-servers.v1`, so older Codebooks never read it. */
export const NODE_SCRIPT_HISTORY_DIRECTORY = 'node-scripts.v1'
/** The `formatVersion` of a node-script history header for a run without `library`: older versions read it. */
export const NODE_SCRIPT_HISTORY_FORMAT_VERSION = 1
/** The `formatVersion` of a node-script history header for a run with `library`: it adds the declared `library` identity and allows the `library.prepared` and `library.observed` events. Older versions neither list nor delete such a history. */
export const NODE_SCRIPT_HISTORY_LIBRARY_FORMAT_VERSION = 2
/** The `formatVersion` of a node-script history header for a `loader: "bun"` run (optionally with `argCount`, never `library`): older versions neither list nor delete such a history. */
export const NODE_SCRIPT_HISTORY_BUN_FORMAT_VERSION = 4
/** The `formatVersion` of a node-script history header that declares `nodeOptions` (API 1.63; optionally with `argCount`, never `library` or `loader: "bun"`): older versions neither list nor delete such a history. */
export const NODE_SCRIPT_HISTORY_NODE_OPTIONS_FORMAT_VERSION = 5
/** The `version` of a node-script history's seal, separate from the header format so a header change never rejects existing seals. */
export const NODE_SCRIPT_HISTORY_SEAL_VERSION = 1
/** The package managers a `library.prepared` entry names: the ones the library route supports. */
export const NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS = [
  'pnpm',
  'npm',
  'yarn',
  'bun',
] as const
/** One of {@link NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS}. */
export type LibraryPackageManagerName =
  (typeof NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS)[number]
/** How far a `library.observed` entry can be trusted: `complete` (the observation file ended with its closing line), `incomplete` (it did not) or `unreadable` (it could not be read). Only `complete` may support a negative. */
export const NODE_SCRIPT_LIBRARY_OBSERVATIONS = [
  'complete',
  'incomplete',
  'unreadable',
] as const
/** The most characters of the other copy's path a `library.observed` event keeps. */
export const NODE_SCRIPT_LIBRARY_PATH_LIMIT_CHARS = 2_048
/** The most characters of a library's package name a `library.prepared` event keeps (the npm name limit). */
export const NODE_SCRIPT_LIBRARY_PACKAGE_LIMIT_CHARS = 214
/** The most package names the Example's declared relation to the library lists in `reachedThrough` (API 1.35, D14); a larger number is stated by `reachedThroughCount` only. */
export const LIBRARY_REACHED_THROUGH_LIMIT_PACKAGES = 16
/** The most characters of a library version (built or installed) a `library.prepared` event keeps. */
export const NODE_SCRIPT_LIBRARY_VERSION_LIMIT_CHARS = 256
/** The most characters of a library's repository revision a `library.prepared` event keeps. */
export const NODE_SCRIPT_LIBRARY_REVISION_LIMIT_CHARS = 1_024
/** How a script run ended, as the `end` entry of its history records it: it exited by itself, a signal Codebook did not send ended it, `codebook_stop` ended it, or a limit Codebook enforced did. */
export const NODE_SCRIPT_END_KINDS = [
  'exited',
  'signal',
  'stopped',
  'limit',
] as const
/** The limit that ended a script run whose end kind is `limit`. */
export const NODE_SCRIPT_END_LIMITS = [
  'running-time',
  'run-deadline',
  'pause-hold',
  'exit-deadline',
] as const
/** How a script's entry is loaded, as the configuration's `loader` and the history header name it. */
export const NODE_SCRIPT_LOADERS = ['tsx', 'node'] as const
/** The most characters of the reason a script's exit code could not be read. */
export const NODE_SCRIPT_EXIT_UNKNOWN_LIMIT_CHARS = 256
/** The most direct dependencies of an Example that the installed-copy disclosure reads; the rest are not scanned, so a manifest that lists thousands cannot hold the run before it starts. */
export const NODE_SCRIPT_PACKAGE_COPY_SCAN_LIMIT_COUNT = 500
/** The one action a node-server run offers: send its declared request. */
export const NODE_SERVER_ACTION = 'http-request'
/** The prefix of the debug session name of a node-server run (`codebook node server <runId>`): the run recognizes only sessions whose root carries its own name. */
export const NODE_SERVER_SESSION_NAME_PREFIX = 'codebook node server '
/** How long a started server has, in running time, to accept connections on its declared port; time it spends held by a learner's pause does not count. */
export const NODE_SERVER_READY_TIMEOUT_MS = 30_000
/** How long the declared request may wait for its answer, in running time; time the server spends paused does not count. */
export const NODE_SERVER_REQUEST_TIMEOUT_MS = 30_000
/** The wall-time backstop of the declared request: it ends as timed out after this long whatever the pauses were. */
export const NODE_SERVER_REQUEST_WALL_LIMIT_MS = 900_000
/** The one monotonic deadline of a node-server stop, from its admission: debugger release, group exit, listener checks and output settling share it. */
export const NODE_SERVER_STOP_DEADLINE_MS = 10_000
/** How long an owned API server's exit fact waits, after the leader's exit event, for its output pipes to close so the last output is in the fact's tail; a descendant that holds the pipes open cannot delay the fact past it. */
export const OWNED_API_SERVER_OUTPUT_SETTLE_MS = 500
/** How long the run's failure arbiter waits for the end of a server (the application's own, or its API) after it lost the server's session, inspector channel or transport, before it reports the loss as it saw it: a correlated loss (the server ended and took its connections with it) resolves to the end, not to the transport error that arrived first. */
export const OWNED_SERVER_LOSS_ARBITER_MS = 2_000
/** How long the words about an ended server of the application wait for the last of its output; a program that it started and that outlives it can hold the pipes open. */
export const SERVER_OUTPUT_DRAIN_MS = 500
/** How many hits of the declared stops one request captures; the next hit retires the owned breakpoints and continues uncaptured. */
export const NODE_SERVER_REQUEST_CAPTURE_LIMIT = 16
/**
 * The constant, read-only expression a DAP `evaluate` on a declared stop's paused top frame runs to read the request context the stopped work runs in (Issue 388, O1): `"no-store"` when the server process holds no Codebook request context, else a JSON text `{"context": <x-codebook-request value or null>, "seen": [<values the process met>]}`.
 * The holder it reads is `globalThis[Symbol.for('codebook.request')]`, kept by the request-context preload of a node or tsx server (`runtimeSupport/nodeRequestContext.ts`) and by the Bun bootstrap (`bunInspectorBootstrap.ts`), which cannot import this file; a test evaluates this text against the real holder. It holds no `await`, which js-debug would rewrite into an async function.
 */
export const NODE_SERVER_REQUEST_CONTEXT_EXPRESSION =
  "(() => { const holder = globalThis[Symbol.for('codebook.request')]; return holder === undefined ? 'no-store' : JSON.stringify({ context: holder.store.getStore() ?? null, seen: [...holder.seen] }) })()"
/** The constant, read-only expression that a DAP `evaluate` runs at a declared stop in the server of a Chrome extension: which request the paused code works for, as `servedRequest.ts` keeps it; `none` for code that runs for no request, `unknown` in a process without that preload. */
export const SERVED_REQUEST_EXPRESSION =
  "(() => { const holder = globalThis[Symbol.for('codebook.served-request')]; return holder === undefined ? 'unknown' : holder.describe() })()"
/** How long a declared stop's classification waits for the answer of the request-context read on its paused frame ({@link NODE_SERVER_REQUEST_CONTEXT_EXPRESSION}); the read takes milliseconds on a paused frame, and a runtime that does not answer in time leaves the stop to the request window, as before the context existed. */
export const NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS = 2_000
/** The longest `x-codebook-request` value a request-context answer may carry before the run takes it as no answer; the server's preload keeps none longer than a run id of 128 characters and its role. */
export const NODE_SERVER_REQUEST_CONTEXT_VALUE_LIMIT_CHARS = 512
/** The most values a request-context answer's `seen` may list before the run takes it as no answer; the server's preload keeps at most 16. */
export const NODE_SERVER_REQUEST_CONTEXT_SEEN_LIMIT_COUNT = 64
/** How long a reset connection waits for the server's exit before it is read as a request failure instead of the server having exited. */
export const NODE_SERVER_EXIT_SETTLE_MS = 500
/** What Node prints when its program is finished but an attached debugger keeps it from exiting; the run lets go of its debugger on it, so the exit follows. */
export const NODE_SERVER_DEBUGGER_DISCONNECT_NOTICE =
  'Waiting for the debugger to disconnect'
/** From which failed stop the message names the server's pid for the learner to end. */
export const NODE_SERVER_FAILED_STOPS_NAMING_PID = 2
/** How many characters of the run id a state-changing request's confirmation modal shows, enough to tell two modals left on screen apart. */
export const NODE_SERVER_MODAL_RUN_ID_CHARS = 8
/** The longest path one request shows in the confirmation that lists several (UTF-16 units, the cut's mark included): eight requests have to fit one dialog. */
export const NODE_SERVER_LISTED_PATH_LIMIT_CHARS = 160
/** The longest value one header shows there; every header is named, however many there are. */
export const NODE_SERVER_LISTED_HEADER_VALUE_LIMIT_CHARS = 60
/** The lowest port a node-server declaration may name: a lower one needs privileges a development server does not run with, and Codebook never raises them. */
export const NODE_SERVER_PORT_MIN = 1_024
/** The highest TCP port. */
export const TCP_PORT_MAX = 65_535
/** The highest TCP port a node-server declaration may name. */
export const NODE_SERVER_PORT_MAX = TCP_PORT_MAX
/** The longest request path, its query string included, a node-server declaration may send. */
export const NODE_SERVER_REQUEST_PATH_LIMIT_CHARS = 2_048
/** The largest request body, in UTF-8 bytes, a node-server declaration may send. */
export const NODE_SERVER_REQUEST_BODY_LIMIT_BYTES = 16_384
/** The API that first accepts `request.headers`, `env`, `additionalRequests` and `afterRequest` in a node-server declaration, and reports a response that is still open instead of a timeout (Cycle 0205). */
export const SERVER_REQUESTS_API = '1.70'
/** The API that first accepts `hold: "record"` on a stop of a node-server declaration and `carries.values` on its later requests, and tells how long stops held a request (Cycle 0203). */
export const RECORDING_STOPS_AND_VALUES_API = '1.72'
/** From how long on stops held a request that then failed is told beside its outcome: an application's own limits often are a few seconds, and they go on while a stop holds the server ({@link describeLongHold}). */
export const NODE_SERVER_LONG_HOLD_MS = 3_000
/** The most requests one node-server run sends: `request` and its `additionalRequests`. The server's request context names each one (`REQUEST_VALUE` in `runtimeSupport/requestContextHolder.ts`, which cannot import this file). */
export const NODE_SERVER_REQUEST_LIMIT = 8
/** The most headers one declared request may name. */
export const NODE_SERVER_REQUEST_HEADER_LIMIT = 16
/** The longest name of a declared request header. */
export const NODE_SERVER_REQUEST_HEADER_NAME_LIMIT_CHARS = 64
/** The longest value of a declared request header, and of a response header the run shows. */
export const NODE_SERVER_REQUEST_HEADER_VALUE_LIMIT_CHARS = 1_024
/** The longest declared name, dots included, of the JSON property that holds a token a later request carries. */
export const NODE_SERVER_TOKEN_FIELD_LIMIT_CHARS = 128
/** The shortest token a later request carries: a shorter one cannot be masked without hiding ordinary words, as for a typed password ({@link NODE_SERVER_WINDOW_SECRET_MIN_CHARS}). */
export const NODE_SERVER_CARRIED_TOKEN_MIN_CHARS = 8
/** The most values of earlier answers one request takes. */
export const NODE_SERVER_CARRIED_VALUE_LIMIT = 4
/** The most places of one request those values go to: the learner's confirmation names every one. */
export const NODE_SERVER_CARRIED_VALUE_PLACE_LIMIT = 8
/** The longest name of a placeholder, the `itemId` of `{{itemId}}`. */
export const NODE_SERVER_PLACEHOLDER_NAME_LIMIT_CHARS = 32
/** The most characters of a carried value that stand in words beside its request, live and saved; the path itself shows it whole. */
export const NODE_SERVER_SHOWN_VALUE_LIMIT_CHARS = 128
/** How long, in running time, a response whose headers arrived may take to end before the run reports it as still open. An ordinary answer ends within milliseconds of its headers, and a page whose late parts take a second still arrives whole; a stream is reported after this instead of at {@link NODE_SERVER_REQUEST_TIMEOUT_MS}. */
export const NODE_SERVER_RESPONSE_SETTLE_MS = 2_000
/** The most non-secret fields a node-server `signIn` declaration may send beside its one secret field. */
export const NODE_SERVER_SIGN_IN_FIELDS_MAX = 8
/** The longest key, and the longest value, of one non-secret `signIn` field. */
export const NODE_SERVER_SIGN_IN_FIELD_LIMIT_CHARS = 256
/** The longest `signIn.secretField` name: the body key the learner's typed secret is sent under. */
export const NODE_SERVER_SIGN_IN_SECRET_FIELD_LIMIT_CHARS = 64
/** The shortest typed sign-in password that is masked in everything Codebook writes and answers while the window is open. A shorter one can be an ordinary word (`admin`, `paused`): hidden everywhere it would spoil Codebook's own words and the names of files, so it is hidden in what its run shows and saves, where the request that holds it leads. */
export const NODE_SERVER_WINDOW_SECRET_MIN_CHARS = 8
/** The longest secret that is hidden only where it stands alone, with no letter or digit beside it: three characters or fewer lie inside many words, which would all become unreadable. */
export const LONE_SECRET_MAX_CHARS = 3
/** The shortest session cookie value that is masked in published output whatever its characters (characters); session tokens are long, while shorter all-letter values (`theme=system`, `status=failed`) are no session secret and masking them would corrupt protocol words. A shorter value is still masked when it bears a letter and a digit, see {@link NODE_SERVER_COOKIE_MASK_DIGIT_MIN_CHARS}. */
export const NODE_SERVER_COOKIE_MASK_MIN_CHARS = 16
/** The shortest session cookie value that is masked when it contains both an ASCII letter and an ASCII digit (characters): such a value of 8 or more characters is masked because no protocol word contains a digit, so masking it cannot corrupt `request-failed` or `signed-in`; a pure-digit value (a date such as `20261106`) is no session secret and would mask unrelated text. */
export const NODE_SERVER_COOKIE_MASK_DIGIT_MIN_CHARS = 8
/** The most server output delivered but not yet settled; a server printing faster than its events settle fails its capture instead of buffering without bound. Also the most that waits for an answer which may name a value to mask: per channel ({@link createKnownValueMaskStage}), or both together where the order of arrival is kept ({@link ArrivalOrderedOutput}). */
export const NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES = 1_048_576
/** The most texts of a server's output that wait for one answer ({@link ArrivalOrderedOutput}), beside their size ({@link NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES}): each keeps its own time and place, so a server that prints on both channels in turn fills no memory. Texts that one channel prints together count as one. */
export const NODE_SERVER_HELD_OUTPUT_TEXT_LIMIT = 10_000
/** How long a stopping server's debugger may take to detach before SIGTERM is sent anyway: a server handling SIGTERM waits for an attached debugger before it exits (Part A, Issue #139). */
export const NODE_SERVER_DEBUGGER_DETACH_TIMEOUT_MS = 1_000
/** How long an orphaned server group an earlier window left running has after SIGTERM before SIGKILL (the activation sweep). */
export const NODE_SERVER_SHUTDOWN_GRACE_MS = 5_000
/** How long one readiness probe waits for a loopback connection to be accepted before it counts as refused. */
export const NODE_SERVER_READY_CONNECT_TIMEOUT_MS = 250
/** The pause between two readiness rounds, so a server still starting is not hammered. */
export const NODE_SERVER_READY_POLL_INTERVAL_MS = 50
/** How often the orphan reaper checks whether a signalled server group has exited. */
export const NODE_SERVER_GROUP_EXIT_POLL_MS = 50
/** By when, counted from a stop's admission, a node-server stop has sent SIGKILL: its debugger detach and its SIGTERM grace share this time, so the kill never lands later whatever the detach took. */
export const NODE_SERVER_KILL_BY_MS = 5_000
/** How long before the kill bound ({@link NODE_SERVER_KILL_BY_MS}) a retried stop starts its second identity check of the group, so the SIGKILL that may follow goes only to a group confirmed then and still lands by the bound; the check (a `ps` read) takes tens of milliseconds, and one that has not answered by the bound sends nothing. */
export const NODE_SERVER_KILL_CHECK_LEAD_MS = 1_000
/** The most of a response a node-server run reads; the socket is destroyed there and the response reads `(cut at 1 MiB)`. */
export const NODE_SERVER_RESPONSE_READ_LIMIT_BYTES = 1_048_576
/** How many leading bytes of a text response are shown to the chat and in Output. */
export const NODE_SERVER_RESPONSE_SHOWN_BYTES = 8_192
/** The workspace-storage key under which the node-server runs' process groups are recorded until they are closed, so a later activation can close an orphan. */
export const NODE_SERVER_ORPHANS_STORAGE_KEY = 'codebook.nodeServerOrphans'
/** How long one `ps` or `lsof` query about a process (group, command, folder) may run before it is ended. */
export const NODE_SERVER_PROCESS_QUERY_TIMEOUT_MS = 3_000
/** The most a `ps` or `lsof` query about one process may print. */
export const NODE_SERVER_PROCESS_QUERY_MAX_BYTES = 65_536
/** How much of an owned process's output is kept: its first bytes for the inspector announcement, its last ones as the redacted tail. */
export const PROCESS_OUTPUT_LIMIT_BYTES = 32_768
/** The longest text of one stamped output event of an owned process. */
export const PROCESS_OUTPUT_EVENT_LIMIT_CHARS = 4_096
/** The most characters of an unfinished output line the inspector line filter holds while it may still become one of the inspector's own lines ({@link createInspectorLineStage}); the longest such line, an address with a 255-character host name, is far shorter, so a longer line is the test's own and is released. */
export const INSPECTOR_LINE_HOLD_LIMIT_CHARS = 1_024
/** The command id of the status item's Save learning replay and its Retry; registered by the extension, run by a click. */
export const SAVE_LEARNING_REPLAY_COMMAND = 'codebook.saveLearningReplay'
/** The command id of the status item's Open replay and Open retained history. */
export const OPEN_LEARNING_REPLAY_COMMAND = 'codebook.openLearningReplay'
/** The `version` of a node-test history's seal and every record other than its header; the header has {@link NODE_TEST_HISTORY_HEADER_VERSION}. */
export const NODE_TEST_HISTORY_VERSION = 1
/** The `version` a node-test history header is written with since replay frames keep their recorded location, for a run whose configuration declares `adapter: "vitest-node"`; Codebook reads headers 1, 2, 3 ({@link NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION}) and 4 (`node-native`), and an earlier Codebook skips unknown versions or API 1.55 Vitest fields/filenames safely while keeping their files on disk. */
export const NODE_TEST_HISTORY_HEADER_VERSION = 2
/** The `version` a node-test history header is written with when its run declared `adapter: "bun-test"` (Cycle 0156), and only then: Codebook 0.2.151 and older read headers 1 and 2 with plain `adapter: "vitest-node"` alone, so they neither list nor count such a history and leave its files as they are, while plain Vitest histories keep header 2 and stay readable there (API 1.55 Vitest histories using `config`/`project`/`packageRoot` or relaxed filenames are safely skipped by pre-1.55 strict schemas with files preserved) ({@link nodeTestHistoryHeaderVersionOf}). */
export const NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION = 3
/** The `version` of a node-test history header for an `adapter: "node-native"` run that declares `nodeOptions` (API 1.63); older Codebook builds skip it and keep its files on disk. */
export const NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION = 5
/** The `version` a node-test history's header is raised to right before its first entry that names a declared stop the run went on without (`stopsNotReached`, API 1.68), whichever runner's header it was: the stop indexes of such a history have a gap, which older Codebook builds refuse, so they skip it and keep its files on disk. A history without such an entry keeps its header. */
export const NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION = 7
export const NODE_TEST_READER_POSITION_VERSION = 1
export const NODE_TEST_READER_POSITION_LIMIT_BYTES = 4_096
export const NODE_TEST_LEARNING_DECISION_VERSION = 1
export const NODE_TEST_LEARNING_DECISION_LIMIT_BYTES = 4_096
/** The largest size in bytes of one saved replay's step-understanding file, for browser recordings and Node-family histories alike. */
export const STEP_UNDERSTANDING_LIMIT_BYTES = 262_144
/** How many step decisions one replay's step-understanding file keeps; a write beyond it drops the oldest first. */
export const STEP_UNDERSTANDING_MAX_DECISIONS = 1_000
/** The name of a Node-family history's step-understanding file, beside its `learning-decision.json`. */
export const STEP_UNDERSTANDING_NODE_FILE = 'step-understanding.json'
/** The suffix after a browser recording's study id in the library directory: its step-understanding file, a sidecar owned with the study. */
export const STEP_UNDERSTANDING_STUDY_SUFFIX = '.steps.v1.json'
/** The suffix after a browser recording's study id in the library directory: the figures of its learning summary, a sidecar owned with the study. A Codebook that does not know it opens the study without its figures, and leaves the file when it removes the study. */
export const STUDY_FIGURES_SUFFIX = '.explainers.v1.json'
/** The suffix after a browser recording's study id in the library directory: where the learner left its replay, a sidecar owned with the study; {@link PLAYBACK_PREFERENCE_FILE} holds only the recording watched last. An earlier Codebook knows no such file. */
export const PLAYBACK_PLACE_SUFFIX = '.place.v1.json'
export const NODE_TEST_LEARNING_MATERIAL_VERSION = 1
/** Bounds the file of a history's explanation: a summary of the largest size, and what names its study, revision and time beside it. */
export const NODE_TEST_LEARNING_MATERIAL_LIMIT_BYTES =
  LEARNING_SUMMARY_LIMITS.bytes + 4_096
/** The folder name package managers install dependencies in; node-test's readiness search never enters one ({@link searchRepositoryVitest}). */
export const NODE_MODULES_DIRECTORY_NAME = 'node_modules'
/** A Vitest installation's package folder, relative to the directory whose `node_modules` holds it ({@link requireOwnedVitest}, {@link searchRepositoryVitest}). */
export const VITEST_PACKAGE_DIRECTORY = 'node_modules/vitest'
/** A `vite-plus` package name when a workspace bundles Vite and Vitest through Vite+ ({@link resolveVitePlusBundledPackage}). */
export const VITE_PLUS_PACKAGE_NAME = 'vite-plus'
/** The upstream core package name when `vite` is aliased to `npm:@voidzero-dev/vite-plus-core@...` ({@link resolveViteInstallation}). */
export const VITE_PLUS_CORE_PACKAGE_NAME = '@voidzero-dev/vite-plus-core'
/** A `vite-plus` installation's package folder, relative to the directory whose `node_modules` holds it ({@link requireOwnedVitest}, {@link findViteInsideRepository}). */
export const VITE_PLUS_PACKAGE_DIRECTORY = 'node_modules/vite-plus'
/** The Vitest re-export specifier that Vite+ test files import (`import { describe, it, expect } from 'vite-plus/test'`, {@link assertTestFileFitsAdapter}). */
export const VITE_PLUS_TEST_MODULE = 'vite-plus/test'
/** The file names Vitest looks up as its config, in Vitest's own order (`vitest.config.*`, `vite.config.*`); the nearest directory above a cited test that holds one is the test's Vitest root ({@link resolveNodeTestVitestRoot}). */
export const VITEST_CONFIG_FILE_NAMES: readonly string[] = [
  'vitest.config.ts',
  'vitest.config.mts',
  'vitest.config.cts',
  'vitest.config.js',
  'vitest.config.mjs',
  'vitest.config.cjs',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.cts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
]
/** Vitest 3 workspace definition file names (`vitest.workspace.*`, `vitest.projects.*`), in Vitest 3's own order; Vitest 4 and later removed these files, so node-test includes them only when the directory's owned Vitest is major 3 ({@link readEffectiveVitestConfigEntries}). */
export const VITEST_WORKSPACE_FILE_NAMES: readonly string[] = [
  'vitest.workspace.ts',
  'vitest.workspace.mts',
  'vitest.workspace.cts',
  'vitest.workspace.js',
  'vitest.workspace.mjs',
  'vitest.workspace.cjs',
  'vitest.workspace.json',
  'vitest.projects.ts',
  'vitest.projects.mts',
  'vitest.projects.cts',
  'vitest.projects.js',
  'vitest.projects.mjs',
  'vitest.projects.cjs',
  'vitest.projects.json',
]
/** How long one `codebook_status` readiness search may look before it stops and says it did not look further; checked between folders, so a slow file system cannot hold the status call ({@link searchRepositoryVitest}). */
export const NODE_TEST_READINESS_TIMEOUT_MS = 2_000
/** How long one `codebook_status` waits for the Bun of `adapter: "bun-test"` (the read of the remembered Bun's file and the lookup together) before it names Bun as not answering; the probe itself ends at its own deadline ({@link BUN_VERSION_READ_TIMEOUT_MS}), so neither a hung Bun nor a file system that stopped answering holds the status call longer than this ({@link createBunTestReadinessCheck}). */
export const BUN_TEST_STATUS_WAIT_MS = 2_000
/** How long `codebook_status` gives a usable Bun again without asking it, counted from the probe that found it ({@link createBunTestReadinessCheck}); the first status call after it asks Bun again, so a `bun` placed in an earlier PATH folder, or a version manager's shim that now runs another release, is named although the remembered Bun's own file did not change. */
export const BUN_TEST_READY_REUSE_MS = 10_000
/** How long `codebook_status` and a `rust-test` start reuse the answer of the last passive Rust toolchain probe (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode, root `Cargo.toml`), counted from when that probe answered ({@link createRustToolchainStatusCheck}); a call made while a probe runs waits for it (a status call for at most {@link RUST_TOOLCHAIN_STATUS_WAIT_MS}) instead of starting another, so frequent status polls never start the four probes again. */
export const RUST_TOOLCHAIN_STATUS_REUSE_MS = 10_000
/** What `codebook_status` says beside the node-test profile's `bunTest`: which runner `ready` and `missing` answer for, and what a start with another adapter needs instead. */
export const NODE_TEST_READINESS_NOTE = `ready and missing answer for adapter "vitest-node" (vitestSearch names what the search for a usable Vitest found). A start with adapter "bun-test" (API ${BUN_TEST_API}) needs bunTest.ready instead of that Vitest, and no external Node; bunTest.missing names what Bun lacks, and every missing entry other than the Vitest search's and the external Node's (codebook.nodeExecutable) applies to it too. A start with adapter "node-native" (API 1.55) runs on the external Node 24+ (codebook.nodeExecutable) and native debugger, needing neither Vitest nor Bun. So does one with adapter "jest" or "mocha" (API ${PACKAGE_TEST_RUNNER_API}); the members jest and mocha, present when the repository uses that runner, list the folders whose tests it runs, and otherRunners those of tape, uvu, tap, Jasmine and AVA, each with what runs a test there.`
/** The largest root config whose bytes a root claim's basis hashes; a larger one is identified by its size, modification time and file id instead, so a huge or sparse file named like a config cannot hold a start ({@link readRootClaimBasis}). */
export const NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES = 1_048_576
/** The largest working-folder `bunfig.toml` whose bytes an `adapter: "bun-test"` run hashes for its plan and its launch's checks; a larger one is identified by its size, modification time and file id instead, never read, so a huge or sparse file named `bunfig.toml` holds neither a start nor its Stop, as a root config cannot ({@link NODE_TEST_ROOT_CONFIG_HASH_LIMIT_BYTES}, {@link findBunTestWorkingFolder}). */
export const BUN_TEST_BUNFIG_HASH_LIMIT_BYTES = 1_048_576
/** How many listed test files node-test resolves to their real paths at once, so a listing of thousands of files is compared with the cited test quickly ({@link partitionListedTestFiles}). */
export const NODE_TEST_LISTED_FILE_REALPATH_CONCURRENCY = 64
export const NODE_TEST_HISTORY_DIRECTORY = 'node-tests.v1'
export const NODE_TEST_HISTORY_LIMIT_BYTES = 8_388_608
/** The file of a test history's folder that names the editor process writing it, removed when the writer seals or is abandoned ({@link writeNodeTestWriterRecord}, {@link judgeNodeTestWriter}). */
export const NODE_TEST_HISTORY_WRITER_FILE = 'writer.json'
/** How long a window keeps the verdict "its writer is live" for a test history another window records, in milliseconds: judging the writer reads its process start, which starts a process (`ps`, PowerShell), and the Study workspace refreshes every 250 ms. A crashed writer is therefore told within this time, without a process query at every refresh; a "gone" verdict is final for that record ({@link NodeTestHistoryStore}). */
export const NODE_TEST_WRITER_RECHECK_MS = 5_000
/** The largest writer record of a test history Codebook writes or reads. */
export const NODE_TEST_HISTORY_WRITER_LIMIT_BYTES = 4_096
/** The largest seal file of a test history Codebook writes or reads ({@link NodeTestHistoryWriter.finish}, {@link isSealedEmptyHistory}). */
export const NODE_TEST_HISTORY_SEAL_LIMIT_BYTES = 16_384
/** How long one publication into a history's folder (its seal, a test history's journal entry other than an output, or a learning material's last citation check and write) waits for the history's publication lock while another window holds it ({@link withHistoryPublicationTurn}): far above the few milliseconds one publication holds it. A learning material still refused the lock then is refused as busy, with nothing written; a seal or an entry is written all the same, so no evidence waits longer. */
export const HISTORY_PUBLICATION_LOCK_WAIT_MS = 2_000
/** How long a publication that found the history's publication lock held pauses before it tries again ({@link withHistoryPublicationTurn}). */
export const HISTORY_PUBLICATION_LOCK_RETRY_DELAY_MS = 20
export const NODE_TEST_HISTORY_MAX_ENTRIES = 10_000
/** The folder of node-server histories beside `node-tests.v1`, so test histories need no migration and a revert leaves them untouched. */
export const NODE_SERVER_HISTORY_DIRECTORY = 'node-servers.v1'
/** The `version` of a node-server history's seal and every record other than its header (the header has {@link NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION}); a later cycle relates several histories of one explanation without a format break. */
export const NODE_SERVER_HISTORY_FORMAT_VERSION = 1
/** The `formatVersion` a node-server history header is written with since replay frames keep their recorded location; Codebook reads headers 1, 2 and 3 (3 is {@link NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION}), and an earlier Codebook does not list a history with header 2 and keeps its files. */
export const NODE_SERVER_HISTORY_HEADER_FORMAT_VERSION = 2
/** The `formatVersion` a node-server history header is written with when its run declared `signIn`; a Codebook without it neither lists such a header nor deletes its files, and the header carries the `sign-in` entry's rules (format 3 if and only if the configuration has `signIn`). */
export const NODE_SERVER_HISTORY_SIGN_IN_HEADER_FORMAT_VERSION = 3
/** The `formatVersion` of a node-server history header whose run declared `loader: "bun"` (and no `signIn`); a Codebook without it lists such a replay as saved by a newer Codebook instead of reading a loader it does not know as corrupt. */
export const NODE_SERVER_HISTORY_BUN_HEADER_FORMAT_VERSION = 4
/** The `formatVersion` of a node-server history header whose run declared both `loader: "bun"` and `signIn` (format 3's `sign-in` entry rules apply). */
export const NODE_SERVER_HISTORY_BUN_SIGN_IN_HEADER_FORMAT_VERSION = 5
/** The `formatVersion` of a node-server history header whose configuration an older strict schema refuses for how Node starts (API 1.63): it declares `nodeOptions`, or `loader: "node"` for a TypeScript entry. An older version lists such a history as saved by a newer one and keeps it. */
export const NODE_SERVER_HISTORY_NODE_START_HEADER_FORMAT_VERSION = 6
/** Header {@link NODE_SERVER_HISTORY_NODE_START_HEADER_FORMAT_VERSION} for a configuration that also declares `signIn`. */
export const NODE_SERVER_HISTORY_NODE_START_SIGN_IN_HEADER_FORMAT_VERSION = 7
/** The `formatVersion` of a node-server history header whose configuration declares request headers, `env`, `additionalRequests`, `afterRequest` or `signIn.token` (API 1.70), whatever its loader. Its journal names the request of every request, answer and stop entry, and what a request carried of earlier answers. An older version does not list such a history and keeps its files. */
export const NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION = 8
/** Header {@link NODE_SERVER_HISTORY_REQUESTS_HEADER_FORMAT_VERSION} for a configuration that also declares `signIn`. */
export const NODE_SERVER_HISTORY_REQUESTS_SIGN_IN_HEADER_FORMAT_VERSION = 9
/** The `formatVersion` of a node-server history header whose journal holds what API 1.72 records: how long stops held the server, and which values a request took of earlier answers. From the start for a configuration that declares `hold: "record"` or `carries.values`, whatever its loader; for any other one from the moment a request fails after stops held it for long ({@link nodeServerHeaderNeededBy}). An older version does not list such a history, keeps its files, and says that a newer one recorded it when it is opened by its id. */
export const NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION = 10
/** Header {@link NODE_SERVER_HISTORY_API_1_72_HEADER_FORMAT_VERSION} for a configuration that also declares `signIn`. */
export const NODE_SERVER_HISTORY_API_1_72_SIGN_IN_HEADER_FORMAT_VERSION = 11
/** The most entries one node-server history holds, `source` and `end` included. */
export const NODE_SERVER_HISTORY_MAX_ENTRIES = 10_000
/** The largest journal of a node-server history. */
export const NODE_SERVER_HISTORY_LIMIT_BYTES = 8_388_608
/** The largest seal of a node-server history; it holds every partial reason uncut. */
export const NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES = 262_144
/** The most `stop` entries one node-server history holds: the run's capture limit. */
export const NODE_SERVER_HISTORY_MAX_STOPS = NODE_SERVER_REQUEST_CAPTURE_LIMIT
/** Output entries one node-server history keeps before one `output-truncated` entry replaces the rest. */
export const NODE_SERVER_OUTPUT_BUDGET_ENTRIES = 2_000
/** Output bytes one node-server history keeps before one `output-truncated` entry replaces the rest. */
export const NODE_SERVER_OUTPUT_BUDGET_BYTES = 2_097_152
/** How much server output waits in memory while a run may still learn a value to mask ({@link HeldServerHistory}): twice what a history keeps ({@link NODE_SERVER_OUTPUT_BUDGET_BYTES}), because a mask shortens it and the history's own cut is what says that some is missing. */
export const NODE_SERVER_HELD_HISTORY_OUTPUT_LIMIT_CHARS =
  2 * NODE_SERVER_OUTPUT_BUDGET_BYTES
/** How many output entries a history that waited may write at once before neighbouring ones are joined over a longer time ({@link joinHeldOutput}), and, when its run ends, before the rest is cut as at the output's budget: each takes about 10 ms on a busy disk, and the seal behind them has {@link NODE_SERVER_HISTORY_SEAL_BOUND_MS}. While the run goes on more of them are written in parts ({@link NODE_SERVER_HELD_HISTORY_PART_ENTRIES}). */
export const NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT = 200
/** How many entries a history that waited writes before it waits for the disk, while its run goes on ({@link HeldServerHistory}): together with {@link NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT} they are what a stop in that moment leaves to the seal. */
export const NODE_SERVER_HELD_HISTORY_PART_ENTRIES = 50
/** Journal bytes kept free of output for the request, sources, stops, terminal entry and `end`. */
export const NODE_SERVER_STRUCTURAL_HEADROOM_BYTES = 1_048_576
/** Journal entries kept free of output for the request, sources, stops, terminal entry and `end`. */
export const NODE_SERVER_STRUCTURAL_HEADROOM_ENTRIES = 100
/** Entries a node-server writer holds pending before it drops output; structural entries wait instead. */
export const NODE_SERVER_WRITER_QUEUE_LIMIT_ENTRIES = 1_000
/** Bytes a node-server writer holds pending before it drops output; structural entries wait instead. */
export const NODE_SERVER_WRITER_QUEUE_LIMIT_BYTES = 4_194_304
/** The longest text of one `output` entry of a node-server history. */
export const NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS = 4_096
/** The most output characters a node-server history sink holds behind a response or failure entry that still waits for earlier captures; past it the entry is written at once (a later capture is then dropped as a late hit), so the held output stays bounded. */
export const NODE_SERVER_HISTORY_HELD_OUTPUT_LIMIT_CHARS = 262_144
/** The longest code (a withdrawal's, a failure's) a node-server history entry stores. */
export const NODE_SERVER_HISTORY_CODE_LIMIT_CHARS = 128
/** The longest frame name a `stop` entry stores. */
export const NODE_SERVER_HISTORY_FRAME_NAME_LIMIT_CHARS = 2_048
/** The longest inspection path an `unavailable` item of a `stop` entry stores. */
export const NODE_SERVER_HISTORY_UNAVAILABLE_PATH_LIMIT_CHARS = 512
/** The longest content type a `response` entry stores. */
export const NODE_SERVER_HISTORY_CONTENT_TYPE_LIMIT_CHARS = 256
/** The longest request path or response location a node-server history entry stores. */
export const NODE_SERVER_HISTORY_LOCATION_LIMIT_CHARS = 2_048
/** The longest message a `request-failed` entry stores. */
export const NODE_SERVER_HISTORY_MESSAGE_LIMIT_CHARS = 2_048
/** The longest response body one `response` entry stores (the shown body: `shapeResponseBody` cuts at 8,192 bytes). */
export const NODE_SERVER_RESPONSE_BODY_LIMIT_CHARS = 16_384
/** The most JSON bytes (quotes included) of an inspection path a seal reason keeps: a 512-character ASCII path fits whole (its text and its params each hold the path): 160 reasons at most, so the worst-case seal stays inside {@link NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES}. */
export const NODE_SERVER_SEAL_PATH_LIMIT_BYTES = 520
/** How many entries a missing-evidence list names in an answer; the rest is a count. */
export const NODE_SERVER_MISSING_LIST_LIMIT = 20
/** How long a node-server run waits for its history to start before it launches without one: slow storage never delays the server (D8). */
export const NODE_SERVER_HISTORY_START_BOUND_MS = 2_000
/** How long a test or a script waits for its history to start before it runs without one. It runs once, often after the learner confirmed it, so a busy disk may delay it and must not cost the replay; nothing waits for it as a client waits for a server. Shorter than {@link NODE_SERVER_STOP_DEADLINE_MS}: a Stop during this wait has to see it end. */
export const ONE_TIME_RUN_HISTORY_START_BOUND_MS = 8_000
/** Output chunks of one channel that arrive within this many milliseconds of each other become one `output` entry (up to {@link NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS}). */
export const NODE_SERVER_OUTPUT_COALESCE_MS = 50
/** How long a node-server output channel may stay silent while its last characters wait as a possible private root before they are released (hidden when they already show part of a private name), so the last line of a quiet server reaches the journal; chunks closer together than this are still joined. Also how long a text of a run that keeps the order of arrival may hold up what arrived after it ({@link ArrivalOrderedOutput}). */
export const NODE_SERVER_OUTPUT_ROOT_HOLD_MS = 1_000
/** How long a seal of a node-server history may take before it is abandoned and the folder lists as interrupted: the server's own stop deadline. */
export const NODE_SERVER_HISTORY_SEAL_BOUND_MS = NODE_SERVER_STOP_DEADLINE_MS
/** File system error codes that a retry can clear (a descriptor or lock shortage, a busy or antivirus-held file, a disk error): a read that fails with one is not remembered as the history's state ({@link isTransientFileError}). */
export const TRANSIENT_FILE_ERROR_CODES: readonly string[] = [
  'EMFILE',
  'ENFILE',
  'EBUSY',
  'EAGAIN',
  'EPERM',
  'EIO',
]
/** How many test histories {@link NodeTestHistoryStore.list} reads at a time when a refresh finds new, still recording or changed ones; a sealed journal it already summarized is not read again. */
export const NODE_HISTORY_SUMMARY_READ_CONCURRENCY = 4
/** How much of a test replay's recorded output, counted in code points of the shown text (the `[stderr] ` marks and line feeds included), the Application pane keeps up to the selected event: its end, where the selected moment is. */
export const NODE_TEST_OUTPUT_TAIL_CHARS = 65_536
/** How many code points after its introducer a terminal control string (CSI, OSC, DCS, SOS, PM, APC) may run to its terminator in recorded test output; an introducer with no terminator within them is a stray, and only its own code points are removed (F109, F148). */
export const TERMINAL_CONTROL_STRING_LOOKAHEAD_CODE_POINTS = 4_096
/** How close to its end, in CSS pixels, a test replay's output region counts as at its end, so the Application pane follows the latest output (DS20); subpixel scroll positions never land exactly on it. */
export const TEST_OUTPUT_END_TOLERANCE_PX = 2
/** At most how often a test replay's Application document reports the learner's scroll anchor to the host: scrolling produces events faster than the host needs them, so the reports in between are joined into one (the joined anchor is also reported when the document is left). */
export const TEST_OUTPUT_STATE_REPORT_INTERVAL_MS = 500
/** Longest debugger type name a saved Node fact keeps; the type is supplementary, so a longer one is omitted rather than failing the run. */
export const NODE_TEST_FACT_TYPE_LIMIT_CHARS = 256
/** Longest path a saved Node fact keeps (the shared test fact schema's bound, also applied to a server stop's facts); a hop path ({@link DEBUGGER_PROXY_TARGET_NAME} named in it) longer than this is left unread. */
export const NODE_TEST_FACT_PATH_LIMIT_CHARS = 256
/**
 * Names of the variables in which Vitest's module runner holds a whole imported module: a test file that calls `vi.mock` binds `__vi_import_<n>__`, any other module `__vite_ssr_import_<n>__` (Vite 8, Vitest 5). An imported name such as `revalidatePath` has no variable of its own; its value is an export of one of these (Cycle 0052 task 5).
 */
export const NODE_TEST_MODULE_BINDING_NAME = /^__vi(?:te_ssr)?_import_\d+__$/
/** The debugger's name for the object a JavaScript Proxy wraps; a module that `vi.mock` replaces is a Proxy whose exports sit under it. */
export const DEBUGGER_PROXY_TARGET_NAME = '[[Target]]'
/** Most nested {@link DEBUGGER_PROXY_TARGET_NAME} levels one path step may be read through when a Proxy variable does not hold the step's name itself; a Proxy wrapped deeper leaves the step unread, so no chain is followed without bound. */
export const DEBUGGER_PROXY_TARGET_MAX_DEPTH = 3
/** Oldest Vitest major whose file listing, exclusion, name matching and JSON report were verified for exact node-test selection (3.0.0+, 3.1.x, 4.1.11 and 5.0.2). */
export const NODE_TEST_MINIMUM_VITEST_MAJOR = 3
/** Deepest cited title path: enclosing `describe` titles plus the test title. */
export const NODE_TEST_TITLE_PATH_LIMIT = 16
/** Other test files Vitest's substring file filter may add before Codebook refuses instead of excluding each one. */
export const NODE_TEST_EXCLUDED_FILE_LIMIT = 64
/** The most Vitest project names a refusal lists for a test file that several projects include. */
export const NODE_TEST_LISTED_PROJECT_LIMIT = 12
/** Grace period for releasing the owned Vitest listing group before escalating to SIGKILL. */
export const VITEST_FILE_LIST_SHUTDOWN_TIMEOUT_MS = 1_000
/** Characters kept from each end of what a test runner wrote about a question it could not answer. It bounds what a chat has to read and an error holds; a longer text says how much is missing between its ends. Either end alone would miss a reason: a runner prints a failing message before its stack, and the fault of an option behind its whole help. */
export const RUNNER_LISTING_ERROR_END_CHARS = 2_048
/** Largest Vitest JSON report read to confirm which test ran. */
export const VITEST_REPORT_LIMIT_BYTES = 8_388_608
/** Largest Bun JUnit report (`bun test --reporter=junit`) read to confirm which test ran; a larger one fails the run unread. */
export const BUN_TEST_REPORT_LIMIT_BYTES = 1_048_576
/** Most characters of title paths a `bun test` run's refusal lists when its title pattern matched several tests: room for three paths of 16 titles of 160 characters, while tests that share one long describe title cannot repeat it into the text once per test. */
export const BUN_TEST_LISTED_TITLES_LIMIT_CHARS = 8_192
/** Largest `node_modules/vitest/package.json` read for its version; Vitest's own file is a few kilobytes, and a larger one is reported as an unreadable version. */
export const VITEST_PACKAGE_JSON_LIMIT_BYTES = 65_536
/** The version a Vitest package must name before it is printed to the agent: a short semantic version (each number at most nine digits, a suffix at most 64 characters), so a package's `version` field cannot carry other text or kilobytes of digits into `codebook_status` ({@link readVitestPrerequisite}). */
export const PRINTABLE_VITEST_VERSION =
  /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][0-9A-Za-z.-]{1,64})?$/
/** Wait for the owned test process to report its exit after its debugger session ended early. */
export const NODE_TEST_EXIT_GRACE_MS = 2_000
/** How long one attempt of an owned process's binding waits for an answer to the session's `requestCDPProxy` before its caller's wait asks again; js-debug answers in milliseconds. js-debug leaves a request unanswered that reaches a session before its target is attached, as a poll of the binding can, so the binding asks again soon instead of after {@link ACTIVE_TIMEOUT_MS}. The bound ends the attempt, not the request: a request whose bound passed stays eligible, so a busy js-debug's late answer still binds the session at a later attempt, within the caller's attach budget ({@link NODE_TEST_ATTACH_TIMEOUT_MS}). Read by {@link bindOwnedNodeTestDebugSession}. */
export const DEBUG_PROXY_ANSWER_TIMEOUT_MS = 2_000
/** Wait of a look at whether the owned test process exited while its debugger attaches: none, an exit already observed answers at once. */
export const NODE_TEST_EXIT_PROBE_MS = 0
/** How long, after an owned test exited, what is left of its process group may run by itself before it gets SIGTERM, and its output pipes may stay open before their reading waits for that group's end ({@link launchNodeTest}): pipes still open one such wait after the group ended, or after Codebook gave up on it, are no longer read, so neither the result nor the release waits on them. */
export const NODE_TEST_OUTPUT_DRAIN_MS = 2_000
/** How long what is left of an exited owned test's process group may take to end after each signal of the cleanup at the test's exit ({@link launchNodeTest}): SIGTERM first, SIGKILL to a group still there after this wait, and a member still there one such wait after SIGKILL fails the test's result instead of the result claiming the group ended; Codebook then signals that group no more. */
export const NODE_TEST_GROUP_RELEASE_MS = 2_000
/** How long the editor's debugger may take for one step with a Node or Bun program: to announce its inspector, to attach, to place a breakpoint, to read what a stop holds. It protects the learner from waiting on a debugger that does not answer; the run then fails and names the step. The project's own code is not timed by it ({@link PROGRAM_RUNNING_TIMEOUT_MS}). */
export const NODE_TEST_ATTACH_TIMEOUT_MS = 45_000
export const REPOSITORY_BROWSER_ACTION = 'repository-click'
/** The action of a version 3 run: it sends the next declared operation. */
export const REPOSITORY_OPERATION_ACTION = 'repository-operation'
/** The most operations a version 3 run declares: a path that signs in, opens two pages and sends a form takes nine. */
export const REPOSITORY_OPERATION_LIMIT = 16
/** The most operations a study of a format below {@link SEVERAL_PAGES_STUDY_VERSION} holds, since an older Codebook refuses a longer list; also the most a `laravel-dev` run declares, whose one format is older. */
export const OPERATION_LIMIT_BEFORE_SEVERAL_PAGES = 8
/** The most pages of an application a refusal names, so that a chat can choose one without reading the whole folder. */
export const NAMED_PAGE_LIMIT = 10
/** The most page files Codebook reads the addresses of; an application with more is judged by its build while the run goes on. */
export const NEXT_PAGE_FILE_LIMIT = 5_000
/** The only value of a secret `text` operation: the learner types it in the editor, so it never passes through the chat. */
export const ASK_LEARNER_SECRET = 'ask-learner'
/** How long the page must be `complete` with no main-frame navigation before an operation is sent. */
export const OPERATION_SETTLE_QUIET_MS = 500
/** How long the wait for a settled page may last before the run fails with `NAVIGATION_NOT_SETTLED`. */
export const OPERATION_SETTLE_BOUND_MS = 10_000
/** How often the settle wait reads the page's `readyState` and its last navigation time. */
export const OPERATION_SETTLE_POLL_MS = 50
/** The shortest and the longest pace of a text that is typed key by key: from a fast typist's to one key a second. */
export const TYPING_PACE_MIN_MS = 30
export const TYPING_PACE_MAX_MS = 1_000
/** The most characters one operation types key by key. */
export const TYPING_CHARACTER_LIMIT = 40
/** The longest one typing may last at its pace: half the time an operation has until its stop or its acknowledgement ({@link ACTIVE_TIMEOUT_MS}), so the other half is left for what the last key causes. */
export const TYPING_DURATION_LIMIT_MS = 10_000
/** The API that types a text key by key (`typing` of a `text` operation). */
export const TYPED_TEXT_MINIMUM_API = '1.69'
/** The first extension version that offers the node-server profile, for the profile entry of `codebook_status`. */
export const NODE_SERVER_MINIMUM_EXTENSION_VERSION = '0.2.51'
/** The longest sanitized failure cause a node-server event and its Output entry keep; the run resource keeps the error whole (up to {@link MAX_UI_TEXT_CHARS}). */
export const NODE_SERVER_FAILURE_CAUSE_LIMIT_CHARS = 1_024
/** The most UTF-8 bytes of a response's shown body a `node-server.response` event keeps, so one event stays far under {@link EVENT_DETAIL_LIMIT_BYTES}; the run resource keeps the whole shown body. */
export const NODE_SERVER_EVENT_BODY_LIMIT_BYTES = 4_096
/** The longest short text (address, content type, stopped reason, signal, command) a node-server event keeps. */
export const NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS = 256
/** The longest repository path or redirect location a node-server event keeps. */
export const NODE_SERVER_EVENT_PATH_LIMIT_CHARS = 512
/** The methods of a declared request that change the repository's data; each needs the learner's confirmation before it is sent (D6), also as the value of a method-override header ({@link mayChangeData}). */
export const NODE_SERVER_STATE_CHANGING_METHODS = [
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]
export const REPOSITORY_CONFIG_VERSION = 1
export const CROSS_RUNTIME_CONFIG_VERSION = 2
/** The configuration version that declares ordered operations (`text`, `choose`, `click`) instead of prepared inputs and one action. */
export const OPERATIONS_CONFIG_VERSION = 3
/** The most `signInPaths` a version 3 configuration declares: the app's own sign-in routes, compared with `location.pathname`. */
export const SIGN_IN_PATH_LIMIT = 4
/** The name a `SIGN_IN_REQUIRED` sentence gives the repository when the run has no saved-session store to name its folder. */
export const SIGN_IN_REPOSITORY_NAME_FALLBACK = 'this repository'
/**
 * Why a saved-session run answers `SIGN_IN_REQUIRED`, in the order the help lists them.
 * `no-saved-session`: none is set up, or the run declared `session: "fresh"`; `setup-not-finished`: the last setup was closed without Done; `redirected-to-sign-in`: the run used the saved session and the app still asked for sign-in; `session-cookie-only`: the app keeps its sign-in only while the browser stays open, so a saved session cannot keep it; `package-root-fresh-session`: the run declared a `packageRoot` other than `"."`, so it started fresh and never used the repository's saved session, which was set up for the root app.
 */
export const SIGN_IN_REQUIRED_REASONS = [
  'no-saved-session',
  'setup-not-finished',
  'redirected-to-sign-in',
  'session-cookie-only',
  'package-root-fresh-session',
] as const
/** The reason a saved-session run answers `SIGN_IN_REQUIRED` with, as {@link SIGN_IN_REQUIRED_REASONS} lists it. @example const reason: SignInRequiredReason = 'no-saved-session' */
export type SignInRequiredReason = (typeof SIGN_IN_REQUIRED_REASONS)[number]
/** The folder of the editor's global storage that holds one saved-session browser folder per repository. */
export const SIGN_IN_PROFILES_DIRECTORY = 'sign-in-profiles'
/** The file of a saved-session folder that records its setup (`confirmed`, `setupAt`, `signInPaths`, `chromeMajor`, `repositoryRoot`, `appCookies`); it sits at Chrome's user-data-dir top level. */
export const SIGN_IN_RECORD_FILE = 'signin.json'
/** The name suffix of a saved session's lock, which names its one holder (a setup, a run or a removal): a sibling file `<hash>.signin.lock` beside the `<hash>` folder in `sign-in-profiles`, never inside it, so a deletion of the folder cannot race a new owner's lock (Codex correction 1). */
export const SIGN_IN_LOCK_FILE = 'signin.lock'
/** The version of {@link SIGN_IN_RECORD_FILE}; a record with a higher number is `newer-record`. */
export const SIGN_IN_RECORD_VERSION = 1
/** The most bytes of {@link SIGN_IN_RECORD_FILE} the store reads. */
export const SIGN_IN_RECORD_LIMIT_BYTES = 4_096
/** The `--disk-cache-size` of a saved-session Chrome (50 MiB), so the folder keeps cookies and storage but little cache. */
export const SIGN_IN_PROFILE_DISK_CACHE_BYTES = 52_428_800
/**
 * The switch that keeps the key Chrome encrypts cookies with out of the OS keyring, given to every Chrome Codebook spawns (the run's managed browser, the extension run's browser, the saved-session setup and the address probe).
 * Why: on a Linux desktop whose Secret Service keyring is present but locked (auto-login, a desktop without a login keyring), Chrome waits for that key before it sends any request, so a run's first page load never reaches the app and fails with `CDP Page.navigate timed out` (Cycle 0139, Ubuntu 24.04).
 * Chrome reads the switch on Linux only; macOS (Keychain) and Windows (DPAPI) ignore it. Browser automation tools pass it for the same reason.
 */
export const CHROME_BASIC_PASSWORD_STORE_ARGUMENT = '--password-store=basic'
/** How long a setup may stay open before it closes without Done (10 minutes). */
export const SIGN_IN_SETUP_TIMEOUT_MS = 600_000
/** When an open setup warns that it closes soon (minute 8, two minutes before {@link SIGN_IN_SETUP_TIMEOUT_MS}). */
export const SIGN_IN_SETUP_WARNING_MS = 480_000
/** How long the setup browser may take to start and answer its first CDP command. */
export const SIGN_IN_BROWSER_START_BOUND_MS = 20_000
/** How long the setup browser may take to exit after a graceful close before its process group is stopped. */
export const SIGN_IN_BROWSER_CLOSE_BOUND_MS = 15_000
/** How long the setup browser's close waits between two looks at the process listing. */
export const SIGN_IN_PROFILE_POLL_MS = 100
/**
 * The most bytes one CDP frame from the setup browser's debugging pipe may hold; a frame that grows past it closes the pipe ({@link createPipeCdpTransport}), so a browser that never sends the frame's NUL cannot grow the editor's memory without end.
 * 128 MiB is about twice the largest answer the setup asks for (`Storage.getCookies` of a full cookie store: at most 3,300 cookies of at most about 6 KB of text each, which JSON escaping can at most triple) and well below the longest string V8 can make of a frame.
 */
export const SIGN_IN_BROWSER_FRAME_LIMIT_BYTES = 128 * 1024 * 1024
/** How long Stop run and remove waits for the run's cleanup to release the saved session. */
export const SIGN_IN_STOP_RUN_BOUND_MS = 30_000
/** The sign-in routes a setup offers first when the repository has such a route, in this order. */
export const SIGN_IN_PATH_CANDIDATES = [
  '/login',
  '/signin',
  '/sign-in',
  '/auth/signin',
] as const
/** How long the search for a Vite app's sign-in path may read its source files. The learner waits for it before the first question; when it ends early the question says so and takes any path they type. */
export const SIGN_IN_PATH_SCAN_TIMEOUT_MS = 5_000
/** The most bytes of one source file the sign-in path discovery reads. */
export const SIGN_IN_PATH_SCAN_FILE_BYTES = 262_144
/** The entries Chrome leaves at a profile's top level on macOS and Linux and that a crashed Chrome leaves stale. */
export const CHROME_SINGLETON_ENTRIES = [
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
] as const
/** The entry Chrome leaves at a profile's top level on Windows. */
export const CHROME_WINDOWS_LOCK_FILE = 'lockfile'
/** How often removal tries again when the system answers that a saved-session entry is still busy. */
export const SIGN_IN_REMOVE_RETRIES = 5
/** The pause before the first retry of a busy removal; each further retry waits one more multiple. */
export const SIGN_IN_REMOVE_RETRY_DELAY_MS = 100
/** The priority of the saved-session status bar item. */
export const SAVED_SESSION_STATUS_PRIORITY = -1
/** The command that sets up a saved session for the workspace repository; the one definition every lane uses. */
export const SET_UP_SAVED_SESSION_COMMAND = 'codebook.setUpSavedSession'
/** The command that removes the saved session of a repository. */
export const REMOVE_SAVED_SESSION_COMMAND = 'codebook.removeSavedSession'
/** The internal command behind the saved-session status item's quick pick. */
export const SAVED_SESSION_ACTIONS_COMMAND = 'codebook.savedSession.actions'
/** The globalState key that maps a repository hash to the sign-in paths of its last version 3 run. */
export const SAVED_SESSION_LAST_PATHS_KEY =
  'codebook.savedSession.lastSignInPaths'
/** The command that asks the confirmation of a saved-session run's operations again; hidden from the palette, takes a run id. */
export const REVIEW_SAVED_SESSION_OPERATIONS_COMMAND =
  'codebook.reviewSavedSessionOperations'
/** The user setting (under `codebook.`) that turns the saved-session operations confirmation off; only a user value counts. */
export const CONFIRM_SAVED_SESSION_OPERATIONS_SETTING =
  'confirmSavedSessionOperations'
/** The machine-local user setting (under `codebook.`) that opts POSIX managed skill operations into following verified user-owned ancestor directory symlinks strictly inside `$HOME`. */
export const ALLOW_HOME_SKILL_DIRECTORY_SYMLINKS_SETTING =
  'skill.allowHomeDirectorySymlinks'
/** POSIX mode bit indicating world-writable permissions (`o+w`); refused on real directories along a verified home ancestor symlink target. */
export const POSIX_WORLD_WRITABLE_MODE_BIT = 0o002
/** Maximum symlink resolution hops checked when verifying a POSIX user-owned home ancestor symlink chain. */
export const HOME_ANCESTOR_SYMLINK_MAX_HOPS = 40
/** The most characters of one operation title or value the saved-session confirmation shows. */
export const SAVED_SESSION_CONFIRMATION_VALUE_LIMIT_CHARS = 80
/** How long the read of the page's controls for the saved-session confirmation may take. */
export const OPERATION_CONFIRMATION_READ_TIMEOUT_MS = 2_000
/** What the saved-session confirmation shows in place of the text a secret control receives. */
export const HIDDEN_OPERATION_VALUE = '(hidden)'
/** What the saved-session confirmation shows for a `choose` operation whose option is not on the page yet (ENG-8). */
export const CHOSEN_WHEN_SENT_VALUE = '(chosen when sent)'
/** The label of the Review again button on the "Operations not confirmed" notice. */
export const REVIEW_AGAIN_LABEL = 'Review again'
export const CONFIGURED_STUDY_VERSION = 3
export const CROSS_RUNTIME_STUDY_VERSION = 4
/** The format of a repository-browser study made with the `vite-dev` adapter; an older Codebook lists it as saved by a newer one. */
export const VITE_STUDY_VERSION = 5
/** The format of every configured study saved since replay frames below the top keep their recorded location; an older Codebook lists it as saved by a newer one and keeps it. The kind of study still comes from its configuration. */
export const RECORDED_LOCATION_STUDY_VERSION = 6
/** The format of a study saved from a version 3 (ordered operations) configuration: it stores `operations[]`; an older Codebook lists it as saved by a newer one and keeps it. Studies of versions 1 and 2 keep the earlier format. */
export const OPERATIONS_STUDY_VERSION = 7
/** The format of a study saved from a version 3 configuration that declares a server stop, a stop with `afterOperation: 0` or no `operations`: its observations carry `execution`, `declaredIndex` and `executionIndex`. A version 3 configuration of browser stops only keeps {@link OPERATIONS_STUDY_VERSION}. The suffix `.study.v8.json` makes 0.2.72.0 list such a study as saved by a newer Codebook and keep it. */
export const SERVER_RENDER_STUDY_VERSION = 8
/** The format of a study saved from a version 3 `next-dev-webpack` configuration whose `packageRoot` is a folder other than `"."`: its evidence follows the format 7 rules (browser-only stops) or the format 8 rules (any server stop), derived from the configuration by {@link evidenceFormatOfStudy}. The suffix `.study.v9.json` makes 0.2.73.0 and older list such a study as saved by a newer Codebook and keep it. */
export const PACKAGE_ROOT_STUDY_VERSION = 9
/** The format of a study saved from a version 3 `vite-dev` configuration whose `packageRoot` is a folder other than `"."`: its evidence follows the same format 7 or format 8 rules as {@link PACKAGE_ROOT_STUDY_VERSION}, derived from the configuration by {@link evidenceFormatOfStudy}. Format 9 stays Next only because 0.2.77.0 validates a format 9 configuration with a schema that refuses `packageRoot` under `vite-dev`; the suffix `.study.v10.json` makes 0.2.77.0 and older list such a study as saved by a newer Codebook and keep it. */
export const VITE_PACKAGE_ROOT_STUDY_VERSION = 10
/** The format of a study saved from a version 3 `react-scripts-dev` configuration, whether its `packageRoot` is absent, `"."` or a nested folder: its evidence follows the same format 7 rules as the other browser-only formats, derived from the configuration by {@link evidenceFormatOfStudy}. A `react-scripts-dev` configuration is readable only as this format; the suffix `.study.v11.json` makes Codebook 0.2.82 and older list such a study as saved by a newer Codebook and keep it. */
export const REACT_SCRIPTS_STUDY_VERSION = 11
/** The format of a Next study (at the repository root or with a `packageRoot`) that holds a module-evaluation observation (`scope: "module"`) or a pause in Codebook's own preparation request (`attribution: "preparation"`): the format 8 rules plus those two fields. Every other Next study keeps {@link SERVER_RENDER_STUDY_VERSION} or {@link PACKAGE_ROOT_STUDY_VERSION}; the suffix `.study.v12.json` makes Codebook 0.2.85 and older list such a study as saved by a newer Codebook and keep it. */
export const MODULE_EVALUATION_STUDY_VERSION = 12
/** The format of a Next study (at the repository root or with a `packageRoot`) that holds a route-handler observation (`execution: "route-handler"` with its `routeHandler` object): the format 8 rules plus those fields, and any module-evaluation field format 12 keeps. Every other Next study keeps {@link SERVER_RENDER_STUDY_VERSION}, {@link PACKAGE_ROOT_STUDY_VERSION} or {@link MODULE_EVALUATION_STUDY_VERSION}; the suffix `.study.v13.json` makes Codebook 0.2.86 and older list such a study as saved by a newer Codebook, never as a server render. */
export const ROUTE_HANDLER_STUDY_VERSION = 13
/** The format of a Next study (at the repository root or with a `packageRoot`) that holds a Pages API route observation (`execution: "api-route"` with its `apiRoute` object): the format 8 rules plus those fields, and every field format 12 and 13 keep. Every other Next study keeps {@link SERVER_RENDER_STUDY_VERSION}, {@link PACKAGE_ROOT_STUDY_VERSION}, {@link MODULE_EVALUATION_STUDY_VERSION} or {@link ROUTE_HANDLER_STUDY_VERSION}; the suffix `.study.v14.json` makes Codebook 0.2.87 and older list such a study as saved by a newer Codebook, never as a server render. */
export const API_ROUTE_STUDY_VERSION = 14
/** The format of a study saved from a version 3 `expo-web-dev` configuration, whether its `packageRoot` is absent, `"."` or a nested folder: its evidence follows the same format 7 rules as the other browser-only formats, derived from the configuration by {@link evidenceFormatOfStudy}, and it may carry `expoVersion`. An `expo-web-dev` configuration is readable only as this format; the suffix `.study.v15.json` makes Codebook 0.2.88 and older list such a study as saved by a newer Codebook, never as unreadable. */
export const EXPO_WEB_STUDY_VERSION = 15
/** The format of a study saved from a version 3 `vite-dev` configuration that declares `library: { packageRoot }` (API 1.34): format 10 rules for its evidence plus the run's library facts, whose fields depend on the state of the preparation and the observation. A `vite-dev` run without `library` keeps its earlier format; the suffix `.study.v16.json` makes Codebook 0.2.97 and older list such a study as saved by a newer Codebook, never as unreadable. */
export const VITE_LIBRARY_STUDY_VERSION = 16
/** The format of a study saved from a version 3 `react-scripts-dev` configuration that declares `library: { packageRoot }` (API 1.35): format 11 rules for its evidence plus the run's library facts, with the same state rules as format 16. A `react-scripts-dev` run without `library` keeps format 11; the suffix `.study.v17.json` makes Codebook 0.2.98 and older list such a study as saved by a newer Codebook, never as unreadable. */
export const REACT_SCRIPTS_LIBRARY_STUDY_VERSION = 17
/** The format of a study saved from a version 3 `next-dev-webpack` configuration with a nested `packageRoot` that declares `library: { packageRoot }` (API 1.36): format 8 rules for its evidence (derived from the configuration), which may hold the module-evaluation, preparation, route-handler and API-route fields of formats 12 to 14 at once, plus the run's library facts with the same state rules as formats 16 and 17. A `next-dev-webpack` run without `library` keeps its format 7, 8, 9, 12, 13 or 14; the suffix `.study.v18.json` makes Codebook 0.2.99 and older list such a study as saved by a newer Codebook, never as unreadable. */
export const NEXT_LIBRARY_STUDY_VERSION = 18
/** The format of a study saved from a version 3 `expo-web-dev` configuration that declares `apiServer` (API 1.37): the format 8 rules for its evidence (server stops, execution order), plus the `apiRequest` fact on every server observation. An `expo-web-dev` run without `apiServer` keeps {@link EXPO_WEB_STUDY_VERSION}; the suffix `.study.v19.json` makes Codebook 0.2.100 and older list such a study as saved by a newer Codebook and keep it. */
export const EXPO_WEB_API_SERVER_STUDY_VERSION = 19
/** The format of a study saved from a version 3 `vite-dev` configuration that declares `apiServer` (API 1.38): the format 8 rules for its evidence like {@link EXPO_WEB_API_SERVER_STUDY_VERSION}, plus the `route`, `proxyPath` and `watched` fields of the `apiRequest` fact. A `vite-dev` run without `apiServer` keeps its format 7, 8, 10 or 16; the suffix `.study.v20.json` makes Codebook 0.2.101 and older list such a study as saved by a newer Codebook and keep it. */
export const VITE_API_SERVER_STUDY_VERSION = 20
/** The format of a study saved from a version 3 browser run that declares a `press` operation (API 1.39): the format of its configuration's other features, plus the `press` kind in its saved operations; the suffix `.study.v21.json` makes Codebook 0.2.102 and older list such a study as saved by a newer Codebook and keep it. */
export const PRESS_STUDY_VERSION = 21
/** The format of a study saved from a version 3 `next-dev-webpack` configuration that declares `reverseProxy` (API 1.40): a compatibility format that keeps every fact of the underlying run's format, because the sealed configuration holds a key an older strict reader rejects; the suffix `.study.v22.json` makes Codebook 0.2.103 and older list such a study as saved by a newer Codebook and keep it. */
export const REVERSE_PROXY_STUDY_VERSION = 22
/** The format of a study saved from a version 3 `static-page` configuration (API 1.42), whether its `packageRoot` is absent, `"."` or a nested folder: its evidence follows the same format 7 rules as the other browser-only formats, derived from the configuration by {@link evidenceFormatOfStudy}, and a configuration that declares `library` keeps the run's library facts in it. A `static-page` configuration is readable only as this format, whatever else it declares (a press included); the suffix `.study.v23.json` makes Codebook 0.2.106 and older list such a study as saved by a newer Codebook and keep it. */
export const STATIC_PAGE_STUDY_VERSION = 23
/** The format of a study saved from a version 3 configuration in which any stop (the top-level stop or an `additionalStops` entry) declares `hold` (API 1.43), whether `"explain"` or `"record"`: a compatibility format that keeps every fact of the underlying run's format, because the sealed configuration holds a key an older strict reader rejects; it wins over every other format, a `static-page` run included. A configuration that declares no `hold` keeps its earlier format; the suffix `.study.v24.json` makes Codebook 0.2.107 and older list such a study as saved by a newer Codebook and keep it. */
export const HOLD_STUDY_VERSION = 24
/** The format of a study saved from a version 3 `next-dev-webpack` configuration in which any stop (the top-level stop or an `additionalStops` entry) is a browser stop with `afterOperation: 0` (API 1.45): a compatibility format that keeps every fact of the underlying run's format, because the sealed configuration holds a stop an older strict reader refuses; it wins over every other format, a `hold` format 24 included. Its observation of that stop reads `execution: "browser"` and `attribution: "entry-load"` with no `operationIndex`; a configuration without such a stop keeps its earlier format; the suffix `.study.v25.json` makes Codebook 0.2.128 and older list such a study as saved by a newer Codebook and keep it. */
export const ENTRY_BROWSER_STUDY_VERSION = 25
/** The format of a version 3 study in which at least one observation holds the `pageRequests` fact its pause carried: the requests Codebook observed the page send to the application, saved key for key. It keeps every field and rule of its base format, the format the same study takes without the fact (formats 7 to 25, as {@link studyFormatOfEvidence} gives it), plus `pageRequests`; a study none of whose observations holds the fact keeps its base format and its bytes. A run moves to it at the checkpoint that holds its first fact; the suffix `.study.v26.json` makes Codebook 0.2.162.0 and older list such a study as saved by a newer Codebook and keep it. */
export const PAGE_REQUESTS_STUDY_VERSION = 26
/** The format of a version 3 study in which at least one server observation holds `pageDrawn: false`: the browser had drawn nothing of the requested page when that stop's image timed out, so the stop has no image and owes none (Cycle 0170, Task 11). It keeps every field and rule of the format the same study takes without the field (formats 7 to 26, `pageRequests` included, as {@link studyFormatOfEvidence} gives it), plus `pageDrawn`; a study none of whose observations holds it keeps that format, and the suffix `.study.v27.json` makes Codebook 0.2.165.0 and older (API 1.49 and older) list such a study as saved by a newer Codebook and keep it. */
export const PAGE_NOT_DRAWN_STUDY_VERSION = 27
/** The format of a study that holds any Cycle 0172 learner-secret redaction field: an indexed citation (`{ inspectionIndex, redacted: true }`), an indexed observation key (`inspection:<index>`), a redacted `type:` fact (`[masked]`), a withheld HTTP method (`[masked]`), a hash-withheld capture (`hashRedacted: true`) or a redacted terminal reference (`captureHashRedacted: true`). It keeps every field and rule of its underlying format (format 6 for configuration versions 1 and 2; formats 7 to 27, `pageRequests` and `pageDrawn` included, for configuration version 3); a study holding none of those fields keeps its earlier format, and `.study.v28.json` makes Codebook 0.2.167.0 and older list it as saved by a newer Codebook. */
export const REDACTED_CITATION_STUDY_VERSION = 28
/** The format of a study saved from a version 3 configuration that declares `devServer` (API 1.63): it wins over every other format, because the sealed configuration holds a key an older strict reader rejects, and it keeps every field and rule of the format the same study takes without the key (formats 7 to 28, the redaction fields of format 28 included). The suffix `.study.v29.json` makes an older Codebook list such a study as saved by a newer one and keep it. */
export const DEV_SERVER_STUDY_VERSION = 29
/** The format of a study saved from a version 3 `vite-dev` configuration that declares a server stop and no `apiServer` (API 1.67, {@link declaresViteServerStop}): it wins over every other format, `devServer` (29) included, because an older strict reader refuses the stop, and it keeps every field and rule of the format the same study takes below it (formats 8 to 29), plus the `apiRequest` fact whose `basis` is `server-request`. The suffix `.study.v30.json` makes an older Codebook list such a study as saved by a newer one and keep it. */
export const VITE_SERVER_STUDY_VERSION = 30
/** The format of a study that holds something the run declared and did not get, or got by another way (API 1.68): a required value no debugger read gave (at an observation the run went on from), a stop its operation did not reach (`stopsNotReached`), an operation whose own `after` did not hold in time (`afterNotMet`), or a value a proxy reported for its property (`reportedByProxy`); and of one whose page stops paused in another order than they were declared. It wins over every other format and keeps every field and rule of the format the same study takes without them (formats 6 to 29), plus `declaredIndex` on every observation, because a stop that was not reached leaves a gap in the declared order, and the stops of one operation pause in the order in which their lines run. A study that never held one of them keeps its earlier format, and one that took format 31 keeps it, also when a corrected selector that moved it there was refused too; the suffix `.study.v31.json` makes an older Codebook list such a study as saved by a newer one and keep it. */
export const UNMET_DECLARATION_STUDY_VERSION = 31
/** The format of a study whose run types a text key by key (API 1.69, {@link declaresTypedText}): it wins over every other format from the run's first checkpoint on, because an older strict reader refuses the declaration, and it keeps every field and rule of the format the same study takes without it (formats 7 to 31), plus `typedCharacters` on an observation and an operation, and `declaredIndex` on every observation as format 31. The suffix `.study.v32.json` makes an older Codebook list such a study as saved by a newer one and keep it. */
export const TYPED_TEXT_STUDY_VERSION = 32
/** The format of a study whose run follows several pages of an application (API 1.76, {@link declaresSeveralPages}): it declares `page` on a stop or an operation, or more than {@link OPERATION_LIMIT_BEFORE_SEVERAL_PAGES} operations. It wins over every other format but a Laravel page's, from the run's first checkpoint on, because an older strict reader refuses the declaration, and it keeps every field and rule of the format the same study takes without it. Its observations may name their `page` and its operations theirs. */
export const SEVERAL_PAGES_STUDY_VERSION = 34
/** The format of a study whose run follows several pages, from API 1.77 on: every rule and field of {@link SEVERAL_PAGES_STUDY_VERSION}, plus the operation `open`, the redirects an operation met (`redirects`), a stop's `runsIn` and the `execution` `proxy`. Every run that names a page or opens an address is saved in it, since any of them can meet a redirect; a run that is there for its number of operations alone stays format 34. The suffix `.study.v35.json` makes Codebook 0.2.207.0 and older list such a study as saved by a newer Codebook. */
export const GUARDED_VISIT_STUDY_VERSION = 35
/** The format of a study whose run declares the size of its page ({@link VIEWPORT_API}, {@link declaresViewport}): it wins over every other format, from the run's first checkpoint on, because an older strict reader refuses the key, and it keeps every field and rule of the format the same study takes without it ({@link formatBesideViewport}). Its suffix makes an older Codebook list such a study as saved by a newer Codebook and keep it. */
export const VIEWPORT_STUDY_VERSION = 36
/** The sentence saved on a Format 28 capture or phase whose image pixels and hash were withheld because its SHA-256 hash matched a learner secret. */
export const CAPTURE_HASH_WITHHELD_TEXT =
  'The captured image was withheld because its hash matched a learner secret.'
/** The longest HTTP method token an `apiRequest` fact may name. */
export const API_REQUEST_METHOD_LIMIT_CHARS = 16
/** The characters of an upper-cased HTTP method token an `apiRequest` fact may name: RFC 9110 `tchar` without lower-case letters (the producer upper-cases first). */
export const API_REQUEST_METHOD_TOKEN_PATTERN = /^[A-Z0-9!#$%&'*+.^_`|~-]+$/
/** The most early request ends (and ids already seen) an API request tracker remembers; separate from the request limit so they cannot evict a needed start. */
export const API_REQUEST_EARLY_END_LIMIT = 256
/** The most API output events one run journals; beyond it one `api-server.output-truncated` marker is written. */
export const API_SERVER_OUTPUT_JOURNAL_MAX_EVENTS = 500
/** The most API output text, in bytes, one run journals; beyond it one `api-server.output-truncated` marker is written. */
export const API_SERVER_OUTPUT_JOURNAL_MAX_BYTES = 262_144
/** The longest unfinished stderr line the debugger-notice detector keeps; a longer one cannot be the notice and is dropped up to its newline. */
export const NOTICE_PARTIAL_LINE_LIMIT_CHARS = 512
/** The longest request path (without query) a request fact (`apiRequest`, `pageRequests`) lists; a longer path reads `/[masked]` ({@link keptRequestPathOf}). */
export const API_REQUEST_PATH_LIMIT_CHARS = 2_048
/** The shape of a request path a saved request fact (`apiRequest`, `pageRequests`) keeps: it starts with `/` and holds no `?`, no `#` and no C0 control character or DEL. The saved schema and {@link keptRequestPathOf}, which builds every such path, share it, so the producer never keeps a path the schema refuses. */
export const REQUEST_PATH_PATTERN = /^\/[^?#\x00-\x1F\x7F]*$/
/**
 * A request path written in plain characters: `/`-led segments of ASCII letters, digits and `.` `_` `~` `-` `,` `@` `:` `=` only. Such a path has one spelling, the one it was sent in, so a mask shown it once has seen every reading of it; {@link keptRequestPathOf} keeps nothing of any other path (`/[masked]`) and decodes none.
 *
 * Every other character a parsed path can hold is out, each for a reason: `%` starts a percent escape (`%2F`, the legacy `%u2713`) that a reader decodes to another text; `+` reads as a space in a form-encoded value; `&` and `;` spell an HTML entity (`&amp;`) and `&` joins form fields; `[` and `]` write the mask's own marker `[masked]`, so a mask's answer and the path it was shown share no character where the answer starts to differ; `!` `$` `'` `(` `)` `*` `|` `^` mark no encoding Codebook knows, but a path seldom needs them, and a character the set does not take costs only a path kept as `/[masked]`, while one it takes wrongly would keep a hidden value. A non-ASCII character, a space and a quote never stand raw in a parsed path: the URL parser escapes them with `%`.
 */
export const PLAIN_REQUEST_PATH_PATTERN = /^(?:\/[A-Za-z0-9._~,@:=-]*)+$/
/** The longest text a request sent after its origin (its path, query and fragment) that {@link keptRequestPathOf} shows the run's masks; a request whose text is longer keeps nothing of its path (`/[masked]`), so no mask runs on a text a page made as long as it liked. */
export const REQUEST_PATH_QUERY_AND_FRAGMENT_LIMIT_CHARS = 16_384
/** The fewest candidate requests an `unattributed` `several` fact may count. */
export const API_REQUEST_SEVERAL_MIN_COUNT = 2
/** The highest study format this Codebook reads; a saved study above it is listed as saved by a newer Codebook. */
export const READABLE_STUDY_VERSION = VIEWPORT_STUDY_VERSION
/** The replay's operation marks closer than this many pixels stack vertically instead of overlapping. */
export const OPERATION_MARK_STACK_PX = 24
/** Below this webview width in pixels the operation marks show their numbers only. */
export const OPERATION_MARK_LABELS_MIN_WIDTH_PX = 480
/** The replay still presents an operation's moment while its presented position lies less than this many milliseconds from it: a fractional moment (250.5 ms) is presented at whole milliseconds (250 ms). */
export const OPERATION_MOMENT_TOLERANCE_MS = 1
export const CONFIGURED_STUDY_SUFFIX = '.study.v3.json'
export const CONFIGURED_STUDY_METADATA_SUFFIX = '.study.meta.v3.json'
// Highest existing version owns a logical study, including when its bytes are corrupt.
// A change of the saved study format that an older Codebook cannot read takes the next format number and its own `.study.v<n>.json` suffix in this table; an older Codebook then lists such a study as saved by a newer one and keeps it, instead of failing on its schema.
export const STUDY_STORAGE_FORMATS = [
  {
    version: VIEWPORT_STUDY_VERSION,
    format: `v${VIEWPORT_STUDY_VERSION}`,
    archiveSuffix: `.study.v${VIEWPORT_STUDY_VERSION}.json`,
    metadataSuffix: `.study.meta.v${VIEWPORT_STUDY_VERSION}.json`,
  },
  {
    version: GUARDED_VISIT_STUDY_VERSION,
    format: 'v35',
    archiveSuffix: '.study.v35.json',
    metadataSuffix: '.study.meta.v35.json',
  },
  {
    version: SEVERAL_PAGES_STUDY_VERSION,
    format: 'v34',
    archiveSuffix: '.study.v34.json',
    metadataSuffix: '.study.meta.v34.json',
  },
  {
    version: LARAVEL_STUDY_VERSION,
    format: 'v33',
    archiveSuffix: '.study.v33.json',
    metadataSuffix: '.study.meta.v33.json',
  },
  {
    version: TYPED_TEXT_STUDY_VERSION,
    format: 'v32',
    archiveSuffix: '.study.v32.json',
    metadataSuffix: '.study.meta.v32.json',
  },
  {
    version: UNMET_DECLARATION_STUDY_VERSION,
    format: 'v31',
    archiveSuffix: '.study.v31.json',
    metadataSuffix: '.study.meta.v31.json',
  },
  {
    version: VITE_SERVER_STUDY_VERSION,
    format: 'v30',
    archiveSuffix: '.study.v30.json',
    metadataSuffix: '.study.meta.v30.json',
  },
  {
    version: DEV_SERVER_STUDY_VERSION,
    format: 'v29',
    archiveSuffix: '.study.v29.json',
    metadataSuffix: '.study.meta.v29.json',
  },
  {
    version: REDACTED_CITATION_STUDY_VERSION,
    format: 'v28',
    archiveSuffix: '.study.v28.json',
    metadataSuffix: '.study.meta.v28.json',
  },
  {
    version: PAGE_NOT_DRAWN_STUDY_VERSION,
    format: 'v27',
    archiveSuffix: '.study.v27.json',
    metadataSuffix: '.study.meta.v27.json',
  },
  {
    version: PAGE_REQUESTS_STUDY_VERSION,
    format: 'v26',
    archiveSuffix: '.study.v26.json',
    metadataSuffix: '.study.meta.v26.json',
  },
  {
    version: ENTRY_BROWSER_STUDY_VERSION,
    format: 'v25',
    archiveSuffix: '.study.v25.json',
    metadataSuffix: '.study.meta.v25.json',
  },
  {
    version: HOLD_STUDY_VERSION,
    format: 'v24',
    archiveSuffix: '.study.v24.json',
    metadataSuffix: '.study.meta.v24.json',
  },
  {
    version: STATIC_PAGE_STUDY_VERSION,
    format: 'v23',
    archiveSuffix: '.study.v23.json',
    metadataSuffix: '.study.meta.v23.json',
  },
  {
    version: REVERSE_PROXY_STUDY_VERSION,
    format: 'v22',
    archiveSuffix: '.study.v22.json',
    metadataSuffix: '.study.meta.v22.json',
  },
  {
    version: PRESS_STUDY_VERSION,
    format: 'v21',
    archiveSuffix: '.study.v21.json',
    metadataSuffix: '.study.meta.v21.json',
  },
  {
    version: VITE_API_SERVER_STUDY_VERSION,
    format: 'v20',
    archiveSuffix: '.study.v20.json',
    metadataSuffix: '.study.meta.v20.json',
  },
  {
    version: EXPO_WEB_API_SERVER_STUDY_VERSION,
    format: 'v19',
    archiveSuffix: '.study.v19.json',
    metadataSuffix: '.study.meta.v19.json',
  },
  {
    version: NEXT_LIBRARY_STUDY_VERSION,
    format: 'v18',
    archiveSuffix: '.study.v18.json',
    metadataSuffix: '.study.meta.v18.json',
  },
  {
    version: REACT_SCRIPTS_LIBRARY_STUDY_VERSION,
    format: 'v17',
    archiveSuffix: '.study.v17.json',
    metadataSuffix: '.study.meta.v17.json',
  },
  {
    version: VITE_LIBRARY_STUDY_VERSION,
    format: 'v16',
    archiveSuffix: '.study.v16.json',
    metadataSuffix: '.study.meta.v16.json',
  },
  {
    version: EXPO_WEB_STUDY_VERSION,
    format: 'v15',
    archiveSuffix: '.study.v15.json',
    metadataSuffix: '.study.meta.v15.json',
  },
  {
    version: API_ROUTE_STUDY_VERSION,
    format: 'v14',
    archiveSuffix: '.study.v14.json',
    metadataSuffix: '.study.meta.v14.json',
  },
  {
    version: ROUTE_HANDLER_STUDY_VERSION,
    format: 'v13',
    archiveSuffix: '.study.v13.json',
    metadataSuffix: '.study.meta.v13.json',
  },
  {
    version: MODULE_EVALUATION_STUDY_VERSION,
    format: 'v12',
    archiveSuffix: '.study.v12.json',
    metadataSuffix: '.study.meta.v12.json',
  },
  {
    version: REACT_SCRIPTS_STUDY_VERSION,
    format: 'v11',
    archiveSuffix: '.study.v11.json',
    metadataSuffix: '.study.meta.v11.json',
  },
  {
    version: VITE_PACKAGE_ROOT_STUDY_VERSION,
    format: 'v10',
    archiveSuffix: '.study.v10.json',
    metadataSuffix: '.study.meta.v10.json',
  },
  {
    version: PACKAGE_ROOT_STUDY_VERSION,
    format: 'v9',
    archiveSuffix: '.study.v9.json',
    metadataSuffix: '.study.meta.v9.json',
  },
  {
    version: SERVER_RENDER_STUDY_VERSION,
    format: 'v8',
    archiveSuffix: '.study.v8.json',
    metadataSuffix: '.study.meta.v8.json',
  },
  {
    version: OPERATIONS_STUDY_VERSION,
    format: 'v7',
    archiveSuffix: '.study.v7.json',
    metadataSuffix: '.study.meta.v7.json',
  },
  {
    version: RECORDED_LOCATION_STUDY_VERSION,
    format: 'v6',
    archiveSuffix: '.study.v6.json',
    metadataSuffix: '.study.meta.v6.json',
  },
  {
    version: VITE_STUDY_VERSION,
    format: 'v5',
    archiveSuffix: '.study.v5.json',
    metadataSuffix: '.study.meta.v5.json',
  },
  {
    version: CROSS_RUNTIME_STUDY_VERSION,
    format: 'v4',
    archiveSuffix: '.study.v4.json',
    metadataSuffix: '.study.meta.v4.json',
  },
  {
    version: CONFIGURED_STUDY_VERSION,
    format: 'v3',
    archiveSuffix: CONFIGURED_STUDY_SUFFIX,
    metadataSuffix: CONFIGURED_STUDY_METADATA_SUFFIX,
  },
  {
    version: LEARNING_SCHEMA_VERSION_V2,
    format: 'v2',
    archiveSuffix: STUDY_V2_SUFFIX,
    metadataSuffix: STUDY_METADATA_V2_SUFFIX,
  },
  {
    version: LEARNING_SCHEMA_VERSION,
    format: 'legacy-v1',
    archiveSuffix: '.study.json',
    metadataSuffix: undefined,
  },
] as const
export const CONFIGURED_OBSERVATION_LIMIT = 8
export const CONFIGURED_CAPTURE_PHASES = [
  'before',
  'paused-browser',
  'after',
] as const
export const CROSS_RUNTIME_CAPTURE_PHASES = [
  'before',
  'paused-browser',
  'paused-server',
  'after',
] as const
export const REPOSITORY_CONFIG_LIMIT_BYTES = 65_536
export const REPOSITORY_SELECTOR_LIMIT_CHARS = 512
export const REPOSITORY_CONDITION_LIMIT = 8
export const REPOSITORY_ATTRIBUTE_LIMIT_CHARS = 64
export const REPOSITORY_LITERAL_LIMIT_CHARS = 1_024
export const REPOSITORY_INSPECTION_LIMIT = 10
/** The most unreadable values one node-server `stop` entry lists: one per inspection its declaration allows, so the seal's reasons (each kept uncut) stay inside {@link NODE_SERVER_HISTORY_SEAL_LIMIT_BYTES}. */
export const NODE_SERVER_STOP_UNAVAILABLE_LIMIT = REPOSITORY_INSPECTION_LIMIT
export const REPOSITORY_INSPECTION_TIMEOUT_MS = 1_000
export const REPOSITORY_INSPECTION_PATH_LIMIT_CHARS = 128
export const REPOSITORY_INSPECTION_SEGMENT_LIMIT = 4
export const REPOSITORY_STORAGE_ENTRY_LIMIT = 16
export const REPOSITORY_STORAGE_KEY_LIMIT_CHARS = 128
export const REPOSITORY_STORAGE_VALUE_LIMIT_CHARS = 2_048
export const REPOSITORY_STORAGE_LIMIT_BYTES = 16_384
/** The longest a run may take from its start until it is ready: the project's own server starts, compiles the first page and is checked. It keeps a server that never answers from holding the run; the run is ended, and the refusal names the step it was at. Five minutes, because a development server compiles for minutes without a line of output the first time it serves a large application, so its silence says nothing. */
export const REPOSITORY_SETUP_TIMEOUT_MS = 300_000
/**
 * The longest a run waits for the development server to answer the entry page, or to finish the first bundle, while the server lives ({@link ServerAnswerWait}).
 * That time counts neither as preparation ({@link REPOSITORY_SETUP_TIMEOUT_MS}) nor as the run's own ({@link REPOSITORY_RUN_TIMEOUT_MS}), so a slow compile leaves the learner as long at the stops as a quick one.
 * Why 15 minutes: on a computer busy with other work the first compile of one page went on for more than 280 s and had not ended (2026-12-30). A server that never answers is ended all the same.
 */
export const SERVER_ANSWER_LIMIT_MS = 900_000
/** What the help says of that time, wherever it names the limits of a browser run. */
export const SERVER_ANSWER_HELP = `The time in which the project's development server works on the entry page counts neither as preparation nor as the run's own: a first compile can take minutes. It has a limit of its own, ${SERVER_ANSWER_LIMIT_MS / MS_PER_MINUTE} minutes without an answer from a server that lives, and the failure then names what was waited for and the last line the server printed.`
/** How long a single request for a page of the project's server may stay open. It is no limit of its own: it lies past every limit of the run, so that the run ends the wait and says what it waited for. */
export const SERVER_REQUEST_CEILING_MS =
  2 * SERVER_ANSWER_LIMIT_MS + REPOSITORY_RUN_TIMEOUT_MS
/** The most characters of the last line a project's server printed that a run's failure quotes. */
export const SERVER_LAST_LINE_LIMIT_CHARS = 200
/** The folder that Next makes in the server's working folder when it starts with `CI` set, for a telemetry store that is switched off ({@link noteNextCacheFolder}). */
export const NEXT_TELEMETRY_FOLDER = 'cache'
/** How long {@link readNextRouteManifests} waits, after the readiness GET of the entry path, for the route to appear in Next's route manifests. A cold first compile writes them shortly after it answers; the wait counts against {@link REPOSITORY_SETUP_TIMEOUT_MS}. */
export const NEXT_MANIFEST_POLL_MS = 10_000
/** How often {@link readNextRouteManifests} reads the route manifests again while it waits within {@link NEXT_MANIFEST_POLL_MS}. */
export const NEXT_MANIFEST_POLL_INTERVAL_MS = 250
/** The source extensions Next tries for a page, in its own order: its default `pageExtensions`, taken where the project's own setting is not read ({@link ResolvedNextPackage.pageExtensions}). */
export const NEXT_DEFAULT_PAGE_EXTENSIONS: readonly string[] = [
  'tsx',
  'ts',
  'jsx',
  'js',
]
/** Where Next's webpack server build writes a Pages page's compile and the chunks it requires, relative to the development build's folder ({@link ResolvedNextPackage.buildFolder}): the page's `compiledPath` (`pages/index.js`) and each required chunk id (`vendor-chunks/next`) live under it. */
export const NEXT_SERVER_BUILD_DIRECTORY = 'server'
/** The prefix of the server chunks Next's webpack build splits `node_modules` code into; a tracked workspace source never lives in one, so the Pages server reader ({@link readPagesServerBundle}) does not read them (they are the framework-sized chunks of a page's compile). */
export const NEXT_SERVER_VENDOR_CHUNK_PREFIX = 'vendor-chunks/'
/** How many characters at the end of a server compile {@link serverChunkIdsRequiredBy} searches for the startup call that lists the chunks the compile requires; the call follows every module, so it is at the very end, and its chunk ids stay well inside this bound. */
export const NEXT_SERVER_STARTUP_SCAN_CHARS = 65_536
export const REPOSITORY_PAUSE_HOLD_TIMEOUT_MS = 300_000
/** The longest private observation hold a native Node test trial accepts (`CODEBOOK_NODE_TEST_HOLD_MS`, `CODEBOOK_NODE_TEST_HOLD_AFTER_MS`), so a recording can show the state the trial reached. */
export const NATIVE_TRIAL_HOLD_LIMIT_MS = 60_000
/** Added to {@link ACTIVE_TIMEOUT_MS} for the wait of a `codebook_continue` sent with `answer: "next"`, counted from the acknowledged continuation: a run that ends at its own active deadline is then answered with that end, not with the bound. */
export const CONTINUE_ANSWER_GRACE_MS = 2_000
/** The longest a `codebook_continue` sent with `answer: "next"` may take in total, counted from the call's start. The time the runtime needs before it acknowledges the continuation (arming the next stop, the acknowledgement) is bounded by the runtime's own deadlines and counts against this budget, so the wait after it only gets shorter. Well below the smallest MCP client timeout found for a tool call (120 s idle in Cursor 3.23 and in Codebook's Cursor bridge, {@link CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS}; none in VS Code 1.140). */
export const CONTINUE_ANSWER_CALL_BUDGET_MS = 45_000
/** The longest an answer about a run that is over is held until the run's recording is whole ({@link StudyService.settleEndedHistory}). A seal takes milliseconds, on a busy computer some hundred; behind this bound the answer comes as it is, so a disk that does not answer holds no chat. Together with a read that waited 45 s and the read of the summary (10 s) it stays below the 60 s after which the MCP SDK gives a request up. */
export const ENDED_HISTORY_WAIT_MS = 3_000
/** The longest a `rust-test` or `rust-bin` run may take in all: the longest build, then the time every other run has. */
export const RUST_WHOLE_RUN_TIMEOUT_MS =
  RUST_BUILD_TIMEOUT_MS + REPOSITORY_RUN_TIMEOUT_MS
/** The longest a `swift-test` run may take in all: the longest build of a package, then the time every other run has. */
export const SWIFT_WHOLE_RUN_TIMEOUT_MS =
  SWIFT_PACKAGE_BUILD_TIMEOUT_MS + REPOSITORY_RUN_TIMEOUT_MS
export const REPOSITORY_RESERVED_INSPECTION_ROOTS = [
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'NaN',
  'Infinity',
] as const
export const REPOSITORY_FORBIDDEN_INSPECTION_SEGMENTS = [
  '__proto__',
  'prototype',
  'constructor',
] as const
export const REPOSITORY_CAPTURED_TYPES = [
  'undefined',
  'object',
  'boolean',
  'number',
  'bigint',
  'string',
  'symbol',
  'function',
] as const
export {
  ACTIVE_TIMEOUT_MS,
  RUN_TIMEOUT_MS,
  HOLD_DURATION_MS,
  CONTROL_RESPONSE_LIMIT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
} from './runtimeSupport/constants'
/** The most bytes one served script may have, whichever tool built it. The script is held as text in the extension host, the process every extension of the window shares; a larger one is refused with this number. 32 MiB holds the whole development bundle of a large application, which arrives as one script. */
export const REPOSITORY_JAVASCRIPT_LIMIT_BYTES = 33_554_432
/** The most bytes one webpack chunk of a development build may have. Each module stands twice in it, as code and in its map, so a page that imports an editor or a formatter has 50 MB and more. The file is held as text only while the one module is cut out of it: measured, 100 MB take 0.2 s and 300 MB of memory for that moment, 200 MB twice as much. */
export const REPOSITORY_CHUNK_LIMIT_BYTES = 134_217_728
/** The most bytes a script's source map may have, whichever tool built it. The map is parsed whole in the extension host while a stop is sealed; a larger one is refused with this number. A map of 49 MB took 150 MB of memory while it was read. */
export const REPOSITORY_MAP_LIMIT_BYTES = 67_108_864
/** The most segments one scan of a map reads. A scan runs without a pause in the extension host, so it bounds how long the window can stand still: 4,000,000 segments took 0.7 s, four times as many 2.5 s. Past it the scan answers "not read to the end", and a stop it did not find is refused with this number. */
export const REPOSITORY_MAPPED_POSITION_SEGMENT_LIMIT = 4_000_000
/** The most generated lines one scan of a map begins, for the same reason as {@link REPOSITORY_MAPPED_POSITION_SEGMENT_LIMIT}: a quarter of it, since a generated line holds several segments. */
export const REPOSITORY_MAPPED_POSITION_MAX_GENERATED_LINES = 1_000_000
/** The most characters of a map's `mappings` one scan reads, for the same reason as {@link REPOSITORY_MAPPED_POSITION_SEGMENT_LIMIT}: about eight for each segment. */
export const REPOSITORY_MAPPED_POSITION_MAX_SCANNED_CHARS = 33_554_432
/** The size limits of an application served as one script, for the help of every adapter that seals from such a script (`react-scripts-dev`, `expo-web-dev`); each adds the reason its own refusal names. */
export const SINGLE_BUNDLE_SIZE_LIMIT_NOTE =
  'Cursor reads the script source of the entry bundle through a debugger bridge whose frames are limited to 16 MiB, so a bundle over 16 MiB cannot be read in Cursor and the stops of such an app do not pause there. Codebook itself reads a served entry bundle of up to 32 MiB and its source map of up to 64 MiB, and refuses a larger one'
export const REPOSITORY_BINDING_HINT_EDGE_LINES = 20
export const REPOSITORY_BINDING_HINT_NEAR_LINES = 40
/** Begins the hint of a click target that matched no element; the page's control counts follow when it reported them. */
export const CLICK_TARGET_MISSING_HINT =
  ' The action selector matched no element on the page.'
/** Ends that hint with what the agent can do without seeing the page. */
export const CLICK_TARGET_MISSING_REMEDY_HINT =
  " Read the component's source for the control's tag, id, name or attributes and declare a browser-native CSS selector that matches exactly one element; check entryPath when the page holds no such control."
/** Follows a click target that another element covers: the real control of a drawn check box may lie outside its drawing (one pixel, moved away), so the learner clicks its label. */
export const CLICK_TARGET_OBSCURED_HINT =
  " A click at its middle meets another element. Name the element a person clicks there, such as the control's label, or close what covers it."
/** Appended to every timed-out `text` condition: the comparison rule, which the agent cannot read from the failure reason. Each hint begins with one space because it follows the reason's period. */
export const TEXT_CONDITION_RULE_HINT =
  " A text condition compares the element's whole textContent, trimmed and with whitespace runs collapsed; the texts of child elements are joined without a space (<b>Total</b><i>5</i> reads Total5), and CSS white-space, zero-width spaces and soft hyphens are not applied."
/** Added for a before `text` condition whose element holds the expected text beside other text; a visible condition is enough when only presence matters. */
export const TEXT_BESIDE_OTHER_TEXT_BEFORE_HINT =
  ' Here the element holds the expected text beside other text; use a visible condition, or a selector whose element holds only that text.'
/** Added for an after `text` condition in the same case; the text check is the result proof, so it stays. */
export const TEXT_BESIDE_OTHER_TEXT_AFTER_HINT =
  ' Here the element holds the expected text beside other text; keep the text check and choose a selector whose element holds only that text.'
/** A before `value` attribute condition is checked before `initialInputs` exist. */
export const ATTRIBUTE_VALUE_BEFORE_INPUT_HINT =
  ' Before conditions are checked before initialInputs are inserted; choose a condition observable on the fresh page.'
/** Every other attribute mismatch: the whole value is compared, which fails for one class among several. */
export const ATTRIBUTE_ENTIRE_VALUE_HINT =
  ' An attribute condition compares the entire value; use a CSS class selector to test class membership.'
export const SOURCE_MAP_VLQ_VALUE_MASK = 31
export const SOURCE_MAP_VLQ_CONTINUATION_MASK = 32
export const SOURCE_MAP_VLQ_SHIFT_BITS = 5
export const SOURCE_MAP_VLQ_SIGN_DIVISOR = 2
export const SOURCE_MAP_UNMAPPED_SEGMENT_FIELDS = 1
export const SOURCE_MAP_SOURCE_SEGMENT_FIELDS = 4
export const SOURCE_MAP_NAMED_SEGMENT_FIELDS = 5
/** The most bytes of build files that the search for one stop reads in all, one after the other; none is kept but the module of the stop. A Pages Router run counts its stops together, since it keeps what it read, up to a bound ({@link NEXT_PAGES_KEPT_MODULES_LIMIT_CHARS}). */
export const REPOSITORY_DISCOVERY_LIMIT_BYTES = 536_870_912
/** The most characters of decoded modules that a Pages Router run keeps for its next stop: as many as the largest chunk that is read can hold ({@link REPOSITORY_CHUNK_LIMIT_BYTES}), so that several stops in one chunk read it once. */
export const NEXT_PAGES_KEPT_MODULES_LIMIT_CHARS = 134_217_728
/** After how many characters of decoded modules a run looks whether it was cancelled: some 5 to 20 ms of work. */
export const NEXT_CHUNK_DECODING_TURN_CHARS = 8_388_608
export const REPOSITORY_DISCOVERY_CANDIDATE_LIMIT = 2_048
export const REPOSITORY_DISCOVERY_TIMEOUT_MS = 30_000
/** Bytes in one mebibyte, for help texts that state a byte limit in MiB. */
export const BYTES_PER_MIB = 1_048_576
/** The most bytes of maps and built files one library stop's discovery reads in total ({@link freezeLibraryBuild}); the run's own {@link REPOSITORY_DISCOVERY_LIMIT_BYTES} applies besides. */
export const LIBRARY_BUILD_TOTAL_LIMIT_BYTES = 134_217_728
/** The most directory entries one library stop's discovery lists in the folders the library's build writes ({@link freezeLibraryBuild}). */
export const LIBRARY_BUILD_ENTRY_LIMIT_COUNT = 50_000
/** The most bytes of a library's `package.json` {@link detectLibraryPackage} reads. */
export const LIBRARY_PACKAGE_JSON_LIMIT_BYTES = 1_048_576
export const REPOSITORY_APPLICATION_LOG_LIMIT_BYTES = 262_144
export const REPOSITORY_APPLICATION_EXIT_TIMEOUT_MS = 10_000
/** Next's own development port, used when the dev script declares no port. */
export const DEVELOPMENT_SERVER_DEFAULT_PORT = 3000
export const DEVELOPMENT_SERVER_MAX_PORT = TCP_PORT_MAX
/** Bounds one loopback connect that asks whether something already listens on the project's port; a connect that times out proves nothing (Windows reports a refused loopback connect only after its SYN retries, 1 to 2 s), so the bind probe decides. */
export const DEVELOPMENT_PORT_PROBE_CONNECT_TIMEOUT_MS = 500
/** Bounds the wait for a port that Codebook's own earlier run is still releasing (its owned process group is exiting) before the start is refused as that run's. */
export const DEVELOPMENT_PORT_RELEASE_WAIT_MS = 5_000
/** The pause between two checks while {@link DEVELOPMENT_PORT_RELEASE_WAIT_MS} runs. */
export const DEVELOPMENT_PORT_RELEASE_POLL_MS = 100
/** The lockfiles that make a repository a Bun project: Bun loads the project's `.env` files into the environment of the scripts it runs, so a `next dev` without a port flag may start on a `PORT` from them (F499). Only their existence is checked. */
export const DEVELOPMENT_BUN_LOCKFILES: readonly string[] = [
  'bun.lock',
  'bun.lockb',
]
/** Bounds how many folders the Bun lockfile search climbs from the opened folder while it looks for the Git root (a count): the search stops at the first folder that holds `.git`, and without one inside this bound only the opened folder counts (F514). */
export const DEVELOPMENT_BUN_LOCKFILE_SEARCH_MAX_FOLDERS = 16
/** The file whose presence in the opened folder or the Git root makes a project a Yarn Berry project (Yarn 2 and later), searched like the Bun lockfiles (F515). */
export const DEVELOPMENT_YARN_BERRY_CONFIG = '.yarnrc.yml'
/** The first major version of Yarn that runs scripts in the portable shell (Yarn 2, "Berry"); Yarn 1 runs them with `sh` (F523). */
export const DEVELOPMENT_YARN_BERRY_MIN_MAJOR = 2
/** The first pnpm major that runs a script's `pre<name>` script by default: pnpm 9.0.0 turned `enable-pre-post-scripts` on, pnpm 7 and 8 left it off ({@link readPreScriptRules}). */
export const DEVELOPMENT_PNPM_PRE_SCRIPTS_DEFAULT_MAJOR = 9
/** How much of a `yarn.lock` is read, from its start, for the `__metadata:` key that Yarn 2 and later write below its two comment lines; Yarn 1 never writes it (bytes). */
export const DEVELOPMENT_YARN_LOCKFILE_HEAD_BYTES = 4096
/** The reason the `applicationPortSource` gives when the `dev` script of a Yarn Berry project has a form that Yarn 2+'s portable shell reads differently from `sh` (`export`, which it lacks; a `;;` or a `;` followed by blanks at the end of the line, which it rejects; D75, F515, F519); the quoted statement follows it. */
export const DEVELOPMENT_YARN_SHELL_UNREAD_REASON =
  "Next's default port, taken because Yarn 2 and later runs scripts in its own portable shell, which reads this form differently from sh, so it can mean different things"
/** The `packageManager` prefix of a `package.json` that makes the project a Bun project without a lockfile (F514). */
export const DEVELOPMENT_BUN_PACKAGE_MANAGER_PREFIX = 'bun@'
/** The reason the `applicationPortSource` gives when the `dev` script is unread on Windows because Bun runs it with Bun Shell by default and with `cmd` when `run.shell` is `system` in `bunfig.toml`, so the same text means different things (D75, F509, F514); the quoted statement follows it. */
export const DEVELOPMENT_BUN_SHELL_UNREAD_REASON =
  "Next's default port, taken because on Windows Bun runs scripts with its own shell, or with cmd when run.shell is set to system in bunfig.toml, so the form can mean different things"
/** The `applicationPortSource` when the `dev` script is empty or only blanks (F511). */
export const DEVELOPMENT_EMPTY_SCRIPT_SOURCE =
  "Next's default port, taken because the dev script in package.json is empty"
/** The reason the `applicationPortSource` gives when the `dev` script is unread because Bun loads `.env` files (F499); the quoted statement follows it. */
export const DEVELOPMENT_BUN_ENV_UNREAD_REASON =
  "Next's default port, taken because Bun loads .env files into the dev script's environment and a PORT there can decide the port when no -p/--port flag is given"
/** The reason the `applicationPortSource` gives when the `dev` script has a form whose meaning differs under `cmd`, the shell npm, pnpm and yarn use on Windows (F502, D74); the quoted statement follows it. */
export const DEVELOPMENT_CMD_UNREAD_REASON =
  "Next's default port, taken because npm runs the dev script with cmd on Windows, where this form (single quotes, a PORT= or NAME= prefix, export, env, ;, a PORT variable written in another case, or a program written as a path with /) does not mean what it means in sh"
/** Bounds how deep the `dev` script reader descends (a count, not a duration): every step into another command line grows the same depth, whether it is a quoted `concurrently` command or another script (`npm run x`, `pnpm x`). The `dev` script is depth 0; no step is taken from depth {@link DEVELOPMENT_SCRIPT_NESTING_LIMIT}, so a delegation cycle stops there and the script is reported as unread. */
export const DEVELOPMENT_SCRIPT_NESTING_LIMIT = 2

/** Bounds how many statements one `readDeclaredDevelopmentPort` call reads across every line and delegation of the `dev` script (a count, not a duration). {@link DEVELOPMENT_SCRIPT_NESTING_LIMIT} bounds depth only, so thousands of delegations that each hold thousands of delegations would otherwise run millions of reads on the extension host (F550); a real script holds a handful of statements. */
export const DEVELOPMENT_SCRIPT_STATEMENT_LIMIT = 256

/** The reason the `applicationPortSource` gives when the `dev` script runs more statements than {@link DEVELOPMENT_SCRIPT_STATEMENT_LIMIT} (F550). */
export const DEVELOPMENT_SCRIPT_TOO_LONG_REASON =
  "Next's default port, taken because the dev script runs more statements than Codebook reads"
/** Bounds the part of an unread `dev` script that `applicationPortSource` quotes (code points, not bytes). */
export const DEVELOPMENT_SCRIPT_UNREAD_SEGMENT_MAX_CHARS = 120
/** Bounds a `package.json` script name that `applicationPortSource` quotes (code points). */
export const DEVELOPMENT_SCRIPT_NAME_SHOWN_MAX_CHARS = 40
/** The only characters a `dev` script may hold for the reader to assert a port from it (D72): letters, digits, blanks, `_ . , : / @ % + = -`, quotes, `&` and `;`. Any other character is shell syntax the reader does not model (`|`, `(`, `{`, `$`, a backtick, `<`, `>`, `!`, `#`, a backslash, a line break, a glob), so the script is unread. */
export const DEVELOPMENT_SCRIPT_ALLOWED_CHARACTERS = /^[\w \t.,:/@%+='"&;-]*$/
/** The words of the `dev` script grammar that the quoted unread segment may show (D72 rule 2): launchers, delegations, wrappers and their subcommands. */
export const DEVELOPMENT_SCRIPT_SHOWN_WORDS: ReadonlySet<string> = new Set([
  'next',
  'dev',
  'npx',
  'bunx',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'run',
  'run-script',
  'exec',
  'cross-env',
  'env',
  'concurrently',
  'export',
])
/** The flags the quoted unread segment may show by name (D72 rule 2): Next's `dev` options and the options of the delegation commands. */
export const DEVELOPMENT_SCRIPT_SHOWN_FLAGS: ReadonlySet<string> = new Set([
  '-p',
  '--port',
  '-H',
  '--hostname',
  '--turbo',
  '--turbopack',
  '--webpack',
  '--experimental-https',
  '--experimental-https-key',
  '--experimental-https-cert',
  '--experimental-https-ca',
  '--silent',
  '-s',
  '--if-present',
  '--',
])
/** The flags of `next dev` that take no value, of every Next version. */
export const DEVELOPMENT_SCRIPT_VALUELESS_NEXT_FLAGS: ReadonlySet<string> =
  new Set([
    '--turbo',
    '--turbopack',
    '--webpack',
    '--custom-webpack',
    '--experimental-https',
    '--disable-source-maps',
    '--no-server-fast-refresh',
    '--experimental-next-config-strip-types',
    '--experimental-cpu-prof',
  ])
/** The flags of `next dev` whose value may be left out: a following word that is no flag is the value. */
export const DEVELOPMENT_SCRIPT_OPTIONAL_VALUE_NEXT_FLAGS: ReadonlySet<string> =
  new Set(['--inspect', '--internal-trace'])
/** The names for which `pnpm <name>` and `yarn <name>` (without `run`) are read as a delegation to the script of that name (D76, F510). Each was run with pnpm 12.14.0 and yarn 1.22.22 in a project with a script of that name and ran the script; a name containing `:` is also read (no builtin has one). Every other name is unread: pnpm and yarn have about 60 builtins and aliases that change between versions, and some run a same-named script only in some versions, so a list of builtins to exclude can never be complete. `<manager> run <name>` names the script of any name. */
export const DEVELOPMENT_SCRIPT_PLAIN_DELEGATION_NAMES: ReadonlySet<string> =
  new Set(['dev', 'start', 'serve', 'web', 'app', 'client', 'frontend'])
/** Variables whose assignment before or beside a `next dev` command can change which program runs, what it loads or which port it takes, so the reader does not read past one (D72): the loader and path variables, `NODE_OPTIONS` (preloads), and the `npm_config_*` settings. */
export const DEVELOPMENT_SCRIPT_UNSAFE_ASSIGNMENT_NAME =
  /^(?:NODE_OPTIONS|NODE_PATH|PATH|ENV|SHELLOPTS|IFS|npm_config_.*|LD_.*|DYLD_.*|BASH_.*)$/i
/** The only variables the owned `next dev` inherits from the extension host. */
export const DEVELOPMENT_SERVER_INHERITED_ENVIRONMENT_NAMES = [
  'PATH',
  'HOME',
  'TMPDIR',
  'SHELL',
  'LANG',
  'LC_ALL',
  'PNPM_HOME',
  'USER',
  'LOGNAME',
] as const
/** The loopback names that count as the owned application's origin at its port (D65); the recorded browser opens the first. */
export const OWNED_APPLICATION_LOOPBACK_HOSTS = [
  'localhost',
  '127.0.0.1',
  '[::1]',
] as const
/** The most environment variables a `devServer` or a `node-server` declaration may set. */
export const DEV_SERVER_ENV_LIMIT = 16
/** The longest value of one declared environment variable. */
export const DEV_SERVER_ENV_VALUE_LIMIT_CHARS = 1_024
/** The longest `devServer.command`. */
export const DEV_SERVER_COMMAND_LIMIT_CHARS = 512
/** Bounds how much of a project's package.json is read to find its declared port. */
export const DEVELOPMENT_PORT_SOURCE_LIMIT_BYTES = 1_048_576

/** The `applicationPortSource` when `package.json` is not a regular file (a FIFO, a device, a socket or a folder), which Codebook never opens (F556). */
export const DEVELOPMENT_PACKAGE_NOT_REGULAR_SOURCE =
  "Next's default port, taken because package.json is not a regular file Codebook reads"

/** The `applicationPortSource` when `package.json` is larger than {@link DEVELOPMENT_PORT_SOURCE_LIMIT_BYTES}, so reading it would cut it (F556). */
export const DEVELOPMENT_PACKAGE_TOO_LARGE_SOURCE =
  "Next's default port, taken because package.json is larger than Codebook reads"
export const REPOSITORY_SCRIPT_DIAGNOSTIC_LIMIT = 200
export const REPOSITORY_PAUSE_BREAKPOINT_ID_LIMIT = 8
export const REPOSITORY_PAUSE_BREAKPOINT_ID_LIMIT_CHARS = 512
/** Bounds a pause's script URL in the journal and in a deadline's place sentence; a URL can be of any length, and the saved study's reason holds at most {@link MAX_UI_TEXT_CHARS}. */
export const REPOSITORY_PAUSE_URL_LIMIT_CHARS = 512
/** Bounds a paused frame's function name in the journal. */
export const REPOSITORY_PAUSE_FUNCTION_NAME_LIMIT_CHARS = 256
/** How many pauses away from the expected stop (and how many idle `continued` events) one run journals; past it only their count is kept, so a hook that pauses in a loop cannot use up the journal. */
export const REPOSITORY_ADAPTER_PAUSE_JOURNAL_LIMIT = 100
/** How many `stop.module-parsed`, `stop.instance-sealed` and `stop.instance-refused` entries one run journals, each type up to it; past it only their count is kept, except the first entry of each type for every stop and script address, which is always journaled (the instance's hashes are the evidence). Next's HMR announces every layer's script again after each save, so a long session must not use up the evidence budget. */
export const REPOSITORY_STOP_MODULE_JOURNAL_LIMIT = 100
/** How many entries past {@link REPOSITORY_STOP_MODULE_JOURNAL_LIMIT} one run journals because they are the first of their type, stop and script address (an absolute second cap, a count): addresses that change per rebuild (a chunk id, a layer, a query) would otherwise add one entry per save without a ceiling (F473). Stops and layers of a run are few, so it is not reached in practice; the rest are only counted. */
export const REPOSITORY_STOP_MODULE_FIRST_JOURNAL_BEYOND_LIMIT = 50
/** The longest the run waits for the text of a script that may be another webpack layer's instance of a declared server stop's module (`Debugger.getScriptSource`); past it the instance is refused with that reason, and a pause held in it fails with a sentence naming it. It is shorter than the wait for a stop's own pause, so the sentence is ready when that wait ends. */
export const REPOSITORY_STOP_INSTANCE_READ_MS = 2_000
/** The longest the run classifies a hit of an armed server stop in an `(rsc)` instance, counted from the first of its CDP pause and DAP `stopped` to the answer of the route read (the binding check, one `stackTrace` and one `evaluate`); past it the route counts as unreadable. Measured on the spike: median 60 ms, at most 102 ms warm, 214 ms and 257 ms for the first stops of a cold process. */
export const SERVER_RENDER_CLASSIFICATION_MS = 1_000
/** The longest the run reads the API process's state (`threads`, then one `stackTrace` per thread) when an API stop's not-reached deadline expires, before it ends the API (API 1.44, `details.apiProcess`); past it the state is `unknown` and a late answer is ignored. */
export const API_PROCESS_PROBE_MS = 5_000
/** The longest route string a render hit's route read accepts; a real Next route pattern is far shorter, so a longer answer is unreadable and never journaled. */
export const SERVER_RENDER_ROUTE_MAX_CHARS = 2_048
/** The way out for a stop in the code of a page that an operation leads to, in every refusal that finds it outside the entry page; a chat that starts one run for each page loses the path the learner asked about. */
export const NAME_THE_PAGE_RULE = `When an operation leads to the page that runs this code, keep the path in one run and name that page: page on the stop, with afterOperation 1 or more, in configuration version 3 (API ${SEVERAL_PAGES_API}; codebook://help/repository-browser/operationsSeveralPages).`
/** The longest a run over several pages waits, from an operation on, for a page the application has not answered yet: a development server compiles a page when it is first asked for, which takes a large application far longer than {@link ACTIVE_TIMEOUT_MS} ({@link PageWay.answerRestMs}). */
export const PAGE_ANSWER_LIMIT_MS = 120_000
/** How often a wait looks again whether the application has answered the page ({@link PageWay.answerRestMs}). */
export const PAGE_ANSWER_POLL_MS = 1_000
/**
 * The longest the run waits for what it still judges before it decides without it: at an expired deadline, at the release of stops that were not reached and at a result that was not seen ({@link ConfiguredBrowserRun}).
 * It is longer than each judgement: the two bounds of a page pause ({@link BROWSER_STOP_REGISTRATION_ANSWER_MS} and {@link SERVER_RENDER_CLASSIFICATION_MS} for the place where it stands), the longest pause of the debugger's own ({@link REPOSITORY_ADAPTER_PAUSE_LIMIT_MS}), and the wait for the page's request ({@link ROUTE_HANDLER_REQUEST_WAIT_MS}) with the reads of the seal.
 */
export const PAUSE_JUDGEMENT_LIMIT_MS = 4_000
/** How often the run looks for the pause behind a server `stopped` while the pause has not arrived yet; the two channels of one pause arrive within milliseconds of each other. */
export const SERVER_RENDER_PAUSE_POLL_MS = 5
/** The longest the run holds the judgment of a page pause that names a breakpoint it cannot place while the browser's adapter has yet to answer the registration of a declared server stop's breakpoint (the editor sends it to the page too, and React's copy of the module can pause at it first); past it the pause is judged as it is (Cycle 0136, F2). Shorter than {@link REPOSITORY_ADAPTER_PAUSE_LIMIT_MS}, the bound such a pause in React's copy of a declared stop's module runs against, so the judgment comes before that bound ends the run. */
export const BROWSER_STOP_REGISTRATION_ANSWER_MS = 2_000
/** How often the entry-load phase reads whether the main frame's committed document finished loading while no server-render pause is held. */
export const ENTRY_LOAD_POLL_MS = 100
/** The key of the aggregate operation record a run that declares no operation keeps (entry render only): no input is dispatched for it. */
export const ENTRY_LOAD_OPERATION_KEY = 'entry-load'
/**
 * The constant expression a DAP `evaluate` on the paused top frame runs to read the route Next renders: only one string of the work store, never the request, headers or cookies.
 * Next 15 and later keep the route's URL pattern there (`/plants/[id]`). Next 13 and 14 keep the page file's path in a store of another module (`/(shop)/plants/[id]/page`), which the expression turns into the same form: without the file, the route groups and the slots, which are no part of the URL.
 */
export const SERVER_RENDER_ROUTE_EXPRESSION = [
  '(() => {',
  'let current;',
  "try { current = require('next/dist/server/app-render/work-async-storage.external.js').workAsyncStorage } catch {}",
  'if (current) return current.getStore()?.route;',
  "const pagePath = require('next/dist/client/components/static-generation-async-storage.external.js').staticGenerationAsyncStorage.getStore()?.pagePath;",
  "return pagePath && '/' + pagePath.split('/').slice(1, -1).filter((segment) => !/^(?:\\(.*\\)|@.*)$/.test(segment)).join('/')",
  '})()',
].join(' ')
/**
 * The constant expression a DAP `evaluate` on the paused top frame runs in a Turbopack run to read what Next's stores say of the running code: the kind of the request's store, its phase and the route, and nothing else of them, never the request, its headers or its cookies.
 * It asks through the process's main module, because the paused chunk does not always have a `require` (measured with Next 16.5.3), and by `globalThis`, because it runs in the learner's scope, where a `const process` can stand. {@link turbopackStoreOf} reads the answer.
 */
export const TURBOPACK_STORE_EXPRESSION = [
  '(() => {',
  "const storeOf = (file, name) => globalThis.process.mainModule.require('next/dist/server/app-render/' + file)[name].getStore();",
  'try {',
  "const unit = storeOf('work-unit-async-storage.external.js', 'workUnitAsyncStorage');",
  "const work = storeOf('work-async-storage.external.js', 'workAsyncStorage');",
  "return [unit?.type, unit?.phase, work?.route].map(String).join(' ')",
  '} catch { return undefined }',
  '})()',
].join(' ')
/** How a request that Codebook itself sends to the application names its sender (`user-agent`): as Node's own requests do, with Codebook's name behind it. What the server runs for such a request is told by it from what it runs for the page. */
export const OWN_REQUEST_AGENT = 'node (Codebook)'
/**
 * The constant expression a DAP `evaluate` on the paused top frame runs to read whose request Next answers. The server compares the sender's name with {@link OWN_REQUEST_AGENT} and answers one of three words; no header's text and no cookie leaves it. {@link requestSenderOf} reads the answer.
 * Next 15 and later keep the request in the store of the running work, Next 13 and 14 in one of its own. The headers of a Server Action's request are left alone: before Next 16.5.3 the first look at them takes the marks of a client navigation out, which Next reads again once the action has redirected. Codebook sends no such request, so the answer is known without them.
 */
export const REQUEST_SENDER_EXPRESSION = [
  '(() => {',
  "const storeOf = (file, name) => { try { return globalThis.process.mainModule.require('next/dist/' + file)[name].getStore() } catch { return undefined } };",
  "const action = storeOf('server/app-render/action-async-storage.external.js', 'actionAsyncStorage') ?? storeOf('client/components/action-async-storage.external.js', 'actionAsyncStorage');",
  "if (action?.isAction) return 'other';",
  'try {',
  "const store = storeOf('server/app-render/work-unit-async-storage.external.js', 'workUnitAsyncStorage') ?? storeOf('client/components/request-async-storage.external.js', 'requestAsyncStorage');",
  "if (typeof store?.headers?.get !== 'function') return undefined;",
  "const sender = store.headers.get('user-agent');",
  `return sender ? sender === '${OWN_REQUEST_AGENT}' ? 'codebook' : 'other' : 'unnamed'`,
  '} catch { return undefined }',
  '})()',
].join(' ')
/** Next's own scripts, in every package manager's layout. */
export const NEXT_SCRIPT = /[\\/]next[\\/]dist[\\/]/
/** Where the page of a Next application asks for the files of the build. */
export const TURBOPACK_PAGE_ASSETS = '/_next/'
/** The largest script of a Turbopack run that is parsed at a pause. Babel reads about 8 MB in 0.6 s on a loaded Mac, and holds 0.4 GB for it. Next writes a file of megabytes into a script of its own (measured with 16.5.3: tables of 11 and 13 MB), so what is refused here is data, and not the code beside it. */
export const TURBOPACK_SCRIPT_LIMIT_BYTES = 8_388_608
/** The longest a hit of a Turbopack run waits for the script it stands in, its map and Next's store, all together; it leaves the rest of {@link PAUSE_JUDGEMENT_LIMIT_MS} to the page's request. A script that was read before answers at once. */
export const TURBOPACK_PROOF_LIMIT_MS = 2_500
/** The most redirects an operation keeps of its visit; the browser itself gives up after 20 in a row. */
export const OPERATION_REDIRECT_LIMIT = 40
/** The layer in which Next's development server runs the project's proxy or middleware and what it imports. */
export const GUARD_LAYER = 'middleware'
/** How many frames of a pause in the proxy are looked at for the function of Next that called it; it stands one to three above in Next 14 to 16. */
export const GUARD_REQUEST_FRAME_LIMIT = 8
/**
 * The constant expression that reads the request of a proxy or middleware from the function of Next that called it (`params.request`, Next 13 to 16): its address, what its headers say of its kind, and its cookies, whose values the run hides before the pause is shown. Next 14 adds a mark of its own to the address, which is no part of it.
 */
export const GUARD_FRAME_REQUEST_EXPRESSION = [
  '(() => {',
  "const request = typeof params === 'object' && params ? params.request : undefined;",
  "if (typeof request?.url !== 'string') return undefined;",
  'const headers = request.headers ?? {};',
  "return { address: request.url, isPrefetch: headers['next-router-segment-prefetch'] !== undefined || headers.purpose === 'prefetch' || headers['sec-purpose']?.startsWith('prefetch') === true || headers['x-middleware-prefetch'] !== undefined, destination: headers['sec-fetch-dest'], cookies: typeof headers.cookie === 'string' ? headers.cookie : '' }",
  '})()',
].join(' ')
/**
 * The constant expression that asks Next's own store for the request a proxy or middleware serves, where the function that called it is gone (after an `await`, and in a file it imports): the address, which Next 14 does not keep there, what the browser wants the answer for, and the cookies.
 * The store is taken from the modules that the server or, on the Edge runtime, the bundle has loaded already; none is loaded for the question.
 */
export const GUARD_STORE_REQUEST_EXPRESSION = [
  '(() => {',
  'const stores = [];',
  "try { stores.push(require.cache[require.resolve('next/dist/server/app-render/work-unit-async-storage.external.js')]?.exports.workUnitAsyncStorage) } catch {}",
  'try { for (const [name, module] of Object.entries(__webpack_require__.c ?? {})) if (/(?:work-unit|request)-async-storage\\.external\\.js$/.test(name)) stores.push(module.exports?.workUnitAsyncStorage ?? module.exports?.requestAsyncStorage) } catch {}',
  'for (const storage of stores) {',
  'const store = storage?.getStore?.();',
  "if (typeof store?.headers?.get !== 'function') continue;",
  "return { ...(store.url && { address: 'http://localhost' + store.url.pathname + (store.url.search ?? '') }), destination: store.headers.get('sec-fetch-dest') ?? undefined, cookies: store.headers.get('cookie') ?? '' }",
  '}',
  'return undefined',
  '})()',
].join(' ')
/** How the address of a fabricated copy begins that React's development server parses of a server module, with the name of what it draws for (`Server`, and `Prerender` or `Cache` with cache components); a hit in one at an armed stop's position is never a stop's pause. */
export const REACT_SERVER_COPY_URL_START = /^about:\/\/React\/[^/]+\//
/**
 * The source map locations the page's debugger of a Next run may resolve (js-debug's `resolveSourceMapLocations`, matched against each map's URL): every map except the development server's `/__nextjs_source-map`, where React's copies of Server Components in the page (`about://React/Server/…`) take theirs.
 * That route is served by the server process a server stop holds, so js-debug waited about 1 s on each new copy and bound server stops' breakpoints in them; the page then paused in those copies and its debugger fell so far behind that a stop's breakpoint retirement never reached the server (Cycle 0136, F2). The page's own modules keep their maps: js-debug resolves `webpack-internal:` modules and inline maps whatever the patterns say.
 */
export const NEXT_BROWSER_SOURCE_MAP_LOCATIONS: readonly string[] = [
  '**',
  '!**/__nextjs_source-map**',
]
/** How many resumed hits (`breakpoint.other-route`, `breakpoint.unattributed-resumed`, `breakpoint.repeat-hit`, `breakpoint.react-copy`) one run journals, each event type up to it; past it only their count is kept. */
export const SERVER_RENDER_RESUMED_HIT_JOURNAL_LIMIT = 100
/** The path tail of Next's compiled Pages renderer under `next dev` with webpack (chosen by the Pages route module's `module.compiled.js`); a frame whose script address ends with it is a renderer frame of a Pages hit. */
export const NEXT_PAGES_RENDERER_SCRIPT_PATH =
  'next/dist/compiled/next-server/pages.runtime.dev.js'
/** How many characters after the location of a renderer frame the traced call may begin ({@link nextPagesDataFunctionCallAt}): V8 places an awaiting frame at the `await` or at the call, a few tokens apart. */
export const NEXT_PAGES_TRACED_AWAIT_WINDOW_CHARS = 64
/** How many characters around the location of a renderer frame are read for the traced call ({@link nextPagesDataFunctionCallAt}): the call is about 150 characters long, minified or not, and one line of the renderer can hold a megabyte. */
export const NEXT_PAGES_TRACED_CALL_CHARS = 512
/** The most `Debugger.getStackTrace` reads one Pages hit spends on async-chain continuations (a `parentId` or a start from `asyncStackTraceId`); past it the chain is incomplete (`continuation-limit`). */
export const PAGES_STACK_TRACE_READ_LIMIT = 4
/** How many hits of one Pages server stop the run resumes (`breakpoint.other-route`, `breakpoint.outside-data-function`, `breakpoint.unattributed-resumed`) before it disarms the stop and ends the run `SERVER_STOP_NOT_REACHED`: a helper that many requests or the page's render call (a formatter in a list) would otherwise pause and resume without end. */
export const PAGES_STOP_RESUMED_HIT_LIMIT = 500
/** The most scripts of the server other than Next's renderer whose text one Pages hit reads among the synchronous frames' scripts the proxy never announced (parsed before the debugger attached), to find the renderer and the addresses of the others; a stack of a data function holds about six distinct scripts. A hit past this bound reads the rest at a later hit (the scripts already read are skipped, so a deep stack advances by this many scripts each time), which is why a renderer behind many other scripts is still found. A read that answered is kept for the run, and {@link PAGES_UNANNOUNCED_SCRIPT_RUN_READ_LIMIT} bounds those; a failed read is made again by a later hit. */
export const PAGES_UNANNOUNCED_SCRIPT_READ_LIMIT = 16
/** The most scripts of the server other than Next's renderer whose text one Pages run keeps read (an answered read each): the ceiling that bounds the whole run's reads however many hits there are, 16 hits' worth of {@link PAGES_UNANNOUNCED_SCRIPT_READ_LIMIT}, far above the scripts the stacks of a run hold (about six per data-function stack), so a renderer is found long before it. Past it a run no longer reads new ones, so a renderer frame among them reads as `no-renderer-frame` and a page module's frame names no page. */
export const PAGES_UNANNOUNCED_SCRIPT_RUN_READ_LIMIT = 256
/** The most outstanding page requests of the browser the run keeps for the Pages page read; a page loads a handful, so a run that sees more has no single page request to name (the oldest are dropped). */
export const PAGES_OUTSTANDING_REQUEST_LIMIT = 64
/** The address prefix of the data requests Next's client sends for a Pages navigation (`/_next/data/<build id>/<route>.json`). */
export const NEXT_DATA_REQUEST_PATH_PREFIX = '/_next/data/'
/** How deep a value-free shape summary ({@link valueShapeSummaryOf}) descends into nested objects and arrays. */
export const VALUE_SHAPE_DEPTH_LIMIT = 3
/** How many properties of one object a shape summary names. */
export const VALUE_SHAPE_KEY_LIMIT = 12
/** The longest property name a shape summary keeps; a longer or not identifier-like name is shown as `?`. */
export const VALUE_SHAPE_KEY_LIMIT_CHARS = 40
/** The longest shape summary; a longer one is cut, so a malformed payload cannot grow the Output line that names it. */
export const VALUE_SHAPE_SUMMARY_LIMIT_CHARS = 300
/** The error a stop's capture reads when the paused page drew no image within {@link CAPTURE_TIMEOUT_MS}: the stop keeps its source and values, and the run goes on and ends partial. It happens at a stop that pauses right after the previous stop's continue, in the same render. */
export const STOP_IMAGE_UNAVAILABLE_TEXT = `The paused page drew no image of this stop within ${CAPTURE_TIMEOUT_MS / 1000} s; the stop keeps its source and values, and the run goes on and ends partial.`

/** The capture state of a server stop whose page drew no image within {@link CAPTURE_TIMEOUT_MS}: the page is not paused then, but Cursor's page has been seen to draw nothing while the server is paused (Cycle 0095, C94-L3). The stop keeps its source and values, and the run goes on and ends partial (decision D3). */
export const SERVER_STOP_IMAGE_UNAVAILABLE_TEXT = `The page drew no image while the server was paused at this stop within ${CAPTURE_TIMEOUT_MS / 1000} s; the stop keeps its source and values, and the run goes on and ends partial.`
/** What a page answers for whether it has drawn anything yet: the names of its paint entries (`first-paint`, `first-contentful-paint`), an empty list before its first paint. Read after a server stop's image timed out (Cycle 0170, Task 11): the page's renderer is not paused then, so it answers at once. */
export const PAGE_PAINT_ENTRIES_EXPRESSION =
  "performance.getEntriesByType('paint').map((entry) => entry.name)"
/** The longest the read of {@link PAGE_PAINT_ENTRIES_EXPRESSION} may take; a read that takes longer counts as unknown, and the stop's image stays failed. */
export const PAGE_PAINT_READ_TIMEOUT_MS = 1_000
/**
 * The longest each read that binds a server stop's paint read to the pause's document may take (`Page.createIsolatedWorld` and `Page.getFrameTree`, before the stop's screenshot and after the paint read); a read that takes longer counts as unknown, and the stop's image stays failed.
 * Why 250 ms: while the server is paused the page's renderer waits on the network and answers these reads in a few milliseconds, and 250 ms leaves room for several of Chrome's 50 ms long tasks; but Chrome holds them while a document navigation waits for its response (Cycle 0158 Task 24), so a stop that pauses before its document commits waits this bound before its screenshot is requested, and the two reads before the screenshot run at once so it waits it only once (Cycle 0170, `/gstack-ship` pass 2: with {@link PAGE_PAINT_READ_TIMEOUT_MS} it waited 1 s).
 */
export const PAGE_DOCUMENT_READ_TIMEOUT_MS = 250
/** The name of the isolated world a server stop's paint read runs in: page code cannot answer there, and the world ends with its document, so the read answers only for the document the world was made in, which the run checks is the main frame's document when the server paused (Cycle 0170, `/gstack-ship` passes 1 and 2). */
export const PAGE_PAINT_WORLD_NAME = 'codebook-paint-read'
/** The capture state of a server stop whose image timed out while the page had drawn nothing yet: the server paused before the browser had any of the requested page to draw, so no image was there to take (Cycle 0170, Task 11). The stop owes no image, so the run is not partial for it. */
export const SERVER_STOP_PAGE_NOT_DRAWN_TEXT =
  'The browser had not drawn the requested page yet: the server paused at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.'

/** The capture state of a pause that happened while Codebook prepared the run, before any page could be drawn (the readiness request, or a warm-up load whose viewport is not attached yet): no image is taken and none is borrowed from a later frame (Cycle 0086, R11). */
export const STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT =
  'The application is not available yet: this pause happened while Codebook prepared the run, before the page could be drawn. The stop keeps its source and values, and no image is taken or borrowed from a later frame.'
/** What the replay says at a stop the run never asked an image of, whose saved image entry is `failed` (a required inspection failed before the request): Codebook's own sentence, not the entry's text, which for a failed inspection is the failure the chat reads ({@link withSavedImageReasons}, Cycle 0171, `/gstack-ship` pass 2, Codex structured P1-2). */
export const STOP_IMAGE_NOT_TAKEN_TEXT = 'No image of this stop was taken.'
/** The capture state of the picture before the first operation when the page did not answer in time (API 1.68): nothing the run says rests on it, so the run goes on. How it ends is not known yet: at most partial. */
export const FIRST_IMAGE_UNAVAILABLE_TEXT = `The page drew no picture before the first operation within ${RUNNING_PAGE_CAPTURE_TIMEOUT_MS / 1000} s, so that moment is not recorded; the run goes on, and its outcome is at most partial.`
/** The capture state of the picture after the last operation when the page did not answer in time (API 1.68). It says nothing of the result: the run takes this picture also when the result conditions did not hold, and what they gave stands in `observed` and `unmetDeclarations`. */
export const RESULT_IMAGE_UNAVAILABLE_TEXT = `The page drew no picture after the last operation within ${RUNNING_PAGE_CAPTURE_TIMEOUT_MS / 1000} s, so that moment is not recorded; Codebook read the result conditions from the page, not from a picture, and the outcome is at most partial.`
/** The capture state of a picture the page drew and the Application pane did not show in time ({@link UnpaintedApplicationError}, API 1.68). */
export const IMAGE_NOT_SHOWN_TEXT = `The page's picture of this moment was taken, but the Application pane showed none within ${CAPTURE_TIMEOUT_MS / 1000} s, so Codebook does not count it as shown; the outcome of the run is at most partial. Keep the editor window and the Application pane visible.`

/**
 * The reason codes a run journals as a `capture.unavailable` entry's `reason` ({@link ConfiguredBrowserRun}'s capture writes exactly these three): a pause while Codebook prepared the run, before any page could be drawn, a server stop whose page had drawn nothing yet, and a picture the Application pane did not show in time. An image the page did not deliver in time journals no reason.
 * Why a closed set: the journal masks a learner's secrets by value, so a secret such as `drawn` turned `page-not-drawn` into `page-not-[masked]`; a code of this set keeps its bytes there ({@link maskJournalDetail}), as it is Codebook's own word and never the learner's (Cycle 0171, `/gstack-ship` fixing cycle 2).
 */
export const CAPTURE_UNAVAILABLE_REASON = {
  applicationNotYetAvailable: 'application-not-yet-available',
  pageNotDrawn: 'page-not-drawn',
  paneNotPainted: 'pane-not-painted',
} as const
/** The reason a saved study's image entry reads while that image is still being captured and its capture has no sentence of its own ({@link captureStudy}'s default for a `pending` image). */
export const IMAGE_CAPTURE_PENDING_TEXT = 'Capturing this observation…'
/** The reason a saved study's image entry reads when its phase has no confirmed image and its capture has no sentence of its own ({@link captureStudy}'s default for a `failed` or `absent` image). */
export const NO_CONFIRMED_IMAGE_TEXT = 'No confirmed image for this phase.'
/** The longest a pause no debugger stop announced may last for its resume to count as the debug adapter's own; the adapter resumes its pauses within milliseconds, and a pause that outlasts the wait for a stop's own pause is taken as announced, so this bound is that wait's bound ({@link CAPTURE_TIMEOUT_MS}) and follows it. */
export const REPOSITORY_ADAPTER_PAUSE_LIMIT_MS = CAPTURE_TIMEOUT_MS
/** The longest a page pause may last in a run that declares no browser stop before the run ends as "Unowned browser stop remained paused": the debug adapter resumes a pause of its own within milliseconds, and nobody else may pause the page of such a run. A pause in the page's stub of a declared server stop's module has {@link REPOSITORY_ADAPTER_PAUSE_LIMIT_MS} instead, because the adapter first reports that pause as a stop, which the run then resumes itself. */
export const REPOSITORY_UNOWNED_PAGE_PAUSE_LIMIT_MS = 250
/** The same bound while the participant's stop is accepted and its own pause is still awaited: the held pause may then be the announced one, which the adapter never resumes by itself. */
export const REPOSITORY_ANNOUNCED_PAUSE_RESUME_LIMIT_MS = 1_000
/** Where a participant is paused when its pause has an empty stack, in the sentence a deadline adds for a pause no debugger stop announced. */
export const UNANNOUNCED_PAUSE_UNKNOWN_PLACE = 'an unknown place'
/** Stands in that sentence for the URL of a script the runtime never announced; the generated position follows it. */
export const UNANNOUNCED_PAUSE_UNKNOWN_SCRIPT = 'an unknown script'
export const REPOSITORY_STACK_FRAME_LIMIT = 10
/** Names the bounded wait for an accepted stop's own runtime pause; its timeout text and the test harnesses' substitution of that wait both key on it. */
export const SOURCE_BOUND_PAUSE_WAIT_DESCRIPTION = 'source-bound CDP stop'
/** Names the waits before and after the after capture for every pause the debugger made for itself to be resumed. */
export const ADAPTER_PAUSE_RETIREMENT_WAIT_DESCRIPTION =
  'adapter pause retirement'

export const REPLAY_DEBUG_TYPE = 'codebook-replay'
export const REPLAY_DEBUG_THREAD_ID = 1
export const REPLAY_DEBUG_MAX_FRAMES = 32
export const REPLAY_DEBUG_MAX_SCOPES = 16
/** The reason a snapshot gives for a scope it deliberately did not copy: replay keeps only the stopped frame's local values. The capture writes it and the server stop's presentability check reads it, so a capture that follows the policy is never judged unread. */
export const REPLAY_SCOPE_NOT_CAPTURED_TEXT =
  "This scope was not captured; replay keeps only the stopped frame's local values."
/** What the placeholder source of a caller frame says first: its executed text was never captured, so the replay shows no file text for it (the current checkout is never substituted). */
export const REPLAY_FRAME_TEXT_NOT_RECORDED_TEXT =
  'Not recorded at this moment: the executed text of this frame was not captured.'
/** The name of the synthetic read-only scope that lists a stop's recorded inspections (the values the run declared to inspect) beside the captured scopes, so a value outside them stays readable in the native Variables view. */
export const REPLAY_RECORDED_INSPECTIONS_SCOPE_NAME = 'Recorded inspections'
/** What a recorded inspection reads when only its type was recorded: the value was withheld at capture, never invented here. */
export const REPLAY_RECORDED_INSPECTION_TYPE_ONLY_VALUE =
  'Value not recorded (only its type was recorded)'
/** The Call Stack label beside a caller frame whose location was recorded but whose executed text was not. */
export const REPLAY_FRAME_TEXT_NOT_RECORDED_ORIGIN =
  'Executed text not recorded'
export const REPLAY_DEBUG_MAX_VARIABLES = 2_000
export const REPLAY_DEBUG_MAX_DEPTH = 5
/**
 * What a recorded variable reads in place of children the debugger capture did not read: a function's members and a prototype chain are JavaScript engine internals, not the app's data.
 *
 * Why: reading them one request at a time used the whole {@link REPLAY_DEBUG_CAPTURE_TIMEOUT_MS} at a browser stop (C89-D1).
 * Used by {@link captureReplayDebugSnapshot} as the entry's `unavailable` text, which the replay debugger shows as the entry's `Not recorded` row, and by the repository-browser help.
 */
export const REPLAY_DEBUG_INTERNALS_NOT_RECORDED =
  'Engine internals are not recorded.'
/**
 * Members a JavaScript debugger lists beside an object's own properties whose children are engine internals: the prototype chain, a closure's scopes and a function's location.
 *
 * `[[Entries]]`, `[[Target]]`, `[[Handler]]` and `[[PrimitiveValue]]` hold the app's own values and are not listed.
 * Used by {@link isEngineInternalVariable} and named in the repository-browser help.
 */
export const REPLAY_DEBUG_ENGINE_INTERNAL_NAMES = [
  '[[Prototype]]',
  '__proto__',
  '[[Scopes]]',
  '[[FunctionLocation]]',
] as const
/**
 * The variable types js-debug gives a function or a class: the V8 class name of the function object (`ObjectVariable` reports `className` before the raw `function` type).
 *
 * A raw `function` type is a getter, which js-debug resolves by calling it when it is expanded, so it holds a computed value and is not listed.
 * Used by {@link isEngineInternalVariable}.
 */
export const REPLAY_DEBUG_FUNCTION_TYPES = [
  'Function',
  'AsyncFunction',
  'GeneratorFunction',
  'AsyncGeneratorFunction',
] as const
export const REPLAY_DEBUG_TEXT_LIMIT_CHARS = 4_096
/** What a recorded Rust or Swift value reads when its display is longer than a snapshot text may be: none of it, since a part could hold half a secret. */
export const REPLAY_DEBUG_VALUE_NOT_SHOWN = `[value not shown: longer than ${REPLAY_DEBUG_TEXT_LIMIT_CHARS.toLocaleString('en-US')} characters]`
/** What the debugger capture appends to a text it cut at {@link REPLAY_DEBUG_TEXT_LIMIT_CHARS}. */
export const REPLAY_DEBUG_TRUNCATION_MARKER = '… [truncated]'
export const REPLAY_DEBUG_CAPTURE_TIMEOUT_MS = 5_000
/** Native Call Stack name of the owned historical session; the Study hint names it for learners. */
export const REPLAY_DEBUG_SESSION_NAME = 'Codebook · Recorded learning'
/** What the recorded session's thread and stop description read in Run and Debug while another tab is in front of the recorded application: the moment is recorded and only hidden, so "Not recorded at this moment" would be wrong. The Study pane says the same with the remedy. */
export const REPLAY_COVERED_LABEL =
  'Recorded application is covered by another tab'
/** What the recorded session's thread and stop description read in Run and Debug while a moment with recorded debugger history loads (Cycle 0137, C1-L, D4): the moment is recorded and only loading, so "Not recorded at this moment" would be wrong. */
export const REPLAY_LOADING_LABEL = 'Loading recorded values…'
/** What Run and Debug reads in place of the values of the moment a replay opened at, while its explanation still asks for a guess that these values answer ({@link HeldExplanation.holdsValuesAt}). */
export const REPLAY_VALUES_HELD_LABEL = 'Values wait for your guess'
/** How long a stop change waits for native Run and Debug to read the placeholder that replaces the shown stop inside the running recorded session, before the next stop shows (Cycle 0137, D8). The editor reads it within tens of milliseconds of the `stopped` event (C1-E: Cursor loaded a stop's values 13–51 ms after it); past the bound the session ends as before, so no earlier stop's values can stay on screen. */
export const REPLAY_DEBUG_IN_SESSION_RETIREMENT_MS = 250
/** How long after native Run and Debug read a recorded stop's stack a replay moment still waits for its scopes request before committing without values (Cycle 0137, D8), once Codebook focused the stop explicitly. Call Stack reads the stack at once while a hidden Variables view asks for nothing, so without this bound the first stop of a replay waits the whole {@link REPLAY_DEBUG_INSPECTION_GRACE_MS}. VS Code's Variables view refreshes with no delay after an explicit stack-frame focus (its focus handler passes a zero delay when the focus is explicit), and `workbench.action.debug.focusProcess` focuses explicitly; a visible view therefore asks within tens of milliseconds (C1-E: Cursor loaded values 13–51 ms after `stopped`). */
export const REPLAY_DEBUG_SCOPES_REQUEST_BOUND_MS = 150
/** The scopes bound for a stop whose focus command did not run for the selection (host without the command, stack unread within the grace, another session beside the owned one, or a refused command): the editor only focuses automatically after `stopped`, and VS Code postpones a visible Variables view's refresh by 400 ms after such a non-explicit focus, so a shorter bound would mistake a late visible view for a hidden one (Cycle 0137 review). Stays below {@link REPLAY_DEBUG_INSPECTION_GRACE_MS}. */
export const REPLAY_DEBUG_DEFERRED_SCOPES_REQUEST_BOUND_MS = 450
/** How long a replay moment waits for native Run and Debug to load its recorded values (VS Code defers Variables ~400 ms) before committing without them. */
export const REPLAY_DEBUG_INSPECTION_GRACE_MS = 1_000
/** How long after the historical adapter served a stop's values the reader is told that Run and Debug loaded them. The adapter knows when it answered, not when native Variables drew the rows; a reader that drops its hint in the same instant repaints within a few milliseconds of that view, and the Linux editors under WSLg do not put a frame on the screen that follows another that closely until the window is repainted again (measured 2026-10-04: a change 4 ms after another stayed off the screen, one 30 ms after it was shown), which left the first scope open and empty and the hint in place. 100 ms is not enough: the Variables pane hides its scrollbar 500 ms after it is shown and loads a missed stop 400 ms after, so in Cursor 3.23 a reader told 100 ms later repainted on top of that scrollbar repaint and kept its hint on the screen. */
export const REPLAY_DEBUG_VALUES_PAINT_ALLOWANCE_MS = 150
/** Frames native Call Stack loads for a stop before the learner asks for more (VS Code: the top frame, then 19 more); it focuses the top frame when none of them has source. */
export const REPLAY_DEBUG_NATIVE_STACK_PAGE_FRAMES = 20
/** What one owned replay settle allows for work that has no bound of its own before painting: reading the recording and the recording renderer's handshake. */
export const PRESENTATION_SETTLE_LOCAL_ALLOWANCE_MS = 2_000
/** Ceiling on one owned replay settle, covering the slowest healthy sequence: a pending historical-session startup the retirement waits for, the retirement and the next startup (one capture timeout each), the inspection grace ({@link REPLAY_DEBUG_INSPECTION_GRACE_MS}), the recording load and renderer handshake ({@link PRESENTATION_SETTLE_LOCAL_ALLOWANCE_MS}) and the paint bound ({@link PRESENTATION_READY_TIMEOUT_MS}). A stall before painting still ends here. Only a recording renderer's (re-)handshake that needs more than that allowance can outlast the ceiling: it waits up to {@link ACTIVE_TIMEOUT_MS} (20 s) when the renderer is new or must be revealed again. The settle then retires the pending frame it still owns and reports `PRESENTATION_UNAVAILABLE`, and the confirmed moment stays for the next reveal. */
export const PRESENTATION_SETTLE_CEILING_MS =
  PRESENTATION_READY_TIMEOUT_MS +
  3 * REPLAY_DEBUG_CAPTURE_TIMEOUT_MS +
  REPLAY_DEBUG_INSPECTION_GRACE_MS +
  PRESENTATION_SETTLE_LOCAL_ALLOWANCE_MS
export const NODE_REPLAY_DEBUG_CAPTURE_TIMEOUT_MS = 1_500
/** The limitation a Bun stop's saved replay records instead of the top frame's scope values: Bun reports a function's own variables in the same kind of scope as an enclosing function's, so only declared inspections are saved. */
export const BUN_SCOPES_NOT_SAVED_LIMITATION =
  "A Bun stop's scopes are not saved: Bun reports a function's own variables in the same kind of scope as an enclosing function's, so only the stop's declared inspections are saved."
/** Why a declared stop of an `adapter: "bun-test"` run may never be reached although the test ran: the run's early-exit explanation and `codebook://help/node-test` say it. */
export const BUN_TEST_LOAD_TIME_STOP_TEXT =
  'On Bun, Codebook arms a declared stop once the test file has loaded, so a line that runs only while a file loads (module top level, describe callbacks, bunfig.toml preloads) is never reached: declare a line the test itself runs.'
/** Why a declared stop of an `adapter: "bun-test"` run that paused only outside the cited test (in a `beforeAll` or `afterAll` hook, in the `beforeEach` of a `bunfig.toml` test preload, which Bun runs before the test bootstrap's window opens, or in the work of a timer that the running test did not set, for example) was never reached: the run's early-exit explanation, in place of {@link BUN_TEST_LOAD_TIME_STOP_TEXT}, and `codebook://help/node-test` say it. */
export const BUN_TEST_OUTSIDE_TEST_STOP_TEXT =
  "On Bun, a declared stop counts only while the cited test runs, from the test file's beforeEach hooks to its afterEach hooks, a bunfig.toml test preload's afterEach hooks included and its beforeEach hooks not; this stop paused only outside it (in a beforeAll or afterAll hook of the test file or of a describe, in a beforeEach hook of a bunfig.toml test preload, or in the work of a timer that the running test did not set, for example), so no such pause was kept as the test's observation: declare a line the test itself runs."
/** How long Vitest 3 lets one call from its test worker to its main process take before it fails the run; {@link VITEST_WORKER_CALL_RELEASE_EXPRESSION} finds the timers by this length. */
export const VITEST_WORKER_CALL_DEADLINE_MS = 60_000
/** How long a Bun test's pause at a declared stop waits for the read of the cited test's window ({@link bunTestWindowExpression}); the read takes milliseconds on a paused test, and one that does not answer in time keeps the pause as the stop with the run's stops attributed to no test ({@link unconfirmedBunTestWindowText}). */
export const BUN_TEST_WINDOW_READ_TIMEOUT_MS = 2_000
/** The most tasks (suites and tests) of one Vitest file the paused test's identity check walks to see whether a concurrent test runs alone; a larger file, or a cyclic one, leaves the pause unconfirmed. */
export const VITEST_WINDOW_TASK_LIMIT = 20_000
/** The most characters of the reason a `node-test.test-window-unconfirmed` event keeps in a run's events list: why a pause's read of the cited test's window got no window (no answer in time, a failed read, the test bootstrap's reason for keeping none, or no window in the answer), masked and cut as a run event's text is, as long as a `node-test.debugger-error` message may be. A bootstrap reason longer than this reads as no answer ({@link bunTestWindowOf}), so the test process cannot carry a longer text into the run's withdrawal sentence. */
export const BUN_TEST_WINDOW_REASON_LIMIT_CHARS = 1_024
/** The most characters of the reason a `node-test.final-continue-refused` event keeps in a run's events list: the debugger's words when it refused Codebook's final Continue after the test process had ended, with private roots replaced, masked and cut as a run event's text is, as long as a `node-test.debugger-error` message may be. */
export const NODE_TEST_FINAL_CONTINUE_REASON_LIMIT_CHARS = 1_024
/** Largest file read for the count of the tests Bun entered, which the test bootstrap writes once a `bun test` run's tests ended ({@link readBunTestEntries}): the decimal digits of a whole number, at most 16 for any safe integer, so a larger file reads as no count. */
export const BUN_TEST_ENTRIES_LIMIT_BYTES = 16
export const NODE_REPLAY_DEBUG_MAX_FRAMES = 8
/** How many frames of a stop's stack a node-test run asks the debugger for: those a replay keeps ({@link NODE_REPLAY_DEBUG_MAX_FRAMES}), and three times as many for the frames that {@link withoutBunTestBootstrapFrames} leaves out of a Bun stop's. A chain of timers can show more of those than of the test's own (Bun 1.4.5). */
export const NODE_TEST_STACK_LEVELS = 4 * NODE_REPLAY_DEBUG_MAX_FRAMES
export const NODE_REPLAY_DEBUG_MAX_VARIABLES = 64
export const NODE_REPLAY_DEBUG_MAX_DEPTH = 2
export const REPOSITORY_ENTRY_PATH_LIMIT_CHARS = 2_048
export const REPOSITORY_INPUT_LIMIT = 16

/**
 * The most bytes of an answer an editor's chat is to read whole and at once: `codebook_status`, a profile's start page, each section of a help and each part of the status ({@link foldToFit}).
 * Why this size: a chat that gets a longer tool answer gets a file instead, and searches it with shell commands while the learner waits (5 to 18 of them before each start in ten recorded sessions). VS Code's Local chat does so above 8,192 characters. VS Code's Copilot harness does so above 20,480 bytes, and it counts the text and the structured result of a tool together, which carry the same answer: one that takes more than about 10,000 bytes is already a file there.
 */
export const CHAT_ANSWER_LIMIT_BYTES = 8_192
/** The most entries of one list (missing prerequisites, packages, runs) that `codebook_status` names itself, from the fullest form it tries to the shortest; the rest is counted and stands at the profile's or the member's own address ({@link leanStatusOf}). */
export const STATUS_LIST_LIMITS = [5, 2, 1, 0] as const
/** The longest sentence `codebook_status` repeats of a missing prerequisite or a run's error; of a longer one it gives the first sentence, or where to read it. */
export const STATUS_SENTENCE_LIMIT_CHARS = 200
/** The longest single word of a profile's prerequisites (a router kind, a version, what a search found) that `codebook_status` repeats. */
export const STATUS_WORD_LIMIT_CHARS = 40
/**
 * The most bytes the `content` of one paged evidence read takes as the answer's JSON writes it, where a quote or a backslash takes two ({@link readJsonPage}).
 * Why this size: an editor's chat that gets a longer tool answer writes it to a file and shows its model only where that file is, which costs more calls than a second page. The smallest published limit is 8,192 characters (VS Code's Local chat, `github.copilot.chat.agent.largeToolResultsToDisk.thresholdBytes`); VS Code's Copilot harness allows 20,480 bytes for the text and the structured result together (the Copilot SDK's `largeOutput.maxSizeBytes`), Claude Code 50,000 characters and 25,000 tokens with a warning from 10,000 tokens, and Cursor names no number. The 1,536 bytes left below the smallest hold the page's own fields and the copy of its address in the structured result.
 */
export const RESOURCE_JSON_PAGE_BYTES = 6_656
/** The API from which the first answer of a recorded stop holds its facts and names, and its whole debugger state stands at `debuggerSnapshotUri` ({@link readStopDetail}). */
export const STOP_ANSWER_MINIMUM_API = '1.63'
/** The first API whose browser run goes on without what it declared and did not get; named by the help ({@link operationsHelp}). */
export const UNMET_DECLARATION_MINIMUM_API = '1.68'
/** What the help of every test runner says about a test's own timeout; {@link testStopNotesOf} gives the `timeoutNote` it names. */
export const NODE_TEST_OWN_TIMEOUT_HELP =
  "While Codebook runs a test, the timeout its file gives it is off, so a pause never ends it and a test that hangs ends at the run's limit or by codebook_stop. A stop of such a test carries timeoutNote: tell the learner, and never read a pass as fast enough. It says instead that pauses count when Codebook could not switch the timeout off, with the reason in node-test.own-timeouts-count-pauses among the run's events: tell the learner before you continue, and again beside a result that is a timeout."
/** What API 1.63 changed, said in the server's instructions ({@link createProtocol}) and in the node-test help ({@link readResource}), so a client written for an older API finds the recorded state that left a stop's first answer ({@link readStopDetail}). */
export const STOP_ANSWER_SINCE_API_1_63_HELP = `Since API ${STOP_ANSWER_MINIMUM_API} the first answer of a recorded stop (node-stops/<index> of a node-test run, events/<sequence> of a saved history) holds its facts, the names of its frames and locals, and debuggerSnapshotUri, and no longer debuggerSnapshot: explain the stop from its facts, and read debuggerSnapshotUri, which answers the whole recorded state with its values first, only for a value you need that is not among the facts or is cut short.`
/** How many stack frames (those of the top), locals and limitation sentences the first answer of a stop names: as many as the first form allows, and fewer when its facts need the page ({@link readStopDetail}). The rest is counted beside each list and stands at `debuggerSnapshotUri`. */
export const STOP_ANSWER_LIST_LIMITS = [
  { frames: 8, locals: 40, limitations: 8 },
  { frames: 2, locals: 10, limitations: 2 },
  { frames: 0, locals: 0, limitations: 0 },
] as const
/** The longest name, path or sentence the first answer of a stop repeats from the recorded state; a longer one reads {@link STOP_ANSWER_LONG_TEXT}. It is never cut: a cut would leave the beginning of a learner's secret that the mask no longer recognizes. */
export const STOP_ANSWER_TEXT_LIMIT_CHARS = 320
/** The longest text of a stop's own position (its path, its frame's name, why no test owns it) in the last forms of its first answer, which a stop takes only when nothing else is left to leave out: first as long as any other text, then as long as a hash. An address of Codebook is never replaced. */
export const STOP_ANSWER_POSITION_TEXT_LIMITS_CHARS = [
  STOP_ANSWER_TEXT_LIMIT_CHARS,
  64,
] as const
/** Stands in a stop's first answer for a text longer than {@link STOP_ANSWER_TEXT_LIMIT_CHARS}. */
export const STOP_ANSWER_LONG_TEXT = '(long text: see debuggerSnapshotUri)'
/** Tells a chat, in the first answer of a stop, that this answer is enough and when it is not. */
export const STOP_ANSWER_READING =
  'Explain this stop from its facts: this answer is enough. Read debuggerSnapshotUri only for a value you need that is not among the facts, or that is cut short here ({…} or …).'
/** The same for a stop whose declared facts are together too long for one page. */
export const STOP_ANSWER_LEFT_OUT_READING =
  'Explain this stop from its facts. The facts named in factsLeftOut are too long for this answer: read those you need at debuggerSnapshotUri, where they come first.'
/** The same for a stop whose own names fill the page, so its facts are only counted. */
export const STOP_ANSWER_BOUNDED_READING =
  "This stop's own names are too long for one answer: read its facts at debuggerSnapshotUri, where they come first."
/** Tells a chat, at a stop's `debuggerSnapshotUri`, in which order the whole recorded state comes, so it stops reading at the value it came for. */
export const STOP_SNAPSHOT_READING =
  "This is the stop's whole recorded state. Its values come first (debuggerSnapshot.variables), the executed source text last: once you have the value you came for, read no further page."

/** Google Chrome's executable inside its macOS application bundle; checked when `codebook.chromeExecutable` is unset on macOS. */
export const CHROME_MACOS_EXECUTABLE_PATH =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
/** Chrome and Chromium command names searched on PATH, in this order, when `codebook.chromeExecutable` is unset on Linux (including WSL). */
export const CHROME_LINUX_EXECUTABLE_NAMES = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
] as const
/** How long "no Chrome found on PATH" is given again without a new search; a browser installed in that time is found by the first prerequisite check after it. */
export const CHROME_NOT_FOUND_REUSE_MS = 10_000
/** The directory that holds the profile folder of every managed browser run on macOS and Linux; short and fixed, because Chrome and the debugger resolve the path before they start. Windows uses a folder of the user's own instead ({@link MANAGED_PROFILE_ROOT_UNDER_LOCAL_APP_DATA}, {@link managedProfileRoot}). */
export const MANAGED_PROFILE_ROOT = '/tmp'
/** Where the managed browser profiles lie on Windows, below the user's local application data folder (`%LOCALAPPDATA%`), which is the user's alone by Windows' default rights. */
export const MANAGED_PROFILE_ROOT_UNDER_LOCAL_APP_DATA = [
  'Codebook',
  'browser-profiles',
]
/** The configuration every Git command Codebook runs in the opened folder starts with ({@link RepositorySourceService}, {@link inspectDeepWikiFreshness}): a repository's own config can name an fsmonitor hook (`core.fsmonitor`), a program Git starts for `diff` and `ls-files`, which a folder that a clone did not make (an archive, a copy, a share) may carry; it is switched off. */
export const GIT_CONFIGURATION_IN_OPENED_FOLDER = [
  '-c',
  'core.fsmonitor=false',
] as const
/**
 * Keeps the system's and the learner's Git configuration out of every Git command that reads the opened folder ({@link RepositorySourceService}, {@link runOpenedFolderGit}), so its answer is the same for everybody.
 * `/dev/null` on Windows too: Git for Windows knows this name itself, and refuses the one Node.js gives there (`\\.\nul`, "Invalid argument"), so that no command ran at all.
 */
export const GIT_ENVIRONMENT_WITHOUT_CONFIGURATION = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
} as const
/** What `git ls-files` is asked for to list the files that the repository's own Git attributes call generated, as GitHub reads them: `linguist-generated` or `linguist-generated=true`. Read by {@link RepositorySourceService}; a list of files that Git does not track yet asks {@link generatedByAttributes}. */
export const GIT_GENERATED_FILES = [
  ':(attr:linguist-generated)',
  ':(attr:linguist-generated=true)',
] as const
/** What the name of every managed browser profile folder begins with; the rest is random. */
export const MANAGED_PROFILE_PREFIX = 'codebook-browser-'
/** The file in a managed browser profile folder that names the editor process, the machine and the boot that made it, and, since CX7, the operating-system user it ran as. Only a folder that carries it is ever removed by a later run, and a sweep leaves a folder whose marker names another user, on every system. */
export const MANAGED_PROFILE_OWNER_FILE = 'codebook-owner.json'
/** How many profile folders with an owner marker the start of a managed run judges for ones a killed editor left; more than that wait for a later run. A folder without a readable marker is passed over and is not counted. */
export const MANAGED_PROFILE_SWEEP_LIMIT = 64
/** How long a managed run's close waits for the sweep of abandoned profile folders its launch started; the sweep goes on after it, and the folders it has not judged by then stay for the next sweep. On Windows each judgement can cost a start query of up to {@link PROCESS_START_QUERY_TIMEOUT_MS}, so a root with many leftovers would otherwise hold a close for minutes; the bound lies well inside the 20 s the close gives its other waits. */
export const ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS = 2_000
/** How often the removal walk lists a directory again for entries another program made meanwhile, before it removes the entry that goes last (the owner marker of a profile folder); a directory that still gains entries then keeps that entry, and a later removal tries again. */
export const REMOVAL_RELISTS_BEFORE_LAST_ENTRY = 3
/** How often the removal of a run's own profile folder is tried again while something in it is still busy. */
export const MANAGED_PROFILE_REMOVAL_RETRIES = 3
/** The pause before the first retry of that removal; each further retry waits this much longer. */
export const MANAGED_PROFILE_REMOVAL_RETRY_DELAY_MS = 100
/** How long the one listing of this machine's processes ({@link listProcesses}: `ps`, PowerShell on Windows) may run before it is ended and counts as failed. It lies above a cold start of PowerShell and below the 20 s a managed run waits for its browser's processes, so a listing that hangs ends inside that wait and inside the run's close. */
export const PROCESS_LISTING_TIMEOUT_MS = 10_000
/** The most bytes that listing may print before it is ended and counts as failed. Node.js gives a child 1 MiB unless told otherwise, which some hundred long command lines pass; 64 MiB hold thirty thousand processes with command lines of two thousand bytes each. */
export const PROCESS_LISTING_MAX_BYTES = 64 * 1024 * 1024
/** The pause between two looks for a managed profile's processes on Windows, where each look starts a PowerShell scan of every process (`Get-CimInstance Win32_Process`, hundreds of milliseconds or more): one scan runs at a time and they never follow each other back to back. Other systems keep the runtime's {@link POLL_INTERVAL_MS}, since `ps` answers in milliseconds. */
export const PROCESS_LISTING_POLL_INTERVAL_MS_ON_WINDOWS = 500
/** `vscode.env.remoteName` of a WSL window: the only remote whose extension host owns the workspace files and processes like a local one. */
export const WSL_REMOTE_NAME = 'wsl'
/** How long a replay opened while another window has the desktop focus waits for the Codebook work window to gain focus before answering with the remedy. */
export const RECORDING_WINDOW_FOCUS_WAIT_MS = 10_000
/** How long the status bar's Open replay command waits for its load to end, so that it can show a failed load's reason as a notification: the wait for the window's focus and one owned replay settle. A load still running then is left to finish without a notice. */
export const OPEN_REPLAY_RESULT_WAIT_MS =
  RECORDING_WINDOW_FOCUS_WAIT_MS + PRESENTATION_SETTLE_CEILING_MS
/** How long an open of a run's replay waits for the editor to write what the ended run recorded ({@link openReplayForChat}). With {@link OPEN_REPLAY_RESULT_WAIT_MS} after it the call stays under the 60 s after which an MCP client gives a call up by default. */
export const REPLAY_SAVE_WAIT_MS = 10_000
/** How long the reader waits, after the Learning summary's view was hidden while its document held the keyboard focus, for that document's report that it lost the focus. The report travels from the webview and can arrive after the editor's visibility event: when it comes (the learner opened another view or part), nothing is done; when it does not, the focus is still in the hidden webview and goes to the active editor group. */
export const SUMMARY_FOCUS_RELEASE_WAIT_MS = 300
/** How long after the window's focus event a pointer press in a pane Codebook serves into the editor (a Study pane, the Repository Wiki pane) still counts as the press the learner returned to the pane with. The editor reports the focus and the press of one click a few milliseconds apart, in an order the pane cannot rely on; a press on the pane's background that comes later is the learner's own choice to take the focus off a control. */
export const PANE_RETURN_PRESS_WINDOW_MS = 300
/** A seek less than this far before a recorded stop presents that stop: recorded stops sit at fractional receipt milliseconds (122,822.02), and a driver that rounds down must not land in the gap before it. */
export const PLAYBACK_SEEK_STOP_SNAP_MS = 1

/** Insertion mode identifiers of pinned parse5 8.1.1 (unchanged from 8.1.0); used by {@link readHtmlStartTags} for current select rules and proven absent-end handling. */
export const HTML_PARSER_IN_BODY_MODE = 6
export const HTML_PARSER_IN_TABLE_MODE = 8
export const HTML_PARSER_IN_CAPTION_MODE = 10
export const HTML_PARSER_IN_TABLE_BODY_MODE = 12
export const HTML_PARSER_IN_ROW_MODE = 13
export const HTML_PARSER_IN_CELL_MODE = 14
export const HTML_PARSER_IN_SELECT_MODE = 15
export const HTML_PARSER_IN_SELECT_IN_TABLE_MODE = 16
/** Insertion modes in which a hidden input takes the table rule, which leaves an open select open, instead of the body rule, which closes it; used by {@link readHtmlStartTags}. */
export const HTML_PARSER_HIDDEN_INPUT_TABLE_MODES = new Set([
  HTML_PARSER_IN_TABLE_MODE,
  HTML_PARSER_IN_TABLE_BODY_MODE,
  HTML_PARSER_IN_ROW_MODE,
])
/** Table-section ends for which {@link readHtmlStartTags} checks both the section and the row scope before the pinned parser can close either. */
export const HTML_PARSER_TABLE_SECTION_NAMES = new Set([
  'tbody',
  'tfoot',
  'thead',
])
/** The insertion modes in which {@link readHtmlStartTags} skips an end tag whose name no open element has, each with the table names that mode still acts on then: `</table>` closes an open caption, table section or row even where no table is open, as in a template's content. Each other name either takes the body rules there (through a table mode's "anything else") or is a table name the mode ignores or checks in table scope, which an absent name is not in; the remaining modes keep the parser's rules. */
export const HTML_PARSER_ABSENT_END_MODE_TABLE_NAMES = new Map<
  number,
  ReadonlySet<string>
>([
  [HTML_PARSER_IN_BODY_MODE, new Set()],
  [HTML_PARSER_IN_TABLE_MODE, new Set()],
  [HTML_PARSER_IN_CAPTION_MODE, new Set(['table'])],
  [HTML_PARSER_IN_TABLE_BODY_MODE, new Set(['table'])],
  [HTML_PARSER_IN_ROW_MODE, new Set(['table'])],
  [HTML_PARSER_IN_CELL_MODE, new Set()],
])
/** Ends the body rules act on although no element of their name is open, so {@link readHtmlStartTags} never skips them: `</p>` inserts an empty p and `</br>` a br, and in foreign content each first leaves it. */
export const HTML_PARSER_ABSENT_END_BODY_NAMES = new Set(['br', 'p'])
/** The names of the HTML standard's svg case table (37 names, as Chrome 151 adjusts them) that pinned parse5 8.1.1's table (36, unchanged from 8.1.0) lacks, each with its svg case; {@link readHtmlStartTags} writes a start or end tag of one in svg case in svg content, as parse5 does for the others. */
export const HTML_PARSER_SVG_CASE_NAMES_PARSE5_LACKS = new Map([
  ['fedropshadow', 'feDropShadow'],
])
/** Heading names: the body rules close an open heading of any level at the end of any of them, so {@link readHtmlStartTags} skips an absent one only while no heading is open. */
export const HTML_PARSER_HEADING_NAMES = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
])

/** How long a test history's seal waits before its one retry after a transient file-system failure ({@link TRANSIENT_SEAL_ERROR_CODES}). */
export const SEAL_RETRY_DELAY_MS = 200

/**
 * The file-system error codes that may pass by themselves, so the seal of a test history is tried once more ({@link StudyService.sealNodeHistory}); any other code fails the seal at once.
 * It is {@link TRANSIENT_FILE_ERROR_CODES} without `EIO`: a disk error at the seal can leave a torn write, which waiting 200 ms does not repair, while a descriptor shortage or a busy file passes by itself.
 */
export const TRANSIENT_SEAL_ERROR_CODES: readonly string[] =
  TRANSIENT_FILE_ERROR_CODES.filter((code) => code !== 'EIO')

/** How many listed test histories keep the map of their citable events for the fast path of a changed learning material; the others read their journal again when it changes ({@link NodeTestHistoryStore.summarize}). */
export const NODE_HISTORY_CITABLE_MEMO_LIMIT = 8

/** The most tabs of one editor group a placement refusal report lists ({@link describePlacementRefusal}), in tabs. */
export const REFUSAL_REPORT_GROUP_TABS = 8

/** The longest tab label a placement refusal report shows, in characters. */
export const REFUSAL_REPORT_LABEL_CHARS = 48

/** What a placement refusal report prints as its failed checks when the guard refused with none of the compared parts differing. */
export const REFUSAL_REPORT_UNATTRIBUTED_CHECKS =
  'unattributed (none of the compared parts differ)'

/** The most editor events a {@link PlacementEventLog} keeps and a placement refusal report lists, in events. */
export const REFUSAL_REPORT_EVENTS = 24

/** The most native effects Codebook itself issued (reveals, disposals, editor commands, shown documents) that a {@link PlacementEventLog} keeps for a placement refusal report, in effects. */
export const REFUSAL_REPORT_EFFECTS = 48

/** The most documents Codebook itself showed that the reader keeps to tell its own shown tabs from the learner's, in documents. */
export const SHOWN_DOCUMENTS_KEPT = 32

/** How recent the editor's answer to Codebook's own native effect must be for a placement guard to take the Application's inactive report as the editor's noise, in ms ({@link OWN_EFFECT_ANSWER_WAIT_MS} covers the time before the answer): Cursor 3.27.22 reports the Application inactive moments after Codebook moved panes or focus (native C72-2 ddc14faa: the report came 13 ms after the guard armed, 20 ms before its refusal). A report outside this window of Codebook's own effects may be the learner's click into the chat, which keeps the Application's group named, and stays compared. The bound is empirical: the native record gives tens of milliseconds, the rest is margin. */
export const OWN_EFFECT_NOISE_WINDOW_MS = 1_500

/** How long a placement guard counts a native effect Codebook itself issued (an editor command, a shown document, a reveal with the focus) as not answered yet, in ms: an editor report that comes before the editor answered such an effect may still be that effect's, however late a busy editor sends it, and {@link OWN_EFFECT_NOISE_WINDOW_MS} runs from the answer (Issue 398 Task 21: a handoff reported 1,600 ms after its command was refused while the window ran from the issue). Past this bound an effect with no answer counts no more, so one the editor never answers (a command it never settles, or a reveal with the focus of a pane that never reports itself active; a pane closed meanwhile answers its reveal at once) leaves no allowance open for the learner's later click. The bound is the wait of a presentation for the editor's own reports ({@link PRESENTATION_READY_TIMEOUT_MS}). */
export const OWN_EFFECT_ANSWER_WAIT_MS = PRESENTATION_READY_TIMEOUT_MS

/** How soon after a placement's source took the keyboard (its group's activation, or the show's answer when no change reported one) the editor must name a group of the Study's own panes active for the placement to take that first activation for the editor's echo of the show and not the learner's click, in ms, measured to when the activation arrived ({@link SourceShowEcho}; Cycle 0159, Cycle 0158 Task 26): VS Code 1.145.2 named the Study pane's group active again 8 ms after the source took the keyboard (Cycle 0094 task 12 take, seq 72 to 76). A learner who clicks into a pane this soon after a show they did not start is unlikely; a click 300 ms in stays the learner's. The rest is margin for a busy extension host. */
export const SOURCE_SHOW_ECHO_WINDOW_MS = 250

/** How long a new Application group's preparation waits for the editor's own report that it activated the group, in ms; Cursor sends it after the command that made the group answered (N55-F4, row 650). It ends at the report, or here when the editor sends none. The bound is empirical, not derived: N56 on candidates `5b39b767` and `02acefaa` opened the Study workspace 13 times in Cursor 3.27.12 and the report always arrived within it, with no refusal; a report that arrives later is read by the guards as a change the learner made and refuses the open with a report naming the late activation. */
export const LATE_GROUP_ACTIVATION_WAIT_MS = 150

/** Why the reader did not carry out a choice the Learning summary sent while the Study workspace was closed; completes "The … choice from the Learning summary was not carried out: " in Output › Codebook and "Codebook did not carry out your choice: " in the notice the learner sees. */
export const SUMMARY_CHOICE_DROPPED_REASON_CLOSED =
  'the Study workspace is closed. To continue, run “Codebook: Open Study Workspace”, then make your choice again.'

/** The reason when the choice arrived while the Study workspace was closing. See {@link SUMMARY_CHOICE_DROPPED_REASON_CLOSED}. */
export const SUMMARY_CHOICE_DROPPED_REASON_CLOSING =
  'the Study workspace is closing. When it has closed, run “Codebook: Open Study Workspace”, then make your choice again.'

/** The reason when the reader had left the summary composition (the Study pane stands again). See {@link SUMMARY_CHOICE_DROPPED_REASON_CLOSED}. */
export const SUMMARY_CHOICE_DROPPED_REASON_COMPOSITION_LEFT =
  'the Learning summary is not showing a replay. Open a replay from the Learning Library, then make your choice again.'

/** What the learner's notice for a dropped Learning summary choice starts with, before the reason. */
export const SUMMARY_CHOICE_DROPPED_NOTICE_PREFIX =
  'Codebook did not carry out your choice: '

/** The text that replaces a secret value or a secret-named value in every captured fact, variable, snapshot, output and cause ({@link redactSecretText}). */
export const REDACTION_MASK = '[masked]'

/** Maximum boundary-convergence rescan passes in {@link maskRunSecrets} before redacting the remaining text conservatively so pathological secrets overlapping `[masked]` cannot stall the extension host in quadratic time. */
export const MAX_MASK_RESCAN_PASSES = 8

/** Maximum stale-epoch retries for disk writes guarded by {@link SecretWriteGate} ({@link commitStudyCheckpoint} and explanation persistence). */
export const MAX_SECRET_EPOCH_RETRIES = 8

/** The fewest characters of a credential token an Authorization-shaped string needs ({@link isAuthorizationShape}): a shorter word after `Basic`, `Token` or `Negotiate` reads as prose (`Token expired`, `Basic usage`), not as a credential; a longer plain word (`Basic information`) reads as prose too, unless the token has a digit, a symbol or both letter cases. */
export const AUTHORIZATION_CREDENTIAL_MIN_CHARS = 8

/** The class names the replay capture saves as their class name only, never their members: the cookie and header stores (`RequestCookies`, `ReadonlyRequestCookies`, `ResponseCookies`, `Headers`) and the sockets and responses that hold a request's raw credentials (`Socket`, `TLSSocket`, `ServerResponse`) ({@link isCollapsedClassName}). */
export const COLLAPSED_CLASS_NAMES: ReadonlySet<string> = new Set([
  'RequestCookies',
  'ReadonlyRequestCookies',
  'ResponseCookies',
  'Headers',
  'Socket',
  'TLSSocket',
  'ServerResponse',
])

/** The longest text the credential-shape scanners read in one piece ({@link redactValuePreview}, {@link maskShapedLiterals}): four times {@link REPLAY_DEBUG_TEXT_LIMIT_CHARS}, so every text the capture saves fits whole, and equal to Node's default limit for all request headers together, so no Cookie or Authorization header is longer. The debugger capture saves a longer raw value as its class name and never scans it; a quoted element longer than this is not read, so it is masked whole. */
export const SECRET_SHAPE_SCAN_LIMIT_CHARS = 4 * REPLAY_DEBUG_TEXT_LIMIT_CHARS

/** The longest quoted text the Rust pair rules read as a possible secret name ({@link isQuotedSecretName}): no name is longer, and reading a text by its words costs time that grows with the square of a long capital run, so a summary of many long strings would slow every stop. */
export const SECRET_NAME_SCAN_LIMIT_CHARS = 256

/** The longest class name the capture and the saved-snapshot mask read from the start of a value preview when the debugger reported no type (`Socket {…}`, `Array(4) […]`): a longer identifier-like run is the value's own text, not a class, and the variable is saved as `Object`. */
export const PREVIEW_CLASS_NAME_MAX_CHARS = 64

/** What the run resource shows for a prepared text whose control is not yet resolved; a view state only, never stored or hashed ({@link redactPreparedTexts}). */
export const PREPARED_TEXT_PENDING_MARK = '[pending]'

/** The `autocomplete` tokens that make a control secret besides a password type or a secret name or id ({@link classifySecretControl}, CEO-S21). */
export const SECRET_AUTOCOMPLETE_TOKENS: ReadonlySet<string> = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
])

/** How much page-clock time around a frame's capture the secret frame gate still treats as unsafe, so a frame captured just next to an unsafe interval is not trusted (ms). */
export const SECRET_FRAME_MARGIN_MS = 50

/** How long after a page of the application came back an image can still show the other site: Chrome gives a picture of its stream a time up to 16 ms ahead, and delivers the last ones after the news of the new page (measured on Chrome 159, up to 14 ms). The same time counts before the news that another site stands, which has no request when Chrome restores it (ms). */
export const OTHER_SITE_MARGIN_MS = 50

/** How long the run waits for the page's own news of a pause that the debugger announced: both come over the debugger, and either can be first (ms). */
export const PAGE_NEWS_WAIT_MS = 1_000

/** The addresses of an empty page and of Chrome's own page about an error, which belong to no site and run no script of one; every other address without an origin of its own can be another site's. */
export const PAGE_OF_NO_SITE_PATTERN = /^(?:about|chrome-error):/

/** How much earlier than Codebook hears of an error answer the page may have drawn it: an image from that time that asks for its verdict only after the next document came is withheld too (ms). */
export const ERROR_PAGE_NOTICE_MARGIN_MS = 1_000

/** Why a recording ends before its run: what it may hold is used up. Read by {@link RecordingWriter}. */
export const CAPACITY_REACHED_TEXT =
  'Recording frame capacity reached; verified prefix retained.'

/** How a run names a place on another site, whose address is kept nowhere. */
export const ANOTHER_SITE_PLACE = 'another site'

/** What ends a run whose page came to another site while Chrome tells nothing of the page's requests ({@link PageRequestLog}). Read by {@link ConfiguredBrowserRun}. */
export const OTHER_SITE_UNWATCHED_TEXT =
  "The page went to another site, and Chrome tells nothing of the page's requests in this run, so Codebook cannot follow it there. Start the run again."

/** What ends a run whose page came to a site that stops the debugger by itself. Read by {@link ConfiguredBrowserRun}. */
export const OTHER_SITE_STOPPED_TEXT =
  'The page was on another site, and that site stopped the debugger, so the run cannot go on. Codebook keeps nothing of that site.'

/** The first HTTP status whose HTML answer can be the exception page of the application, of which no picture is kept; {@link LARAVEL_ERROR_VIEW_STATUSES} are left out. */
export const ERROR_PAGE_STATUS_MIN = 400
/**
 * The error statuses that Laravel answers with a view of its own, which prints nothing of the request, so their picture is kept.
 * Source: `Illuminate/Foundation/Exceptions/views/` and `Handler::renderHttpException` of Laravel 9.19 to 13.41. With `APP_DEBUG` on, an `HttpException` of any other status (400, 405, 409, 410, 413, 422) is drawn as the exception page, with the cookies of the learner's session on it.
 * Left out on purpose: 402, whose view 9.19 to 9.45 do not have yet; 500, which every other exception answers with too; and 503. An application can publish views for more statuses; nobody can tell them from the exception page by the status, so their picture is withheld.
 */
export const LARAVEL_ERROR_VIEW_STATUSES: ReadonlySet<number> = new Set([
  401, 403, 404, 419, 429,
])
/** How much of the heading and of the first paragraph of an error page a run tells (characters). */
export const ERROR_PAGE_WORDS_MAX_CHARS = 300
/** Of how many failing addresses a run tells the error page. */
export const ERROR_PAGES_READ_LIMIT = 5
/** How long the browser may take to give the body of an error page, which only names the exception (ms). */
export const ERROR_PAGE_READ_TIMEOUT_MS = 2_000
/** How long the run waits, once the entry page of a Laravel application is committed, for the browser's report of what the application answered. The report comes before the commit; the wait covers a channel that delivers it late. */
export const ENTRY_DOCUMENT_ANSWER_WAIT_MS = 1_000

/** How long cleanup waits for images still queued for the secret frame gate's verdict while the page is alive (ms). */
export const SECRET_FRAME_DRAIN_TIMEOUT_MS = 1_500

/** How long the secret frame gate waits for its in-page observer to answer one verification before it calls the observer unresponsive (ms). */
export const SECRET_FRAME_OBSERVER_TIMEOUT_MS = 2_000

/** The shortest secret value the secret frame observer checks for a copy into visible text; shorter values would match ordinary text (characters). */
export const SECRET_FRAME_VALUE_COPY_MIN_CHARS = 4

/** How many document replacements in a row the secret frame gate follows before it gives up and fails the run. */
export const SECRET_FRAME_MAX_REPLACEMENTS_IN_A_ROW = 5

/** The name of the page-global record of unsafe intervals that the secret frame observer keeps. */
export const SECRET_FRAME_OBSERVER_GLOBAL = '__codebookSecretFrameGate'

/**
 * The fewest milliseconds between two verification requests the secret frame gate sends to the page.
 * Why 100: the screencast delivers at most about 30 images per second, and one verification answers every image captured before it was sent, so ten a second keep an image's wait for its verdict near 100 ms plus one round trip while the page and the evidence journal see 10 requests a second instead of one per image.
 */
export const SECRET_FRAME_MIN_VERIFICATION_INTERVAL_MS = 100

/** How often the secret frame gate journals its counts of verifications, passes, drops and failures (ms); a summary is also written when the run ends. */
export const SECRET_FRAME_SUMMARY_INTERVAL_MS = 5_000

/** The elements that hold another document: the secret frame observer reads the document of a same-origin one and treats one whose document it cannot read (another origin) as unreadable content. */
export const SECRET_FRAME_EMBEDDED_DOCUMENT_SELECTOR =
  'iframe, frame, object, embed, fencedframe'

/** How many cross-origin intervals of replaced documents the secret frame gate keeps, so a late image of an old document is still withheld. */
export const SECRET_FRAME_RETIRED_INTERVALS_MAX = 100

/** How many intervals of each kind (unsafe, cross-origin) one secret frame observer reports; past it, its two oldest cross-origin intervals become one that spans both, so the record stays bounded and loses no drawn time. */
export const SECRET_FRAME_OBSERVER_INTERVALS_MAX = 100

/** The `sourceURL` the run marks the secret frame gate's own page expressions with, so the script journal leaves them out. */
export const SECRET_FRAME_SOURCE_URL = 'codebook-secret-frame-gate'

/** The most characters of an incomplete trailing word, private-key block or line an output redactor holds back; past it the held part is released masked when it holds a secret start or a line that still looks like a credential, and with a short carry otherwise ({@link createOutputRedactor}). 8 KiB. */
export const OUTPUT_REDACTION_HOLD_LIMIT_CHARS = 8_192

/** The characters kept back when an over-long run shows no secret shape is released, so a secret marker cut by the release is still seen whole ({@link createOutputRedactor}). */
export const OUTPUT_REDACTION_CARRY_CHARS = 16

/** The most code units of an unfinished terminal escape sequence kept across a cut (introducer included, so `ESC[` keeps at most 4,094 trailing code units and U+009B or `ESC` keeps at most 4,095); characters between the introducer and that tail are dropped so the held carry stays well below {@link OUTPUT_REDACTION_HOLD_LIMIT_CHARS} ({@link createOutputRedactor}). */
export const OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS = 4_096

/** The longest single word of an unfinished output line that an output redactor holds back from the line's start, indentation included, while it may be the start of an Authorization scheme or a secret cookie name before its `=`, so the rest of its line is judged with it ({@link createOutputRedactor}); a cookie name is shorter than this. */
export const OUTPUT_REDACTION_FIRST_WORD_HOLD_CHARS = 64

/** The characters of a dropped private-key body kept to find an END marker split across chunks ({@link createOutputRedactor}); longer than the longest END marker its bounded label allows (about 106 characters). */
export const OUTPUT_REDACTION_END_MARKER_TAIL_CHARS = 128

/** The maximum non-sequence suffix kept while dropping an oversized token to detect a multi-word credential opener (`Bearer`, `Basic`, `Authorization:`, `Cookie:`, `-----BEGIN`) right before horizontal whitespace ({@link createOutputRedactor}); never emitted. */
export const OUTPUT_REDACTION_TOKEN_DROP_TAIL_CHARS = 32

/** Maximum characters of a single pending `-----BEGIN <label>-----` PEM header line buffered during token drop to distinguish a private-key header from a public certificate ({@link createOutputRedactor}); never emitted. */
export const OUTPUT_REDACTION_BEGIN_HEADER_LIMIT_CHARS = 120

/** How far into a debugger preview value its type name or length prefix is looked for ({@link redactValuePreview}); a longer type name is read as a bare value. */
export const PREVIEW_VALUE_PREFIX_LIMIT_CHARS = 128

/** How much of an oversized private-key block an output redactor drops before it ends the block at the next line break, so a header without an END marker cannot silence the channel ({@link createOutputRedactor}); four times a 4096-bit RSA key's PEM. */
export const OUTPUT_REDACTION_BLOCK_DROP_LIMIT_CHARS = 16_384
/** The stable codes of the reasons a node-server history is partial; each is keyed in the README's troubleshooting table and listed in `captureMissing`. */
export const NODE_SERVER_HISTORY_REASON_CODES = {
  noResponseRequestFailed: 'SERVER_HISTORY_NO_RESPONSE_REQUEST_FAILED',
  noResponseStopped: 'SERVER_HISTORY_NO_RESPONSE_STOPPED',
  noResponseExited: 'SERVER_HISTORY_NO_RESPONSE_EXITED',
  noResponseRunFailed: 'SERVER_HISTORY_NO_RESPONSE_RUN_FAILED',
  requestNotSent: 'SERVER_HISTORY_REQUEST_NOT_SENT',
  stopNotReached: 'SERVER_HISTORY_STOP_NOT_REACHED',
  snapshotMissing: 'SERVER_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'SERVER_HISTORY_SOURCE_UNAVAILABLE',
  valueUnavailable: 'SERVER_HISTORY_VALUE_UNAVAILABLE',
  appendFailed: 'SERVER_HISTORY_APPEND_FAILED',
  sizeLimit: 'SERVER_HISTORY_SIZE_LIMIT',
  captureBudgetExhausted: 'SERVER_HISTORY_CAPTURE_BUDGET_EXHAUSTED',
  outputTruncated: 'SERVER_HISTORY_OUTPUT_TRUNCATED',
} as const
/** The stable codes of the reasons a node-script history is partial; every code in its `captureMissing` is one of these, none is a node-server code. */
export const NODE_SCRIPT_HISTORY_REASON_CODES = {
  endMissing: 'SCRIPT_HISTORY_END_MISSING',
  runStopped: 'SCRIPT_HISTORY_RUN_STOPPED',
  runLimit: 'SCRIPT_HISTORY_RUN_LIMIT',
  exitUnknown: 'SCRIPT_HISTORY_EXIT_UNKNOWN',
  stopNotObserved: 'SCRIPT_HISTORY_STOP_NOT_OBSERVED',
  stopNotReached: 'SCRIPT_HISTORY_STOP_NOT_REACHED',
  snapshotMissing: 'SCRIPT_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'SCRIPT_HISTORY_SOURCE_UNAVAILABLE',
  valueUnavailable: 'SCRIPT_HISTORY_VALUE_UNAVAILABLE',
  appendFailed: 'SCRIPT_HISTORY_APPEND_FAILED',
  sizeLimit: 'SCRIPT_HISTORY_SIZE_LIMIT',
  captureBudgetExhausted: 'SCRIPT_HISTORY_CAPTURE_BUDGET_EXHAUSTED',
  outputTruncated: 'SCRIPT_HISTORY_OUTPUT_TRUNCATED',
} as const
/** The stable codes of the reasons a rust-test history is partial; every code in its `captureMissing` is one of these. `captureBudgetExhausted` is required by the shared code type and cannot occur: a Rust run pauses once per declared stop. */
export const RUST_TEST_HISTORY_REASON_CODES = {
  endMissing: 'RUST_TEST_HISTORY_END_MISSING',
  runStopped: 'RUST_TEST_HISTORY_RUN_STOPPED',
  runFailed: 'RUST_TEST_HISTORY_RUN_FAILED',
  verdictUnverified: 'RUST_TEST_HISTORY_VERDICT_UNVERIFIED',
  targetMissing: 'RUST_TEST_HISTORY_TARGET_MISSING',
  stopNotReached: 'RUST_TEST_HISTORY_STOP_NOT_REACHED',
  snapshotMissing: 'RUST_TEST_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'RUST_TEST_HISTORY_SOURCE_UNAVAILABLE',
  valueUnavailable: 'RUST_TEST_HISTORY_VALUE_UNAVAILABLE',
  appendFailed: 'RUST_TEST_HISTORY_APPEND_FAILED',
  sizeLimit: 'RUST_TEST_HISTORY_SIZE_LIMIT',
  captureBudgetExhausted: 'RUST_TEST_HISTORY_CAPTURE_BUDGET_EXHAUSTED',
  outputTruncated: 'RUST_TEST_HISTORY_OUTPUT_TRUNCATED',
} as const
/** The stable codes of the reasons a rust-bin history is partial; every code in its `captureMissing` is one of these. */
export const RUST_BIN_HISTORY_REASON_CODES = {
  endMissing: 'RUST_BIN_HISTORY_END_MISSING',
  runStopped: 'RUST_BIN_HISTORY_RUN_STOPPED',
  runFailed: 'RUST_BIN_HISTORY_RUN_FAILED',
  targetMissing: 'RUST_BIN_HISTORY_TARGET_MISSING',
  stopNotReached: 'RUST_BIN_HISTORY_STOP_NOT_REACHED',
  snapshotMissing: 'RUST_BIN_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'RUST_BIN_HISTORY_SOURCE_UNAVAILABLE',
  valueUnavailable: 'RUST_BIN_HISTORY_VALUE_UNAVAILABLE',
  appendFailed: 'RUST_BIN_HISTORY_APPEND_FAILED',
  sizeLimit: 'RUST_BIN_HISTORY_SIZE_LIMIT',
  captureBudgetExhausted: 'RUST_BIN_HISTORY_CAPTURE_BUDGET_EXHAUSTED',
  outputTruncated: 'RUST_BIN_HISTORY_OUTPUT_TRUNCATED',
} as const
/** The stable codes of the reasons a swift-test history is partial; every code in its `captureMissing` is one of these. */
export const SWIFT_TEST_HISTORY_REASON_CODES = {
  endMissing: 'SWIFT_TEST_HISTORY_END_MISSING',
  runStopped: 'SWIFT_TEST_HISTORY_RUN_STOPPED',
  runFailed: 'SWIFT_TEST_HISTORY_RUN_FAILED',
  testNotReached: 'SWIFT_TEST_HISTORY_TEST_NOT_REACHED',
  targetMissing: 'SWIFT_TEST_HISTORY_TARGET_MISSING',
  stopNotReached: 'SWIFT_TEST_HISTORY_STOP_NOT_REACHED',
  snapshotMissing: 'SWIFT_TEST_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'SWIFT_TEST_HISTORY_SOURCE_UNAVAILABLE',
  valueUnavailable: 'SWIFT_TEST_HISTORY_VALUE_UNAVAILABLE',
  appendFailed: 'SWIFT_TEST_HISTORY_APPEND_FAILED',
  sizeLimit: 'SWIFT_TEST_HISTORY_SIZE_LIMIT',
  captureBudgetExhausted: 'SWIFT_TEST_HISTORY_CAPTURE_BUDGET_EXHAUSTED',
  outputTruncated: 'SWIFT_TEST_HISTORY_OUTPUT_TRUNCATED',
} as const
/** The reason a saved stop gives for a required inspection that was only not set there; any other one the debugger could not read. {@link capturedStopReasons} words the history's gap from it. */
export const VALUE_NOT_SET_REASON = 'It was not set at this stop.'
/** The stable codes of the reasons a bash-script history is partial; every code in its `captureMissing` is one of these. */
export const BASH_SCRIPT_HISTORY_REASON_CODES = {
  endMissing: 'BASH_SCRIPT_HISTORY_END_MISSING',
  runStopped: 'BASH_SCRIPT_HISTORY_RUN_STOPPED',
  runFailed: 'BASH_SCRIPT_HISTORY_RUN_FAILED',
  targetMissing: 'BASH_SCRIPT_HISTORY_TARGET_MISSING',
  stopNotReached: 'BASH_SCRIPT_HISTORY_STOP_NOT_REACHED',
  snapshotMissing: 'BASH_SCRIPT_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'BASH_SCRIPT_HISTORY_SOURCE_UNAVAILABLE',
  valueUnavailable: 'BASH_SCRIPT_HISTORY_VALUE_UNAVAILABLE',
  appendFailed: 'BASH_SCRIPT_HISTORY_APPEND_FAILED',
  sizeLimit: 'BASH_SCRIPT_HISTORY_SIZE_LIMIT',
  captureBudgetExhausted: 'BASH_SCRIPT_HISTORY_CAPTURE_BUDGET_EXHAUSTED',
  outputTruncated: 'BASH_SCRIPT_HISTORY_OUTPUT_TRUNCATED',
} as const
/** The stable codes of the reasons a php-test history is partial; every code in its `captureMissing` is one of these. */
export const PHP_TEST_HISTORY_REASON_CODES = {
  endMissing: 'PHP_TEST_HISTORY_END_MISSING',
  runStopped: 'PHP_TEST_HISTORY_RUN_STOPPED',
  runFailed: 'PHP_TEST_HISTORY_RUN_FAILED',
  targetMissing: 'PHP_TEST_HISTORY_TARGET_MISSING',
  stopNotReached: 'PHP_TEST_HISTORY_STOP_NOT_REACHED',
  snapshotMissing: 'PHP_TEST_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'PHP_TEST_HISTORY_SOURCE_UNAVAILABLE',
  valueUnavailable: 'PHP_TEST_HISTORY_VALUE_UNAVAILABLE',
  appendFailed: 'PHP_TEST_HISTORY_APPEND_FAILED',
  sizeLimit: 'PHP_TEST_HISTORY_SIZE_LIMIT',
  captureBudgetExhausted: 'PHP_TEST_HISTORY_CAPTURE_BUDGET_EXHAUSTED',
  outputTruncated: 'PHP_TEST_HISTORY_OUTPUT_TRUNCATED',
} as const
/** The profile of a run of the opened repository's unpacked Manifest V3 extension in a browser Codebook owns. */
export const CHROME_EXTENSION_PROFILE = 'chrome-extension'
/** The one action a chrome-extension run offers: perform its next declared click. */
export const EXTENSION_CLICK_ACTION = 'extension-click'
/** The oldest Chrome major version whose CDP `Extensions.loadUnpacked` installs an unpacked extension without a switch. */
export const CHROME_EXTENSION_MIN_VERSION = 149
/** At most this many declared actions (`clicks`) per chrome-extension run; every history format of such a run holds this many. */
export const EXTENSION_CLICK_LIMIT = 8
/** At most this many declared stops per chrome-extension run: as many as a page run's stops. */
export const EXTENSION_STOP_LIMIT = CONFIGURED_OBSERVATION_LIMIT
/** The most stops a chrome-extension history header of formats 1 to 3 holds, the limit of every Codebook that knows no later format; a history with more is written as {@link CHROME_EXTENSION_HISTORY_HEADER_FORMATS}`.general`, which such a Codebook names as newer than itself. */
export const EXTENSION_HISTORY_EARLY_STOP_LIMIT = 4
/** A seeded bookmark tree holds at most this many nodes in total. */
export const EXTENSION_SEED_BOOKMARK_LIMIT = 200
/** A seeded bookmark tree is at most this deep. */
export const EXTENSION_SEED_DEPTH_LIMIT = 6
/** A seeded bookmark title is at most this long. */
export const EXTENSION_SEED_TITLE_LIMIT_CHARS = 256
/** The longest title of the page that Codebook makes behind a popup. */
export const EXTENSION_TAB_TITLE_LIMIT_CHARS = 200
/** The title of the page that Codebook makes behind a popup when the declaration gives none. */
export const EXTENSION_TAB_DEFAULT_TITLE = 'A page'
/** A seeded bookmark url is at most this long. */
export const EXTENSION_SEED_URL_LIMIT_CHARS = 2_048
/** Seeded storage holds at most this many keys. */
export const EXTENSION_SEED_STORAGE_KEY_LIMIT = 50
/** A chrome-extension start asks the learner for at most this many values, one box each. */
export const EXTENSION_SEED_SECRET_LIMIT = 5
/** Seeded storage, and the declared seed calls together, are each at most this large as JSON. */
export const EXTENSION_SEED_STORAGE_LIMIT_BYTES = 65_536
/** A seed declares at most this many `chrome.*` calls: as many as the bookmark nodes it may hold, since each node is one call. */
export const EXTENSION_SEED_CALL_LIMIT = EXTENSION_SEED_BOOKMARK_LIMIT
/** A seed call's `chrome.*` method name is at most this long; Chrome's own names stay under half of it. */
export const EXTENSION_SEED_METHOD_LIMIT_CHARS = 128
/** The most characters of Chrome's own words about a refused seed call that the refusal quotes. */
export const EXTENSION_SEED_REFUSAL_LIMIT_CHARS = 500
/**
 * How long all calls of one seed may take together.
 * Protects a start from a call that never settles (one that waits for a user's answer, for example); past it the start ends with SEED_NOT_APPLIED naming the bound. Chrome answers a local call in milliseconds, so 10 s leaves room for 200 of them on a loaded machine.
 */
export const EXTENSION_SEED_BOUND_MS = 10_000
/** The most entries (files, folders, links) the pre-launch link walk lists before it refuses the extension folder. */
export const EXTENSION_LINK_WALK_ENTRY_LIMIT = 50_000
/** A stop line longer than this marks its file as bundled (DXR9). */
export const EXTENSION_BUNDLED_LINE_LIMIT_CHARS = 1_000
/** How long a surface, popup or worker child may take to appear. */
export const EXTENSION_WAKE_BOUND_MS = 5_000
/** How long `Extensions.triggerAction` may take to open the popup target. */
export const EXTENSION_OPEN_BOUND_MS = 5_000
/** The longest host, with its port, that a saved request of an extension names. */
export const EXTENSION_REQUEST_HOST_LIMIT_CHARS = 260
/** The largest message between js-debug and the browser of an extension run; a script's whole text travels in one, and extensions carry bundles of many megabytes. */
export const EXTENSION_BRIDGE_PAYLOAD_LIMIT_BYTES = 256 * 1024 * 1024
/** How long nothing has to be paused at the opening before the run takes it for ended, while a stop of the opening was not reached yet: a page's first effects come right after it loaded (ms). */
export const EXTENSION_OPENING_QUIET_MS = 500
/** How long a starting service worker waits for js-debug to set its stops, once js-debug has begun; only a debugger that stopped answering takes longer. */
export const EXTENSION_WORKER_SETUP_BOUND_MS = 30_000
/** How often a stop of an extension run is set anew at most when the editor or its debugger moved it off its line. */
export const EXTENSION_STOP_REPLACE_LIMIT = 3
/** How often the extension's action is pressed at most until its popup stays open: while another browser starts beside it, Chrome closes a popup now and then right after it opened. The page it waits on runs none of the extension's code, so another press changes nothing. */
export const EXTENSION_POPUP_PRESS_LIMIT = 3
/** The files of a repository that a browser shows in a tab instead of loading them down; a popup can be opened over any of them. */
export const BROWSER_PAGE_EXTENSIONS: readonly string[] = [
  '.html',
  '.htm',
  '.pdf',
  '.txt',
  '.json',
  '.xml',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
]
/** How long an extension run waits for the rest of an answer whose first line has come: code often reads the whole body before it goes on, but a stream has no end, and the result of the popup must not be missed for one. */
export const EXTENSION_ANSWER_BODY_WAIT_MS = 2_000
/** How long the opening goes on at most, without the time at pauses, for a request of it that has no answer yet while a stop of the opening is left (ms). */
export const EXTENSION_OPENING_BOUND_MS = 10_000
/** How often a run with a server looks whether the extension's requests were answered (ms). */
export const EXTENSION_ANSWER_POLL_MS = 50
/** How long the run waits at most for its page to have loaded, without the time at pauses (ms): a content script needs the loaded page, a popup or an extension page goes on without a picture that does not come. */
export const EXTENSION_DOCUMENT_BOUND_MS = 5_000
/**
 * How long Codebook waits for every service worker of the extension to stop before the debugger attaches.
 * A freshly installed extension's worker can stay listed for more than 3 s while Chrome finishes starting it under load (seen in a full test-suite run on Chrome 156), so the bound leaves room; the wait still ends 500 ms after the worker is gone.
 */
export const EXTENSION_STOP_WORKERS_BOUND_MS = 10_000
/** How long a dispatched click waits for a pause or settled work before it answers `running`. */
export const EXTENSION_CLICK_RETURN_BOUND_MS = 10_000
/** No stop reached for this long after the last click settles the work before the observation. */
export const EXTENSION_OBSERVE_SETTLE_MS = 1_000
/** The observation polls at most this long, counting unpaused time only. */
export const EXTENSION_OBSERVE_BOUND_MS = 5_000
/** Interval between observation reads. */
export const EXTENSION_OBSERVE_POLL_MS = 250
/** Each observation read has its own deadline (ER9). */
export const EXTENSION_OBSERVE_READ_TIMEOUT_MS = 2_000
/** An observation reads at most this many bytes (ER23). */
export const EXTENSION_OBSERVE_READ_LIMIT_BYTES = 65_536
/** An observed JSON value is read at most this deep (ER23). */
export const EXTENSION_OBSERVE_DEPTH_LIMIT = 8
/** At most this many worker or page console events are journaled per run (ER10). */
export const EXTENSION_OUTPUT_EVENT_LIMIT = 200
/** A paused service-worker stop is held at most this long, the bound task 0 measured (ER8). */
export const EXTENSION_WORKER_PAUSE_HOLD_MS = 280_000
/** After SIGTERM, an owned browser gets this long before SIGKILL. */
export const EXTENSION_BROWSER_KILL_GRACE_MS = 5_000
/** A declared chrome-extension click title is 1 to this many characters (DR2). */
export const EXTENSION_CLICK_TITLE_LIMIT_CHARS = 80
/** API permissions that reach outside the run's test profile; a manifest declaring one needs `acknowledgedPermissions` (ER5). */
export const EXTENSION_ACKNOWLEDGED_API_PERMISSIONS = [
  'nativeMessaging',
  'debugger',
  'management',
  'downloads',
  'proxy',
  'privacy',
] as const
/** One `acknowledgedPermissions` entry of a chrome-extension declaration is 1 to this many characters (ER5). */
export const EXTENSION_ACKNOWLEDGED_PERMISSION_LIMIT_CHARS = 256
/** A chrome-extension declaration lists at most this many `acknowledgedPermissions` entries (ER5). */
export const EXTENSION_ACKNOWLEDGED_PERMISSION_LIMIT = 100
/** The root js-debug attach session of a chrome-extension run is named with this prefix and the run id; child sessions are told apart by target type, never by name (SR14). */
export const CHROME_EXTENSION_SESSION_NAME_PREFIX = 'codebook chrome extension '
/** Suffix added to the root session name for the hidden extension-origin helper attach that auto-attaches a service worker on a `content-script` surface. */
export const CHROME_EXTENSION_WORKER_HOST_SESSION_SUFFIX = ' worker-host'
/** Synthetic surface path recorded in the run resource and history header when a `content-script` surface uses Codebook's built-in minimal HTML host page. */
export const CONTENT_SCRIPT_BUILTIN_HOST_PATH = 'built-in-host.html'
/** Every declared extension stop is requested at this column: a stop declares a line only, and the adapter binds the first position of the line. */
export const EXTENSION_STOP_COLUMN = 1
/** How far a drag first goes, so that Chrome (3 px, measured on Chrome 159) and the libraries that listen to the pointer (up to about 10 px) take it for one. */
export const EXTENSION_DRAG_LIFT_PX = 12
/** The moves in which a drag goes {@link EXTENSION_DRAG_LIFT_PX}: a listener that counts its way sees more than one. */
export const EXTENSION_DRAG_LIFT_MOVES = 5
/** The moves in which a drag that the page follows by the pointer goes to its end. */
export const EXTENSION_DRAG_POINTER_MOVES = 12
/** The time between two of these moves: one picture of a display with 60 a second, so the page draws each. */
export const EXTENSION_DRAG_MOVE_INTERVAL_MS = 16
/** How long, without the time at pauses, Chrome may take to hand over the data of a drag that the page began; it came within a few milliseconds of the move in every measured run. */
export const EXTENSION_DRAG_DATA_BOUND_MS = 1_000
/** How often Codebook looks whether the page got the end of a browser's drag, one {@link EXTENSION_DRAG_MOVE_INTERVAL_MS} apart: a third of a second for a page that hides the event. */
export const EXTENSION_DRAG_END_LOOKS = 20
/** Two ends of a drag nearer than this are one place: nothing would move. */
export const EXTENSION_DRAG_SAME_PLACE_PX = 1
/** The longest name of a page's element (`li#tea`) in a sentence for the learner. */
export const EXTENSION_ELEMENT_NAME_LIMIT_CHARS = 80
/** The longest address of a page that the toolbar button opened, in a sentence for the learner. */
export const EXTENSION_OPENED_PAGE_LIMIT_CHARS = 200
/** How many pages that one press of the toolbar button opened are told, one sentence each. */
export const EXTENSION_OPENED_PAGE_NOTE_LIMIT = 3
/** How long, without the time at stops, the run's page may take to come to the front before an action on it. */
export const EXTENSION_BRING_FORWARD_BOUND_MS = 2_000
/** Each CDP request of a click step may run this long in unpaused time before its answer counts as lost (ER14). */
export const EXTENSION_STEP_REQUEST_TIMEOUT_MS = 20_000
/**
 * How long a freshly spawned owned browser may take to publish its `DevToolsActivePort` file.
 * Why 30 s: Chrome's first start after a boot reads its whole install from a cold disk; on fresh Ubuntu CI runners the first launch took 10–13 s and once passed 15 s, while later launches took about 2 s. Puppeteer's default launch timeout is also 30 s.
 */
export const EXTENSION_BROWSER_START_BOUND_MS = 30_000
/** Interval at which the owned launch polls the browser's files and targets. */
export const EXTENSION_BROWSER_POLL_MS = 100
/** While the extension's worker target is not listed, the owned browser sends `ServiceWorker.startWorker` again this often: Chrome answers the command at once and discards whether the worker started, so a dropped start is only seen by the missing target. */
export const EXTENSION_WORKER_START_RESEND_MS = 1_000
/** Each command on the owned browser's CDP connection has this deadline unless the caller names another. */
export const EXTENSION_CDP_COMMAND_TIMEOUT_MS = 10_000
/** The extension's service worker counts as idle once its heap has not changed and no request of it has been open for this long: a worker between two steps of its start (a storage read, a message) goes on within a few milliseconds. */
export const EXTENSION_WORKER_IDLE_QUIET_MS = 500
/**
 * The longest the launch waits for the extension's service worker to become idle: after the install, after a seed, and before the popup opens.
 * It protects the learner's start from a worker that never rests (a timer, a poll, an open stream). When it is crossed the launch goes on, and the popup shows what the worker had done by then. Five seconds is several times what a worker's own start takes and still far below the time the whole preparation has ({@link REPOSITORY_SETUP_TIMEOUT_MS}).
 */
export const EXTENSION_WORKER_IDLE_BOUND_MS = 5_000
/**
 * After the storage host page is closed, the launch waits at most this long for its target to leave the target list before it opens the popup.
 * Why: Chrome 157 dismisses a popup that opens while the host page (the active tab) is still closing, so the popup vanished about 100 ms after it appeared (Cycle 0096 probe: 0 of 3 popups survived without the wait, 3 of 3 with it).
 */
export const EXTENSION_HOST_PAGE_CLOSE_BOUND_MS = 3_000
/** Marks a profile folder whose browser Codebook spawned itself; only such a folder's live browser is stopped by the orphan sweep (ER18). */
export const OWNED_BROWSER_MARKER_FILE = 'codebook-owned-browser'
/** The owned launch treats the extension's workers as stopped after none has been listed for this long; Chrome starts a new extension's worker shortly after `loadUnpacked` answers. */
export const EXTENSION_WORKER_QUIET_MS = 500
/**
 * How long the owned launch waits, before its first stop of the extension's service worker, for the freshly installed worker's version to settle: `activated`, or `redundant` for a worker that cannot install.
 * Why: a `ServiceWorker.stopAllWorkers` that lands while the version is `installing` fails the install for good (the version turns `redundant` and Chrome never tries again), so the run has no worker to start (Cycle 0155 task 2: 7 of 400 runs on GitHub's ubuntu-24.04 runner).
 * Why 10 s: the install took about 100–200 ms on that runner, and under load a new extension's worker has taken more than 3 s to start ({@link EXTENSION_STOP_WORKERS_BOUND_MS}), so the bound leaves wide margin. The wait ends as soon as the version settles; when the bound passes first, the launch ends with `RUNTIME_FAILED` naming the last status Chrome reported for each version, rather than stopping a worker Chrome may still be installing.
 */
export const EXTENSION_WORKER_INSTALL_BOUND_MS = 10_000
/** A command inside an owned-launch poll loop is never sent with less time than this: the last look comes after the last pause, when the loop's bound is spent, and still needs time for a local Chrome to answer it (B6). */
export const EXTENSION_POLL_COMMAND_MIN_TIMEOUT_MS = 1_000
/** One `ServiceWorker.stopAllWorkers` that is not answered in this time is sent again by the stop loop of the owned launch. */
export const EXTENSION_STOP_COMMAND_TIMEOUT_MS = 1_000
/** `<chrome> --version` that prints nothing in this time counts as an unreadable version; no browser session is started to read it. */
export const EXTENSION_CHROME_VERSION_READ_BOUND_MS = 5_000

// Lane D (Application view of a chrome-extension run, Cycle 0061 pt2)
/** Header line 2 of an extension run's Application view in every phase, after the run too (DR1, C1, C2): what is true of the run itself; the recording state follows it (see {@link EXTENSION_VIEW_RECORDING_TEXT}). */
export const EXTENSION_VIEW_PROVENANCE =
  'Operated by chat · Test profile · seeded data'
/** The recording state the Application view's header line 2 ends with (Cycle 0069, D16): while the history records, once it is partial (with the stable code of the first missing part) and when no history started (with its shortened cause). */
export const EXTENSION_VIEW_RECORDING_TEXT = {
  recording: 'Recording for replay',
  partial: 'Recording partial',
  notRecorded: 'Not recorded',
} as const
/** The longest cause the header's `Not recorded · <reason>` keeps; a longer one is cut at a word and ends with an ellipsis. */
export const EXTENSION_VIEW_REASON_LIMIT_CHARS = 80
/** `Page.stopScreencast` on the surface's session, sent when the view ends, is waited for this long; the view is already final without its answer. */
export const EXTENSION_SCREENCAST_STOP_TIMEOUT_MS = 1_000

// Lane E: chrome-extension run lifecycle and observation (Cycle 0061 pt2)
/** The most characters of an observed value the run resource reports before it cuts it and marks it `truncated` (ER23). */
export const EXTENSION_OBSERVED_VALUE_LIMIT_CHARS = 4_096
/** How long the run waits for the surface screenshot it pins at a pause; a paused page may never answer it. */
export const EXTENSION_PIN_CAPTURE_TIMEOUT_MS = 2_000
/** How long a chrome-extension run's stop waits for a preparation step still in flight, from the stop's admission; a step that ignores its abort cannot hold the stop past it. Shares the node-server stop bound ({@link NODE_SERVER_STOP_DEADLINE_MS}). */
export const CHROME_EXTENSION_STOP_DEADLINE_MS = NODE_SERVER_STOP_DEADLINE_MS
/** How many moves in a row of a paused file out of an extension run's Application group may fail before the lease stops trying; a show the editor keeps refusing then leaves the file where it is instead of looping (Cycle 0062 task 2). */
export const PAUSED_SOURCE_MOVE_ATTEMPTS = 2

// Lane F (Cycle 0061 pt2, MCP surface and help)
/**
 * `codebook_start` of a chrome-extension run answers within this time: a preparation still under way answers its `phase`, and the chat reads the run resource until `ready` (CR4).
 * Why 40 s: a preparation may take up to {@link REPOSITORY_SETUP_TIMEOUT_MS}, longer than the smallest MCP client timeout found for a tool call (120 s idle in Cursor, {@link CURSOR_MCP_BRIDGE_REQUEST_TIMEOUT_MS}; Cursor's agent CLI keeps the MCP SDK's fixed 60 s, which progress notifications do not extend), so the start keeps inside the 45 s every waiting tool call keeps ({@link CONTINUE_ANSWER_CALL_BUDGET_MS}), with room for the book read before it.
 */
export const CHROME_EXTENSION_START_ANSWER_MS = 40_000
/** How long a Chrome extension run waits for its editor window to come to the front before it goes on without its Application view: long enough to come back from a look at another window, short enough that a run nobody watches still gets its stops and values. */
export const EXTENSION_VIEW_WINDOW_WAIT_MS = 60_000
/** The oldest Codebook extension version that serves the chrome-extension profile, reported by `codebook_status`. */
export const CHROME_EXTENSION_MINIMUM_EXTENSION_VERSION = '0.2.59'
// The chrome-extension history profile
/** The folder of chrome-extension histories beside `node-tests.v1` and `node-servers.v1`; 0.2.69.0 builds no store for it, so a revert leaves its histories on disk, unlisted and never deleted. */
export const CHROME_EXTENSION_HISTORY_DIRECTORY = 'chrome-extensions.v1'
/** The `formatVersion` of a chrome-extension history header by run kind: `unpacked` popup/page runs keep 1, `wxtBuild` popup/page runs write 2, `contentScript` runs (unpacked or WXT) write 3, `general` (4) holds what those cannot: a `project-build` run, or more than {@link EXTENSION_HISTORY_EARLY_STOP_LIMIT} stops, on any surface; and `operations` (5) adds the operation a stop names, the page behind a popup, what the extension sent and why a stop was missed: every popup or page run since API 1.79, and a `contentScript` run with a stop that names an operation; `server` (6) holds a run with the extension's own server (`apiServer`, API 1.80); `operationEntries` (7) holds any of them, with the run's operations on its timeline and what the controls made of them; and `declaredPageSize` (8) is format 7 with the `viewport` that the run declared. A new run writes 8 when it declares one, else 7. */
export const CHROME_EXTENSION_HISTORY_HEADER_FORMATS = {
  unpacked: 1,
  wxtBuild: 2,
  contentScript: 3,
  general: 4,
  operations: 5,
  server: 6,
  operationEntries: 7,
  declaredPageSize: 8,
} as const
/** The newest `formatVersion` of a chrome-extension history header; a header above it is one of a newer Codebook. */
export const CHROME_EXTENSION_HISTORY_NEWEST_FORMAT =
  CHROME_EXTENSION_HISTORY_HEADER_FORMATS.declaredPageSize
/** The kinds of an operation that a chrome-extension history can name, as the declaration of the run names them. */
export const EXTENSION_HISTORY_OPERATION_KINDS = [
  'click',
  'dblclick',
  'text',
  'choose',
  'press',
  'reload',
  'contextmenu',
  'drag',
  'toolbar',
] as const
/** From which length on a text that an action still has to type is hidden in the titles of the other actions, until its field was looked at. */
export const EXTENSION_PENDING_TEXT_MIN_CHARS = 4

/** From how many characters on a text that an action typed into a field that takes a secret is hidden inside other words and numbers too; a shorter one is hidden as a word of its own. Read by {@link createTypedSecretMask}. */
export const TYPED_SECRET_ANYWHERE_MIN_CHARS = 8
/** The longest title of an operation that a chrome-extension history keeps: a declared title of {@link EXTENSION_CLICK_TITLE_LIMIT_CHARS} can grow where the mask is longer than what it hides. */
export const EXTENSION_HISTORY_OPERATION_TITLE_LIMIT_CHARS = 256
/** The most sentences about what the controls made of a run's operations that its result keeps: far more than {@link EXTENSION_CLICK_LIMIT} operations with their inputs give. */
export const EXTENSION_HISTORY_VALUE_NOTE_LIMIT = 100
/** The `version` of a chrome-extension history's seal, separate from the header format so a header change never rejects existing seals. */
export const CHROME_EXTENSION_HISTORY_SEAL_VERSION = 1
/** The most entries one chrome-extension history holds: every frame the budget admits ({@link MAX_RECORDING_FRAMES}) plus 1,000 for pauses, captures, closes and the result. */
export const EXTENSION_HISTORY_MAX_ENTRIES = 13_100
/** The largest sequence any history profile can hold, for the schemas that profiles share (learning citations across profiles, the saved reader position): the service and the store still check the sequence against the one history, so the node-test and node-server limits keep their own bounds where one profile is parsed alone. */
export const HISTORY_SHARED_MAX_SEQUENCE = Math.max(
  NODE_TEST_HISTORY_MAX_ENTRIES,
  NODE_SERVER_HISTORY_MAX_ENTRIES,
  EXTENSION_HISTORY_MAX_ENTRIES,
)
/** Entries kept free of stream frames, so the closes and the result of a busy surface's run still fit. */
export const EXTENSION_HISTORY_TERMINAL_RESERVE_ENTRIES = 100
/** The room of an extension history that its frames never take: the ends of its pauses and its result, each with up to {@link PAGE_REQUEST_FACT_LIMIT} requests per operation, whose paths can be {@link API_REQUEST_PATH_LIMIT_CHARS} long and stand in the sentence too. */
export const EXTENSION_HISTORY_TERMINAL_RESERVE_BYTES = 655_360
/** Bytes of the frame blobs ({@link MAX_RECORDING_PNG_BYTES}) kept for pinned pause frames: stream frames stop 32 MiB earlier, so a busy surface cannot crowd out stop frames. */
export const EXTENSION_HISTORY_PIN_RESERVE_BYTES = 33_554_432
/** Frames of the frame budget ({@link MAX_RECORDING_FRAMES}) kept for pinned pause frames. */
export const EXTENSION_HISTORY_PIN_RESERVE_FRAMES = 100
/** The largest journal of a chrome-extension history (events, snapshots and sources; frame blobs are apart): as {@link NODE_SERVER_HISTORY_LIMIT_BYTES}. */
export const EXTENSION_HISTORY_JOURNAL_LIMIT_BYTES = 8_388_608
/** The largest seal of a chrome-extension history; it holds every partial reason uncut. */
export const EXTENSION_HISTORY_SEAL_LIMIT_BYTES = 262_144
/** How long a chrome-extension run waits for its history to start before it goes on unrecorded; as {@link NODE_SERVER_HISTORY_START_BOUND_MS}. */
export const EXTENSION_HISTORY_START_BOUND_MS = 2_000
/** How long a chrome-extension history may take to seal before its writer is abandoned (the folder then lists as interrupted). */
export const EXTENSION_HISTORY_SEAL_BOUND_MS = 10_000
/** The folder inside a chrome-extension history that holds its frame blobs, `frames/<sha256>.png`. */
export const EXTENSION_HISTORY_FRAMES_DIRECTORY = 'frames'
/** The context of a Chrome extension that is bound to no document: it runs on while a page is loaded again, and starts anew by itself. */
export const EXTENSION_WORKER_CONTEXT = 'service-worker'
/** How many requests to servers of this computer a chrome-extension run remembers, to say which of them the extension's own server is answering. */
export const EXTENSION_SENT_REQUEST_LIMIT = 1_000
/** The context of a stop in the extension's own server, which Codebook starts beside the test browser (`apiServer`). */
export const EXTENSION_SERVER_CONTEXT = 'api-server'
/** The execution contexts this build reads in a chrome-extension history; an entry naming another one makes the history unavailable. */
export const EXTENSION_HISTORY_KNOWN_CONTEXTS: readonly string[] = [
  'page',
  EXTENSION_WORKER_CONTEXT,
  'content-script',
  EXTENSION_SERVER_CONTEXT,
]
/** The cause of the terminal result a chrome-extension history appends when its run ended before the result was read; the capture evaluation judges a result with this cause as no recorded result. */
export const EXTENSION_HISTORY_RESULT_UNREAD_CAUSE =
  'The run ended before its result was read.'
/** What the run resource and a save answer for a chrome-extension run in which no stop paused and no operation began: its empty history was removed at the seal. */
export const EXTENSION_HISTORY_EMPTY_MESSAGE =
  'No stop paused and no operation was performed, so there is nothing to replay.'
/** What a chat does about such a run, beside {@link EXTENSION_HISTORY_EMPTY_MESSAGE}. */
export const EXTENSION_HISTORY_EMPTY_NEXT =
  'Tell the learner that there is nothing to replay; do not claim a saved replay.'
/** How long a chrome-extension history waits at its end for the frames already queued before it seals; frames still queued then are dropped and the filmstrip reads incomplete. */
export const EXTENSION_HISTORY_DRAIN_TIMEOUT_MS = 2_000
/** The longest context, pause id, URL and path text an entry keeps. */
export const EXTENSION_HISTORY_TEXT_LIMIT_CHARS = 2_048
/** The stable codes of the parts a chrome-extension history can miss; each is listed in `captureMissing`. `formatNewer` and `frameDamaged` are listing and presentation reasons, never in `captureMissing`. */
export const EXTENSION_HISTORY_REASON_CODES = {
  filmstripMissing: 'EXTENSION_HISTORY_FILMSTRIP_MISSING',
  pinnedFrameMissing: 'EXTENSION_HISTORY_PINNED_FRAME_MISSING',
  snapshotMissing: 'EXTENSION_HISTORY_SNAPSHOT_MISSING',
  sourceUnavailable: 'EXTENSION_HISTORY_SOURCE_UNAVAILABLE',
  sizeLimit: 'EXTENSION_HISTORY_SIZE_LIMIT',
  surfaceEnded: 'EXTENSION_HISTORY_SURFACE_ENDED',
  stopNotReached: 'EXTENSION_HISTORY_STOP_NOT_REACHED',
  resultMissing: 'EXTENSION_HISTORY_RESULT_MISSING',
  appendFailed: 'EXTENSION_HISTORY_APPEND_FAILED',
  formatNewer: 'EXTENSION_HISTORY_FORMAT_NEWER',
  frameDamaged: 'EXTENSION_HISTORY_FRAME_DAMAGED',
} as const
/** The most characters an Extension replay shows of one observed value at its result; the run keeps up to {@link EXTENSION_OBSERVED_VALUE_LIMIT_CHARS}. */
export const EXTENSION_REPLAY_OBSERVED_LIMIT_CHARS = 300
/** The most decoded frames an Extension replay keeps in memory; a frame is loaded lazily by its hash and the least recently shown one leaves first. */
export const EXTENSION_REPLAY_FRAME_CACHE_SIZE = 8
/** The folder under the learning directory a removed history's folder is renamed into before it goes to the Trash; no listing or count scans it, so the rename is the removal's one atomic step. */
export const NODE_HISTORY_REMOVAL_DIRECTORY = 'removed-histories.v1'
/** What a listing says of a chrome-extension history one of whose entries names a context this build does not know, and a read of a bash-script history in a newer format. */
export const EXTENSION_HISTORY_FORMAT_NEWER_TEXT =
  'Recorded by a newer Codebook; update Codebook to open it.'

/** What `codebook_explain` answers for a chrome-extension run: its stops are saved in the durable history, read at `chromeExtension.historyUri`, and the explanation is saved through `codebook_explain_node_history`. */
export const CHROME_EXTENSION_EXPLAIN_REDIRECT =
  'Extension stops are saved in their durable history instead: read the history at chromeExtension.historyUri of the run resource (its citableEvents name what a step cites), then save learning through codebook_explain_node_history after codebook_stop.'
/** What `codebook_explain_node_history` answers, with the code `HISTORY_STILL_RECORDING`, for a chrome-extension history whose run has not ended: the fix and what changed. */
export const EXTENSION_HISTORY_STILL_RECORDING_TEXT =
  'The chrome-extension history is still recording, so its learning material cannot be saved yet. Stop the run with codebook_stop, then save.'
/** The error codes after which a chrome-extension run is `failed` or ended and cleaned up; a tool call whose wait ends in one answers with the run's state beside the error (DXR6). */
export const CHROME_EXTENSION_FAILED_STATE_CODES: readonly string[] = [
  'INPUT_PARTIAL',
  'CLICK_OUTCOME_UNKNOWN',
  'DIALOG_UNDECLARED',
  'SOURCE_CHANGED',
  'SERVICE_WORKER_RESTARTED',
  'SERVICE_WORKER_LOST',
  'STOP_NOT_BOUND',
  'SURFACE_LOST',
  'BROWSER_LOST',
  'OBSERVATION_UNAVAILABLE',
  // A debug session that ended, a run or setup time limit and a wrapped error also leave the run failed (DXR6).
  'RUNTIME_FAILED',
]

/** The newest Vite major the `vite-dev` adapter supports (kept as `supportedMajor` for readers of the older readiness field; see {@link VITE_SUPPORTED_MAJORS}). */
export const VITE_SUPPORTED_MAJOR = 8

/** The Vite majors the `vite-dev` adapter supports: each one paused a small app at the declared line with its real values. */
export const VITE_SUPPORTED_MAJORS = [4, 5, 6, 7, 8] as const

/** Why another Vite is refused, as the refusal and the help say it. */
export const VITE_OTHER_MAJORS_REASON =
  'the source maps of Vite 3 and older name a file in a form that Codebook cannot tie to the module the page loaded; a newer major than these has not been tried with Codebook'

/** The first Vite major whose dev server runs server code through environments, which is where Codebook proves the line of a server stop. */
export const VITE_SERVER_STOP_MINIMUM_MAJOR = 6

/** The react-scripts majors the `react-scripts-dev` adapter supports: each one paused a small app at the declared line with its real values. An app on another major is listed but refused. */
export const REACT_SCRIPTS_SUPPORTED_MAJORS = [3, 4, 5] as const

/** Why another react-scripts is refused, as the refusal and the help say it. */
export const REACT_SCRIPTS_OTHER_MAJORS_REASON =
  'react-scripts 2 and older end at their start on a current Node, because their server needs a part that Node has removed; a newer major than these has not been tried with Codebook'

/** The newest react-scripts major that is built on webpack 4. */
export const REACT_SCRIPTS_WEBPACK_4_LAST_MAJOR = 4

/** The Node option webpack 4 needs on Node 17 or later (it hashes with MD4, which OpenSSL 3 refuses); older Node does not know it and refuses it. */
export const REACT_SCRIPTS_OPENSSL_LEGACY_OPTION = '--openssl-legacy-provider'

/** The first Node major that ships OpenSSL 3, so the one that needs {@link REACT_SCRIPTS_OPENSSL_LEGACY_OPTION} for react-scripts 3 and 4. */
export const REACT_SCRIPTS_OPENSSL_MIN_NODE_MAJOR = 17

/** The longest a `react-scripts/package.json` version may be to be published in `codebook_status`: the studied repository chose that text, so a longer one reads as a version that could not be read. */
export const REACT_SCRIPTS_VERSION_MAX_CHARS = 64

/** The longest an `expo/package.json` version may be (the study schema's `expoVersion` limit): the studied repository chose that text, so a longer one reads as a version that could not be read. */
export const EXPO_VERSION_MAX_CHARS = 64

/** The path react-scripts 5 serves its one development bundle at; its source map is the `sourceMappingURL` the bundle names. */
export const REACT_SCRIPTS_BUNDLE_PATH = '/static/js/bundle.js'

/** The most same-origin `<script src>` elements of the entry page a `react-scripts-dev` run reads for sealing (react-scripts 4 serves a runtime and chunks, react-scripts 5 one bundle); a ninth is refused as `too-many-scripts`. */
export const REACT_SCRIPTS_SERVED_SCRIPTS_MAX = 8

/** How long the first-compile wait of a `react-scripts-dev` run pauses between two reads of the entry page, the bundle and its map. */
export const REACT_SCRIPTS_READINESS_POLL_MS = 250

/** How long the start of a `react-scripts-dev` run pauses between two reads of the server's output while it compiles. */
export const REACT_SCRIPTS_OUTPUT_POLL_MS = 100

/** The most characters of a compiler error line a `REACT_SCRIPTS_LAUNCHER_FAILED` refusal quotes. */
export const REACT_SCRIPTS_COMPILER_LINE_MAX_CHARS = 300

/** The most bytes of the entry page a `react-scripts-dev` run reads to find the bundle's address; a larger page is not the app's development page. */
export const REACT_SCRIPTS_ENTRY_LIMIT_BYTES = 1_048_576

/** The most bytes of one `.env` file of a react-scripts app Codebook reads; a larger file (react-scripts still reads it) is refused before anything starts. */
export const REACT_SCRIPTS_ENV_FILE_LIMIT_BYTES = 65_536

/** The deepest chain of `$NAME` references Codebook follows in one env value; past it (a cycle, which overflows react-scripts' own stack, or a deeper chain) the start is refused, because the value react-scripts inlines is unknown. */
export const REACT_SCRIPTS_ENV_EXPANSION_MAX_DEPTH = 64

/** The most `$NAME` substitutions Codebook makes while settling the `.env` files of one app; past it the start is refused (a chain of doubling references would otherwise take exponential time). */
export const REACT_SCRIPTS_ENV_EXPANSION_MAX_STEPS = 10_000

/** The longest an expanded env value may grow, in characters, before the start is refused. */
export const REACT_SCRIPTS_ENV_VALUE_MAX_CHARS = 1_048_576

/** The most characters the `$NAME` substitutions of one app's `.env` files may copy in total (each substitution rebuilds its value); past it the start is refused, so repeated references to a long value cannot block the extension host. */
export const REACT_SCRIPTS_ENV_EXPANSION_MAX_COPIED_CHARS = 16_777_216

/** The longest the readiness wait of a `static-page` run pauses between two reads of the entry page and its same-origin scripts. */
export const STATIC_PAGE_READINESS_POLL_MS = 100

/** The most bytes of an HTML page or a same-origin script of a `static-page` run Codebook reads for readiness and sealing; a larger file is not a page the run can seal. */
export const STATIC_PAGE_FILE_LIMIT_BYTES = 1_048_576

/** The most characters of page-controlled text (a reference, a file or a library name) a static-page refusal or status line carries; longer text is cut. */
export const STATIC_PAGE_REFUSAL_TEXT_MAX_CHARS = 200

/** The most bytes of a plain page's own scripts that are read, all together, to see whether one needs a bundler or imports the declared library. They are held as text in the extension host; the scripts past it are named as not checked, and the page starts all the same. Reading this much takes less than half a second. */
export const STATIC_PAGE_SCRIPTS_LIMIT_BYTES = 33_554_432

/** The `Cache-Control` value the static page server answers with, so the browser never serves a stale copy of a file the seal read. */
export const STATIC_PAGE_CACHE_CONTROL = 'no-store'

/**
 * The public CDNs that serve npm packages, with what stands before the package's name in an address.
 *
 * Why it exists: a page that takes the declared `library` from one of them gets the packed build instead, so the CDN has to be known by its addresses. `modules` marks a CDN that answers every address as an ES module; `versionFolder` one that writes the version as a folder of its own and leaves out the folder the build lies in.
 */
export const PACKAGE_CDNS: readonly PackageCdn[] = [
  { host: 'unpkg.com', prefix: '/' },
  { host: 'cdn.jsdelivr.net', prefix: '/npm/' },
  { host: 'esm.run', prefix: '/', modules: true },
  { host: 'esm.sh', prefix: '/', modules: true },
  // The addresses of what this CDN built stand below a word of their own.
  { host: 'cdn.skypack.dev', prefix: '/-/', modules: true },
  { host: 'cdn.skypack.dev', prefix: '/pin/', modules: true },
  { host: 'cdn.skypack.dev', prefix: '/', modules: true },
  { host: 'ga.jspm.io', prefix: '/npm:', modules: true },
  { host: 'jspm.dev', prefix: '/npm:', modules: true },
  { host: 'jspm.dev', prefix: '/', modules: true },
  {
    host: 'cdnjs.cloudflare.com',
    prefix: '/ajax/libs/',
    versionFolder: true,
  },
]

/** One entry of {@link PACKAGE_CDNS}. */
export type PackageCdn = Readonly<{
  host: string
  prefix: string
  modules?: true
  versionFolder?: true
}>

/** The most bytes of one packed library file the CDN redirect serves (a larger file is answered as absent); also bounds the map it inlines. */
export const STATIC_PAGE_CDN_FILE_LIMIT_BYTES = 33_554_432

/** The most bytes of the packed library that are read while a library stop looks for the file that holds it, from the files the page names along their relative imports, each file once. The files stay in the extension host's memory; a search that ends here says so instead of "not in the build". */
export const STATIC_PAGE_LIBRARY_READ_LIMIT_BYTES = 134_217_728

/** The most characters read at a place a source map names to find the variable there and the member behind it ({@link mappedIdentifiersOf}); a JavaScript identifier is far shorter. */
export const MAPPED_IDENTIFIER_SCAN_CHARS = 256

/** How long the start of a `react-scripts-dev` run waits for the output of an ended process to arrive before it words the ending. */
export const REACT_SCRIPTS_OUTPUT_DRAIN_MS = 500

/** Expo's own default Metro port, used when the app's web script declares no `--port` (`expo start` listens on 8081). */
export const EXPO_WEB_DEFAULT_PORT = 8081

/** How long the readiness wait of an `expo-web-dev` run pauses between two reads of the entry page, the bundle and its map while Metro bundles (E-2). */
export const EXPO_WEB_READINESS_POLL_MS = 250

/** How long the start of an `expo-web-dev` run pauses between two reads of the Expo CLI's output before Metro listens. */
export const EXPO_WEB_OUTPUT_POLL_MS = 100

/** How long the start of an `expo-web-dev` run waits for the output of an ended Expo CLI to arrive before it words the ending. */
export const EXPO_WEB_OUTPUT_DRAIN_MS = 500

/** The most characters of Metro's error message an `EXPO_WEB_LAUNCHER_FAILED` (`bundle-failed`) refusal quotes (E-2). */
export const EXPO_WEB_BUNDLER_LINE_MAX_CHARS = 300

/** The most bytes of a dev server's non-success answer for its bundle or map that the single-bundle read keeps, so an adapter can quote the server's own error (Metro's); a longer body is cut. */
export const SINGLE_BUNDLE_ERROR_BODY_LIMIT_BYTES = 65_536

/** Vite's own default dev-server port, used when neither the project's config nor its `dev` script names one. */
export const VITE_DEFAULT_PORT = 5173

/** The first port an unprivileged program may listen on; Codebook's Vite port refusal names it as where to move a not-permitted port to. */
export const FIRST_UNPRIVILEGED_PORT = 1024

/** The first HTTP status of the redirect class (3xx), which Codebook never follows when it reads a module the owned Vite server serves. */
export const HTTP_REDIRECT_STATUS_MIN = 300

/** The first HTTP status after the redirect class (the client-error class starts here), so a redirect status is below it. */
export const HTTP_REDIRECT_STATUS_END = 400

/** The first HTTP status of the server-error class (5xx); a Next Pages entry answered with one is refused as a page that failed on the server, a client error (4xx) below it as a page that does not serve the path. */
export const HTTP_SERVER_ERROR_STATUS_MIN = 500

/** The one host Codebook owns for a Vite dev server; the launcher passes it inline and the parent refuses a resolved `server.host` that differs (a plugin can widen it to every interface). */
export const VITE_LOOPBACK_HOST = '127.0.0.1'

/** How long the owned Vite launcher may take from its spawn to the facts of the resolved config, before the setup budget for readiness starts. */
export const VITE_LAUNCHER_FACTS_TIMEOUT_MS = 30_000

/** How long one request for a module the Vite dev server serves may take while a stop is sealed. */
export const VITE_MODULE_FETCH_TIMEOUT_MS = 15_000

/** The most bytes of the served entry `index.html` Codebook reads to list the page's module scripts for a library stop. */
export const VITE_ENTRY_PAGE_LIMIT_BYTES = 1024 * 1024

/** The longest `node --version` may take when a run's Node executable is checked. */
export const NODE_VERSION_TIMEOUT_MS = 10_000

/** The shortest environment value (characters) the launcher diagnostics mask by value, so a short common word is not blanked everywhere. */
export const VITE_MASKED_VALUE_MIN_CHARS = 6

/** The prefix of the environment variables Vite inlines into client code when a config sets no `envPrefix`. */
export const VITE_DEFAULT_ENV_PREFIX = 'VITE_'

/** The variables `loadEnv` also returns that only name the mode (not secrets); masking them would blank "development" in a refusal. */
export const VITE_MODE_ENV_NAMES: readonly string[] = [
  'NODE_ENV',
  'VITE_USER_NODE_ENV',
]

/** The most messages an owned development server's IPC channel keeps unread; project code that floods the channel loses the newest messages instead of growing memory. */
export const DEVELOPMENT_SERVER_MESSAGE_QUEUE_LIMIT = 32

/** The longest a `vite/package.json` version may be (the study schema's `viteVersion` limit). */
export const VITE_VERSION_MAX_CHARS = 64

/** The oldest Next release line (major, minor) a run supports: the first that ships the compiled server runtimes (`next/dist/compiled/next-server`), whose frames tell a page's data function, a route handler and an API route from other code. An older Next is refused before a start with that reason ({@link nextVersionRefusal}). */
export const NEXT_MINIMUM_VERSION: readonly [major: number, minor: number] = [
  13, 5,
]

/** The longest the project's own Next may take to load its configuration before a start ({@link readNextSettings}). Loading takes well under a second; a configuration that fetches or compiles something first gets a third of the setup budget, so the server still has the rest. Past it the run goes on with Next's defaults, and Next reports the configuration itself. */
export const NEXT_SETTINGS_TIMEOUT_MS = 30_000
/** The most the load of a Next configuration may print, its own lines included, before it is ended ({@link readNextSettings}). */
export const NEXT_SETTINGS_OUTPUT_LIMIT_BYTES = 1024 * 1024

/** How a Next module's source map names an original of the app, for the editor's debugger to turn into its file: webpack's address with any namespace (`webpack://_N_E/./app/page.tsx` in the page, `webpack://<package name>/./app/page.tsx?1a2b` in the server of Next before 15; the debugger drops the hash). `?:*` is js-debug's wildcard that takes no part in the replacement. */
export const NEXT_MODULE_SOURCE_PATTERN = 'webpack://?:*/./*'
/** How Next before 15 starts the name of an original outside the app, a workspace library's file, in a module's source map: webpack's address with any namespace, followed by the path relative to the app (`../../packages/lib/dist/index.js`). Later versions name an original by its absolute path. */
export const NEXT_MODULE_SOURCE_PREFIX = 'webpack://?:*/'

/** The longest a `next/package.json` version may be to be published (the run resource's `nextVersion`, the journal, the Output line and the failure details): the studied repository chose that text, so a longer one reads as a version that could not be read. */
export const NEXT_VERSION_MAX_CHARS = 64

/** The longest a Vite config's thrown error line is carried in a refusal. */
export const VITE_ERROR_LINE_LIMIT_CHARS = 200

/** The comment appended to the kept copy of a Vite module whose env-file values are masked (the run's evidence file and the replay's JavaScript resource), so the redaction stays explicit; the module's sealed hash still names the executed bytes, while columns on lines with a masked value differ from them. */
export const REDACTED_MODULE_LABEL =
  '// [masked] Codebook masked env-file values in this module; columns on lines with a masked value differ from the executed bytes, and its sealed hash names the executed bytes.'

/** The file names Vite looks up as the project config when the dev script names none, in Vite's own order. */
export const VITE_DEFAULT_CONFIG_FILE_NAMES: readonly string[] = [
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.ts',
  'vite.config.cjs',
  'vite.config.mts',
  'vite.config.cts',
]

/** Replaces the quoted error line of a Vite config that failed before it resolved: its `envDir` (also one set by an imported base config or a plugin) is unknown until the config resolves, so the line could print a value of that folder. */
export const VITE_ERROR_LINE_WITHHELD_SENTENCE =
  "the error text is not quoted, because Codebook cannot read the values of the config's envDir before the config resolves; run the project's dev script in a terminal to read the error"

/** Single-file component extensions sealed inline by `vite-dev` since MCP API {@link VITE_SFC_STOP_MINIMUM_API}. */
export const VITE_SFC_EXTENSIONS: readonly string[] = ['.svelte', '.vue']

/** Maximum characters of a non-HTML `Content-Type` header echoed in a standalone custom Vite refusal sentence. */
export const CONTENT_TYPE_REPORT_LIMIT_CHARS = 80

/** The extensions of a source file the Vite dev server serves as JavaScript with an inline map (JS/TS modules plus `.svelte` and `.vue` single-file components). */
export const VITE_STOP_EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.cts',
  '.mjs',
  '.cjs',
  ...VITE_SFC_EXTENSIONS,
]

/** How long the Vite page must stay loaded, with no further reload, before the initial inputs are written. */
export const VITE_PAGE_QUIET_MS = 500

/**
 * The setup steps of a Vite or react-scripts run, named once for the setters in the configured browser run, the adapters' launchers and the setup-deadline sentences.
 * A deadline names the step the run had reached, so a renamed step cannot fall through to the wrong sentence.
 */
export const VITE_SETUP_STEPS = {
  validatingProject: 'validating the project',
  resolvingConfig: 'resolving the Vite config',
  startingVite: 'starting Vite',
  startingReactScripts: 'starting react-scripts',
  startingExpo: 'starting the Expo CLI',
  bundlingExpo: 'bundling the app',
  waitingForFirstCompile: 'waiting for the first compile',
  waitingForServer: 'waiting for the server to answer the entry page',
  sealingStops: 'sealing the declared stops',
  openingBrowser: 'opening the browser',
  loadingEntryPage: 'loading the entry page',
  settlingPage: 'waiting for the page to settle',
  writingInputs: 'writing the initial inputs and arming the first stop',
} as const

/** One setup step of {@link VITE_SETUP_STEPS}. */
export type ViteSetupStep =
  (typeof VITE_SETUP_STEPS)[keyof typeof VITE_SETUP_STEPS]

/**
 * The setup steps of a Next Pages run, named once for the configured browser run's step setter and the `NEXT_SETUP_DEADLINE` sentence.
 * A deadline names the step the run had reached, and the step chooses the static recovery, so a renamed step cannot fall through to the wrong sentence or the wrong recovery.
 */
export const NEXT_SETUP_STEPS = {
  validatingProject: 'validating the project',
  startingNext: 'starting Next',
  provingReverseProxy:
    'proving that the reverse proxy reaches the started server',
  waitingForServer: 'waiting for the server to answer the entry page',
  readingManifests: 'reading the route manifests',
  sealingStops: 'sealing the declared stops',
  openingBrowser: 'opening the browser',
  loadingEntryPage: 'loading the entry page',
  waitingForRouter:
    'waiting for the page router to become ready before sending the declared input or click',
  writingInputs: 'writing the initial inputs',
  armingFirstStop: 'arming the first stop',
} as const

/** One setup step of {@link NEXT_SETUP_STEPS}. */
export type NextSetupStep =
  (typeof NEXT_SETUP_STEPS)[keyof typeof NEXT_SETUP_STEPS]

// The Next Pages run sequence (Cycle 0065 lane C): the entry check, the page router wait and the redacted message parts.

/** What a Next Pages refusal shows in place of a query or fragment value of a path, and of a value it masks in quoted development-server output. */
export const NEXT_REDACTED_VALUE = '<redacted>'

/** The first HTTP success status (2xx); a success status is below {@link HTTP_REDIRECT_STATUS_MIN}, as `Response.ok` reads it. */
export const HTTP_SUCCESS_STATUS_MIN = 200

/** The longest path a Next Pages refusal quotes (characters, after redaction); a longer one is cut with an ellipsis. */
export const NEXT_MESSAGE_PATH_LIMIT_CHARS = 256

/** The most of the development server's last output a `NEXT_ROUTE_NOT_COMPILED` refusal quotes (UTF-8 bytes, the newest kept). */
export const NEXT_QUOTED_OUTPUT_LIMIT_BYTES = 2_048

/** How often a Pages run reads `window.next.router` while it waits for the page router to become ready, within the remaining setup budget. */
export const NEXT_ROUTER_POLL_INTERVAL_MS = 100

/** The canary of Next 15.6.0 from which each one starts `next dev` with Turbopack unless `--webpack` is given ({@link startsNextWithTurbopack}). */
export const NEXT_TURBOPACK_DEFAULT_CANARY = 40
/** The canaries before it that already did: the change was taken back twice. */
export const NEXT_TURBOPACK_DEFAULT_TRIAL_CANARIES: ReadonlySet<number> =
  new Set([33, 34, 37])
/** The major version of Next that starts without webpack, as Next announced on 2026-12-16 (https://nextjs.org/blog/deprecating-webpack-support-as-nextjs-moves-to-turbopack). */
export const NEXT_WITHOUT_WEBPACK_MAJOR = 17
/** The most reloads before the inputs the run tolerates (a dependency optimizer reloads once or twice). */
export const VITE_PAGE_GENERATION_LIMIT = 4

/** The folder inside a library run's private folder that holds Vite's cache, so the Example's `node_modules/.vite` is never rewritten. */
export const VITE_LIBRARY_CACHE_FOLDER_NAME = 'vite-cache'

/** The message types of the IPC channel between the extension and the owned Vite launcher. */
export const VITE_LAUNCHER_MESSAGES = {
  env: 'vite-env',
  facts: 'vite-facts',
  failed: 'vite-failed',
  listen: 'vite-listen',
  refuse: 'vite-refuse',
  listening: 'vite-listening',
  /** Command after listening: asks the launcher to report once Vite's dependency optimizer is idle. */
  awaitOptimizer: 'vite-await-optimizer',
  /** Report answering {@link VITE_LAUNCHER_MESSAGES.awaitOptimizer}: the optimizer has nothing left to process. */
  optimizerIdle: 'vite-optimizer-idle',
  /** Command after listening: asks the launcher to walk Vite's client module graph from the entry modules and list the modules inside one library folder. */
  libraryModules: 'vite-library-modules',
  /** Report answering {@link VITE_LAUNCHER_MESSAGES.libraryModules}: the library's modules, whether an optimized dependency holds the library, and the bound that ended the walk. */
  libraryModulesResult: 'vite-library-modules-result',
  /** Command after listening: asks the launcher whether one direct plain-JS module's served text differs from disk exclusively in `vite:import-analysis` ESM specifier rewrites. */
  moduleTransformEvidence: 'vite-module-transform-evidence',
  /** Report answering {@link VITE_LAUNCHER_MESSAGES.moduleTransformEvidence}: verification verdict and the 1-based lines Vite rewrote. */
  moduleTransformEvidenceResult: 'vite-module-transform-evidence-result',
  /** Command after listening: names the process group of the page's PHP, which the launcher ends when it loses the editor. */
  keepGroup: 'vite-keep-group',
  /** Command after listening: that group is gone, and its number is nobody's any more. */
  releaseGroup: 'vite-release-group',
  /** Report of a launcher that starts no Vite and is there for {@link VITE_LAUNCHER_MESSAGES.keepGroup} alone: it hears the command from now on. */
  keeping: 'vite-keeping',
} as const

/**
 * The tools that run an app's server code outside the Vite process, by the prefix of the names of their Vite plugins: what the refusal of a server stop calls them and where their code runs.
 * One line per tool; an environment Vite cannot run itself is refused without a line too, by the environment's name alone ({@link viteServerCodeRefusal}).
 */
export const VITE_FOREIGN_SERVER_RUNTIMES = [
  { pluginPrefix: 'nitro:', name: 'Nitro', place: 'a worker thread' },
  {
    pluginPrefix: 'vite-plugin-cloudflare',
    name: 'the Cloudflare plugin',
    place: 'workerd, the Cloudflare Workers runtime',
  },
] as const

/** The most dependencies a refusal names before it counts the others ({@link missingDependencySentenceOf}). */
export const MISSING_DEPENDENCIES_NAMED_LIMIT = 3
/** The field Codebook's launcher adds to the inline map of a server module: the lines the module runner puts before the module and the module's own line count ({@link proveServerSourceMaps}). Source map readers ignore a field that starts with `x_`. */
export const VITE_MAP_PROOF_FIELD = 'x_codebook'
/** The request header that carries the one-time stamp of a page's request to the server a stop lies in ({@link PageRequestStamps}); it is taken off before the app handles the request, for the Vite dev server by the launcher. */
export const PAGE_REQUEST_STAMP_HEADER = 'x-codebook-request'
/** How every such stamp begins, a random id follows: a text of the server that still shows one is known by it and hidden. */
export const PAGE_REQUEST_STAMP_PREFIX = 'codebook-request-'

/** The global function the Vite launcher adds to its process in a run with a server stop ({@link ViteRequestTracker}): it answers the stamp of the page's request the calling code serves. */
export const VITE_SERVER_REQUEST_READER = '__codebookViteRequest'

/** The route pattern that takes every request of the page, for a server stop of a `vite-dev` run: such a stop is matched by the request its code serves, not by a route of its file. */
export const VITE_SERVER_ANY_ROUTE = '/[[...path]]'

/** Plain JavaScript extensions eligible for launcher-verified `vite:import-analysis` specifier-rewrite sealing when served directly from disk without transpilation. */
export const VITE_RAW_JS_EXTENSIONS: readonly string[] = ['.js', '.mjs', '.cjs']

/** Timeout in milliseconds for one launcher IPC query verifying a direct plain-JS import rewrite. */
export const VITE_TRANSFORM_EVIDENCE_TIMEOUT_MS = 10_000

/** The most code of served modules that a library stop's search takes: one walk of Vite's client module graph transforms no more, and the extension host holds no more of the library's modules at once. As much as one bundle with its map ({@link REPOSITORY_JAVASCRIPT_LIMIT_BYTES}, {@link REPOSITORY_MAP_LIMIT_BYTES}), because the modules are held the same way. A stop found by then is sealed; otherwise the refusal says that the search did not see the whole graph. */
export const VITE_LIBRARY_WALK_CODE_LIMIT_BYTES =
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES + REPOSITORY_MAP_LIMIT_BYTES

/** The most entry URLs one library-modules command may carry, and so the most module scripts one entry page may list for a library stop's walk: a page listing more is refused as `library-build-unmapped` with cause `bound` before any command is sent, and a longer list in a command is malformed and refused. */
export const VITE_LIBRARY_WALK_ENTRY_LIMIT_COUNT = 64

/** The longest one walk of Vite's client module graph runs before it ends with the `deadline` bound: half of the setup ({@link REPOSITORY_SETUP_TIMEOUT_MS}), so a large app that Vite transforms for the first time is walked and the page still has time to open. A stop found by then is sealed; otherwise the refusal names the time. */
export const VITE_LIBRARY_WALK_DEADLINE_MS = REPOSITORY_SETUP_TIMEOUT_MS / 2

/** The most candidate module URLs a Vite `library-not-in-build` refusal lists in its message and in `details.candidates`; the rest is counted ("and N more"). */
export const VITE_LIBRARY_CANDIDATE_LIST_LIMIT_COUNT = 5

/** How many served library modules one selection reads at the same time. */
export const VITE_LIBRARY_READ_CONCURRENCY_COUNT = 8

/** How long the extension waits for the launcher's answer to one walk: the walk's own deadline plus room for the IPC round trip. */
export const VITE_LIBRARY_WALK_ANSWER_TIMEOUT_MS =
  VITE_LIBRARY_WALK_DEADLINE_MS + 5_000

/** The path segment of Vite's optimized-dependency cache (`node_modules/.vite/deps`): the library walk never transforms or follows a module served from there. */
export const VITE_OPTIMIZED_DEPS_PATH_SEGMENT = '/node_modules/.vite/'

/** URL prefixes of Vite's own client helpers (its client and env scripts, React Refresh): the library walk neither transforms nor follows them, since they import no application code. Plugin virtual modules (`/@id/__x00__…`, `/@id/virtual:…`) are not listed: a generated module may import a library, so the walk follows them. */
export const VITE_CLIENT_HELPER_URL_PREFIXES = [
  '/@vite/',
  '/@react-refresh',
] as const

/** The URL query parameters Vite adds only to bust caches or mark an import (`t` timestamp, `v` optimizer version, `import` non-JS import); the library walk ignores them when it decides that two URLs name one module. Any other parameter (`raw`, `url`, `worker`, `inline`, …) changes the module and stays. */
export const VITE_CACHE_BUSTING_QUERY_PARAMS = ['t', 'v', 'import'] as const

/**
 * What an agent reads as the recovery when the Study placement guard refuses a presentation or an arrangement because the editor changed a group, a tab or the focus while Codebook arranged the Study.
 * Set as the {@link StudyError.recoveryOverride} by {@link PlacementReport.refusePlacement}; names the two real controls (the Study pane's Restore button, the Open Study Workspace command), what was not done, and that the learner's arrangement stays as it is.
 */
export const PLACEMENT_REFUSED_RECOVERY = `The editor changed the layout (a group, a tab or the focus) while Codebook arranged the Study, so Codebook stopped; no run was started, no application input was sent, and the learner\u2019s own tabs and groups were left as they are. Do not invent a command. Ask the learner to choose ${STUDY_RESTORE_CONTROL_LABEL} in the Study pane, or to run Codebook: Open Study Workspace from the Command Palette, then call codebook_presentation once more with fresh identities from codebook_status. Never start or continue a run to repair the layout.`

/** The most characters of a served module map source path that a `library-not-in-build` refusal keeps in `details.mapSource`; the path is served text, so a longer one is cut with {@link CUT_TEXT_MARKER}. */
export const LIBRARY_MAP_SOURCE_DETAIL_LIMIT_CHARS = 512

/** How deep an indexed source map's sections may nest before the App Router library seal's collision check counts the map as unreadable (and so as possibly naming the stop file). */
export const LIBRARY_SECTION_DEPTH_LIMIT = 8

/** The words the shared process core uses in its sentences for a server run; a script run passes its own ({@link NODE_SCRIPT_RUN_WORDS}). */
export const NODE_SERVER_RUN_WORDS = { noun: 'server', profile: 'node-server' }

/** The refusal of a request that waits for a pause of the server the run has not heard of yet (its stack is still being read); before a request was sent, sending again once the pause is reported is the way on. The run recognises it by this text to word the refusal of a declared request after its sign-in, where nothing can be sent again. */
export const NODE_SERVER_PAUSE_BEING_READ_TEXT =
  'A pause of the server is still being read, so the request was not sent. Read the run and send again once the pause is reported.'

/** The words the shared process core uses in its sentences for a script run. */
export const NODE_SCRIPT_RUN_WORDS = { noun: 'script', profile: 'node-script' }
/** The most the pause waits for the browser's request of a route-handler hit to be seen: the server's pause and the page's `Network` event reach the run on different connections, so a hit may come first. */
export const ROUTE_HANDLER_REQUEST_WAIT_MS = 1000
/** How often that wait reads the tracked requests again. */
export const ROUTE_HANDLER_REQUEST_POLL_MS = 50
/** The longest `req.url` an API-route pause reads from the handler's request: a longer target is treated as unreadable, so a hostile request cannot fill the journal or the saved text. */
export const API_ROUTE_MAX_REQUEST_URL_CHARS = 2048
/** The most app-origin API requests the run keeps for route-handler correlation; the oldest is dropped past it. */
export const ROUTE_HANDLER_REQUEST_LIMIT = 256
/** The most candidate requests an `unattributed` `apiRequest` fact may count: the tracker keeps at most {@link ROUTE_HANDLER_REQUEST_LIMIT} requests. */
export const API_REQUEST_COUNT_LIMIT = ROUTE_HANDLER_REQUEST_LIMIT
/** The most requests one operation window of a pause's `pageRequests` fact lists, and the most the page request log keeps for it: the first eight accepted requests are enough to tell what the page sent after an operation's input, and the rest are only counted, so the fact and the log's memory stay small however many requests the page makes. */
export const PAGE_REQUEST_FACT_LIMIT = 8
/** The longest `sentence` a saved `pageRequests` fact may hold: the sentence repeats every listed path, so eight requests with {@link API_REQUEST_PATH_LIMIT_CHARS} paths (up to about 17,500 characters) exceed the {@link MAX_UI_TEXT_CHARS} of other saved texts. */
export const PAGE_REQUESTS_SENTENCE_LIMIT_CHARS = 20_000
/** The most characters of a refusal's first line an unavailable `pageRequests` fact names: the message is the editor's own text of any length, and the fact is saved with the study, so its sentence stays far below {@link PAGE_REQUESTS_SENTENCE_LIMIT_CHARS}. */
export const PAGE_REQUESTS_REASON_LIMIT_CHARS = 300
/** A character a saved `pageRequests` sentence never holds: a control character (a line feed, a carriage return, a next line U+0085 and a tab among them) or a line or paragraph separator (U+2028, U+2029). The Study pane keeps line breaks in the selected-observation text, so one would show a line Codebook did not write. The saved schema refuses it; {@link PageRequestLog.markUnavailable} and {@link keptRequestPathOf} keep it out of what the sentence names. */
export const LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN =
  /[\p{Cc}\u{2028}\u{2029}]/u
/** What the replay of a format 26 study shows with an Observed moment whose pause carried no `pageRequests` fact (a pause before the entry load was requested), so an absent fact never reads as "no request was observed". */
export const PAGE_REQUESTS_NOT_RECORDED_SENTENCE =
  'Page requests were not recorded at this moment.'
/** The lowest response status a listed page request names: a browser delivers three-digit status codes only. */
export const PAGE_REQUEST_STATUS_MIN = 100
/** The highest response status a listed page request names: a server may answer outside the registered classes, up to 999. */
export const PAGE_REQUEST_STATUS_MAX = 999
/** The most page requests one run journals as `page.request-sent`; the later ones are only counted in the `page.requests-summary` at cleanup, so a page that polls cannot fill the run's journal. */
export const PAGE_REQUEST_JOURNAL_LIMIT = 40
/** The longest the pause waits for the page's connection to answer the flush that comes before a `pageRequests` fact is read: a request event and a pause travel on different connections, so one quiet request on the page's own connection (`Performance.getMetrics`, which the page answers also while a navigation waits for its response) proves the events sent before its answer have arrived. A later answer makes the fact `settled: false` and never fails the pause. */
export const PAGE_REQUEST_FLUSH_TIMEOUT_MS = 1_000
/** The path prefixes of the development tooling's own requests (Next's static files and hot-reload channel, Vite's client and file server, React Refresh, `node_modules` files, Expo's development endpoints): the page makes them for the dev server, not for the application, so the page request log never keeps them. */
export const PAGE_REQUEST_IGNORED_PATH_PREFIXES = [
  '/_next/static/',
  '/_next/webpack-hmr',
  '/__nextjs',
  '/@vite/',
  '/@fs/',
  '/@react-refresh',
  '/node_modules/',
  // Expo's development endpoints, which Expo's error toast calls on the app's origin (read from `@expo/log-box`'s source, not yet seen natively).
  '/_expo/',
] as const
/** Metro's development endpoints, which Expo's error toast calls on the app's origin (read from `@expo/log-box`'s source, not yet seen natively): the page request log leaves out each path and its sub-paths, as whole path segments, so an application route that only starts with the same letters (`/symbolicated-reports`) is still kept. */
export const PAGE_REQUEST_IGNORED_PATHS = [
  '/symbolicate',
  '/open-stack-frame',
] as const
/** A request whose path holds this text is a hot-module-replacement download of the dev server, which the page request log never keeps (it sits beside {@link PAGE_REQUEST_IGNORED_PATH_PREFIXES}). */
export const PAGE_REQUEST_HOT_UPDATE_MARKER = '.hot-update.'
/** The last UTF-16 code unit (a space) the URL parser trims from each end of the text it is given: every code unit up to it, the C0 controls included, is dropped there, so a learner secret that ends with one is sent without it at the end of a URL. */
export const URL_PARSER_TRIMMED_MAX_CODE_UNIT = 0x20
/** The HTTP method names a route handler exports; the one list the classifier and the help read. */
export const HTTP_METHOD_NAMES = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
] as const

/** The `.env` files `expo start` loads in development, highest priority first (`@expo/env` `getEnvFiles` for `NODE_ENV=development`): a name set by an earlier file wins. */
export const EXPO_WEB_ENV_FILES = [
  '.env.development.local',
  '.env.local',
  '.env.development',
  '.env',
] as const

/** The most prefixes `apiServer.proxyPaths` may declare. */
export const API_PROXY_PATHS_MAX_ENTRIES = 8
/** The most characters one `apiServer.proxyPaths` entry may hold. */
export const API_PROXY_PATH_MAX_CHARS = 256

/**
 * The routing rule for a question that starts from the repository's own web app and asks what its Node API does, shared word for word by the repository-browser help (`startHere`) and the node-server help (`entry`); the bundled skill paraphrases it and a test pins the key phrases.
 *
 * Why it exists: a question that names "the API server" matches the `node-server` profile first, which sends a request straight to the server and never operates the screen the learner asked about.
 */
export const API_SERVER_PAGE_ROUTE_RULE =
  "A question that starts from the repository's own web app (what the server does when the learner signs in, opens a screen or presses something) uses a browser run of the app that declares `apiServer` when the app is a Vite or Expo app whose page reaches the repository's own Node API (`viteApiServer` for a Vite app from API 1.38, `expoWebQuickStart.apiServer` for an Expo app from API 1.37), so the server stop pauses during the request the page sends; a Next app's own server code (route handlers, server actions, API routes) pauses in its own browser run (see its help) and never declares `apiServer`; the `node-server` profile is for a server request asked on its own, with no screen, for an API that is not part of a Vite, Expo or Next app run, or when the app's adapter is not ready."

/** How often a recorded stop (`hold: "record"`) checks whether the stack refresh js-debug started on its pause was verified, before the run resumes that stop. */
export const RECORDED_STOP_REFRESH_POLL_MS = 10

/** How often a window looks again whether the window that noted a breakpoint has ended: one that is reloaded ends a few seconds after the next one began. */
export const BREAKPOINT_OWNER_CHECK_INTERVAL_MS = 1_000
/** How many times it looks. */
export const BREAKPOINT_OWNER_CHECK_LIMIT = 60
/** Where the workspace's storage keeps the ids of the breakpoints that Codebook added and has not removed, by the extension process that added them ({@link OwnedBreakpointLedger}). */
export const OWNED_BREAKPOINTS_STATE_KEY = 'codebook.ownedBreakpoints'

/** The most ids kept there, the newest: an id whose breakpoint never came back would stand for good. */
export const REMEMBERED_BREAKPOINTS_LIMIT = 256

/** What a chat does about a click that an extension run cannot take: the general words of `RUN_NOT_READY` speak of a server's HTTP requests. */
export const EXTENSION_NOT_READY_RECOVERY =
  'Nothing was sent. Read the run resource until chromeExtension.phase is ready, then send the click once with a new key. A run that ends says why in its error or terminalReason: tell the learner, save what was observed, and start one new run only when their question still needs one. Side effects: none.'
