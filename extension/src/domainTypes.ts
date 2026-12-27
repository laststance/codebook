/*
 * The names of Codebook's plain values: an id, a line, a number of a stop says in its type what it means, and the compiler refuses one concept where another belongs.
 *
 * Which kind of type to use for a new one:
 * - One function makes every value of it, and nothing else may: a hard brand beside that function, as the four path types of `utils/resolveNextPackage.ts`.
 * - The value comes from many places (the editor, a debugger, a saved file, a chat): a {@link Named} type here. A plain `string` or `number` is accepted, so nobody needs a cast; a value that has the name of another concept is refused.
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
 * The id of a saved study: the window's service and the run, `<instanceId>_<runId>`. It also names the study's folder.
 * Made by {@link StudyService} when a run starts its recording or its history.
 * @example '9cd980a6-1a72-4ffd-a6d4-6790ac57d488_1e75d823-f253-46ae-ac79-d51382202c6b'
 */
export type StudyId = Named<string, 'StudyId'>

/**
 * The service's own id of a run: the key of {@link StudyService.records} and the `runId` that a chat reads and sends.
 * Made by {@link StudyService.start}. It is never the id of the object that drives the run ({@link RuntimeId}).
 * @example '1e75d823-f253-46ae-ac79-d51382202c6b'
 */
export type RunId = Named<string, 'RunId'>

/**
 * The id of the object that drives a run, such as {@link ConfiguredBrowserRun}; a saved recording calls it `runtimeId`.
 * Made by that object itself, so it differs from the {@link RunId} of the same run.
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
 * The SHA-256 of the opened workspace, in hexadecimal; the name of the folder that keeps its learning, so two workspaces never share one.
 * Made when the window opens its learning storage.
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
 * Made by the repository reader from the article and the node the learner chose.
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
