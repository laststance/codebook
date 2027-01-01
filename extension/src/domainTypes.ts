/*
 * The names of Codebook's plain values: an id, a line, a number of a stop says in its type what it means, and the compiler refuses one concept where another belongs.
 *
 * Which kind of type to use for a new one:
 * - One function makes every value of it, and nothing else may: a hard brand beside that function, as the four path types of `utils/resolveNextPackage.ts`.
 * - The value comes from many places (the editor, a debugger, a saved file, a chat): a {@link Named} type here. A plain `string` or `number` is accepted, so nobody needs a cast; a value that has the name of another concept is refused.
 * - A list of literals or a shape that several features read: a plain type at the module that makes its values, and here only when no single module does.
 *
 * What a {@link Named} type cannot tell: whether a plain value holds what its name says. Give the type first to the place where the value is made; the compiler then names every place that says something else.
 * This file imports nothing, and every file imports it with `import type`.
 */

declare const conceptMark: unique symbol

/** A plain value that names its concept. A plain string or number is accepted; a value of another concept is refused. @example type StudyId = Named<string, 'StudyId'> // a RunId is no StudyId */
export type Named<
  Value extends string | number,
  Concept extends string,
> = Value & {
  readonly [conceptMark]?: Concept
}

/**
 * A place in a source file, its line and its column both counted from 1, as a chat declares a stop and the debugger answers one.
 * Made from the run's declaration, from a paused frame, or from a source map's answer once it counts from 1.
 * @example { line: 38, column: 9 }
 */
export type SourcePlace = { line: OneBasedLine; column: OneBasedColumn }

/**
 * The stream a program wrote a piece of its output to; no `vscode.OutputChannel`, which is a page of the editor's Output view.
 * Made by the run that reads the program's two streams; its history keeps it with each piece of output.
 * @example 'stderr'
 */
export type OutputChannel = 'stdout' | 'stderr'

/**
 * The side of a page's run that a stop, a script or a pause belongs to: the page in the browser, or the server behind it, which renders the page or answers its requests.
 * Made by the chat, which declares it with each stop; the run then names its two debug sessions by it.
 * @example 'server' // a stop in a Server Component
 */
export type Participant = 'browser' | 'server'

/**
 * Whether something of a failed run or operation may have reached the page, a server or the test: `none` when nothing did, `unknown` when Codebook cannot tell.
 * Made where the failure is worded, such as {@link OperationRefusal}; the chat reads it to decide on a retry.
 * @example 'unknown' // the press was sent, and then the page did not answer
 */
export type OperationSideEffects = 'none' | 'unknown'

/**
 * The id of a saved study: the window's service and the run, `<instanceId>_<runId>`. It also names the study's folder.
 * Made by {@link StudyService} when a run starts its recording or its history.
 * @example '9cd980a6-1a72-4ffd-a6d4-6790ac57d488_1e75d823-f253-46ae-ac79-d51382202c6b'
 */
export type StudyId = Named<string, 'StudyId'>

/**
 * The service's own id of a run: the key of {@link StudyService.records} and the `runId` that a chat reads and sends.
 * Made by {@link StudyService.start}. The object that drives the run mostly takes it as its own; two make one of theirs ({@link RuntimeId}).
 * @example '1e75d823-f253-46ae-ac79-d51382202c6b'
 */
export type RunId = Named<string, 'RunId'>

/**
 * The id that the object of a page's run or of a JavaScript test's run has for itself; a saved recording calls it `runtimeId`.
 * Made by {@link ConfiguredBrowserRun} and {@link OwnedNodeTestRun}, so it differs from the {@link RunId} of the same run. Every other object takes the service's id, so what may come from any of them is a `RunId | RuntimeId`.
 * @example '4a323bee-6c0f-4f0e-9d55-0f1c7a2b8e31'
 */
export type RuntimeId = Named<string, 'RuntimeId'>

/**
 * The id of one editor window's {@link StudyService}; the first half of every {@link StudyId} it saves.
 * Made when the service is created.
 * @example '9cd980a6-1a72-4ffd-a6d4-6790ac57d488'
 */
export type InstanceId = Named<string, 'InstanceId'>

/**
 * The name of the folder that keeps the learning of the opened project, 64 hexadecimal digits: the SHA-256 of the real path the project had when it was opened first. It stays the same when the project is renamed or moved, so nothing may read a path out of it.
 * Answered by {@link ProjectLibrary} when the window opens its learning storage.
 * @example '29c2d0dd84753801b1fbe5b97317526d968febb316ae7dee784c84bef2027935'
 */
export type WorkspaceKey = Named<string, 'WorkspaceKey'>

/**
 * The id of a step in a learning summary, which the learner marks as understood.
 * Made by the chat that writes the summary; it is unique in that summary only.
 * @example 'validate-amount'
 */
export type LearningStepId = Named<string, 'LearningStepId'>

/**
 * The address of an article's node in the learner's ledger, `repository/<bookId>/<nodeId>`.
 * Made by the repository reader from the article and the node the learner chose, or from the book and the node a chat's configuration names for a run.
 * @example 'repository/event-dispatcher-listener-order/call-order'
 */
export type LearningItemId = Named<string, 'LearningItemId'>

/**
 * The editor's id of a debug session (`vscode.DebugSession.id`); a child session has one of its own.
 * Made by the editor when the session starts.
 * @example 'c985c6e5-6468-413d-8f0a-2c1f5a9d7e44'
 */
export type DebugSessionId = Named<string, 'DebugSessionId'>

/**
 * The id of a flat target session of the Chrome DevTools Protocol, which each message to that target carries.
 * Made by the browser when a target is attached (`Target.attachedToTarget`).
 * @example '1B2C3D4E5F60718293A4B5C6D7E8F901'
 */
export type CdpSessionId = Named<string, 'CdpSessionId'>

/**
 * The id a JavaScript engine gives a parsed script (`Runtime.ScriptId`); it holds for one page load or process only.
 * Made by the engine and told by `Debugger.scriptParsed`.
 * @example '42'
 */
export type CdpScriptId = Named<string, 'CdpScriptId'>

/**
 * A declared stop's place in its run's list of stops, counted from 0; a page's, a server's, a test's and a script's runs write it.
 * Made when a run takes its declared stops. A Chrome Extension run counts its stops from 1 ({@link StopNumber}).
 * @example 0 // the first declared stop
 */
export type StopIndex = Named<number, 'StopIndex'>

/**
 * A stop's number as a person reads it, counted from 1; "Paused at stop 1 of 2" shows it, and Chrome Extension runs save it.
 * Made from a {@link StopIndex} with `+ 1`, or by a Chrome Extension run when it takes its stops.
 * @example 1 // the first declared stop
 */
export type StopNumber = Named<number, 'StopNumber'>

/**
 * An operation's number in a page's run, counted from 1; 0 is the load of the entry page, before the first operation.
 * Made when the run sends the operation.
 * @example 3 // the third operation, such as the press that saves a form
 */
export type OperationNumber = Named<number, 'OperationNumber'>

/**
 * The number of a request among those the page sent to its application after one operation and before the next one, counted from 1 in the order it sent them. Each hop of a redirect counts, since the server serves each anew.
 * Made when the browser reports the request's start ({@link RouteHandlerRequests}); a pause in PHP is saved with it.
 * @example 2 // the `GET /orders/61` behind the answer of `POST /orders`
 */
export type RequestNumber = Named<number, 'RequestNumber'>

/**
 * A thread of a debug session (`DebugProtocol.Thread.id`); it holds for that session only.
 * Made by the debug adapter.
 * @example 1
 */
export type DebugThreadId = Named<number, 'DebugThreadId'>

/**
 * A frame of a paused call stack (`DebugProtocol.StackFrame.id`); it holds until the thread goes on.
 * Made by the debug adapter with each stack it answers.
 * @example 1000
 */
export type DebugFrameId = Named<number, 'DebugFrameId'>

/**
 * A line of a text, counted from 1, as an editor shows it, a chat cites it and Codebook saves it.
 * Made from a {@link ZeroBasedLine} with `+ 1`, or by a debugger or a parser that counts from 1.
 * A debugger writes 0 where it knows no line, as for a frame without a source.
 * @example 12 // `Cart.php:12`
 */
export type OneBasedLine = Named<number, 'OneBasedLine'>

/**
 * A line of a text, counted from 0, as `vscode.Position`, the Chrome DevTools Protocol, a source map and an array of lines count it.
 * Made by those, or from a {@link OneBasedLine} with `- 1`.
 * @example 137 // `lines[137]` is the line an editor shows as 138
 */
export type ZeroBasedLine = Named<number, 'ZeroBasedLine'>

/**
 * A column of a line, counted from 1 in UTF-16 units, as a chat declares it and the debug protocol of the editor carries it.
 * Made from a {@link ZeroBasedColumn} with `+ 1`, by a chat's declaration, or by a debugger.
 * LLDB counts the bytes of a Rust line instead, so its column is higher behind a character that is not ASCII. A debugger writes 0 for a frame without a source.
 * @example 1 // the first character of the line
 */
export type OneBasedColumn = Named<number, 'OneBasedColumn'>

/**
 * A column of a line, counted from 0 in UTF-16 units, as `vscode.Position`, the Chrome DevTools Protocol and a source map count it.
 * Made by those, or from a {@link OneBasedColumn} with `- 1`.
 * @example 0 // the first character of the line
 */
export type ZeroBasedColumn = Named<number, 'ZeroBasedColumn'>
