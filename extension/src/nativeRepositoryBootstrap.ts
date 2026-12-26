import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import * as vscode from 'vscode'
import { z } from 'zod'

import {
  NATIVE_COMMAND_POLL_MS,
  NATIVE_OBSERVATION_TIMEOUT_MS,
  PRIVATE_FILE_MODE,
  REPOSITORY_SOURCE_SCHEME,
} from './constants'
import type { activate } from './extension'
import { repositorySelectionSchema } from './learnerSchemas'
import { LearningLibrary } from './learningLibrary'
import { sha256 } from './runtimeSupport/utils/sha256'
import { waitUntil } from './runtimeSupport/utils/waitUntil'

// Only finite learner/lifecycle operations cross this private QA boundary; authors use public MCP separately.
const commandSchema = z.strictObject({
  sequence: z.number().int().positive(),
  action: z.enum([
    'inspect',
    'open-saved',
    'select',
    'understand',
    'return-wiki',
    'close-wiki',
    'stop-server',
    'finish',
  ]),
  selection: repositorySelectionSchema.optional(),
  understood: z.boolean().optional(),
})

type RepositoryCommand = z.infer<typeof commandSchema>

/** The running extension, as the suite reads it. */
type ExtensionApi = ReturnType<typeof activate>
type RepositoryState = NonNullable<
  ReturnType<ExtensionApi['inspectRepository']>
>
type StudyState = ReturnType<ExtensionApi['inspectStudy']>

/** Opens an unsaved note that belongs to nobody, whose draft every report checks is still there. @returns The document and its text. @example const draft = await openUnrelatedDraft() */
async function openUnrelatedDraft(): Promise<{
  document: vscode.TextDocument
  text: string
}> {
  const document = await vscode.workspace.openTextDocument({
    language: 'plaintext',
    content: 'Unrelated Codebook QA notes.\n',
  })
  const editor = await vscode.window.showTextDocument(document, {
    preview: false,
  })
  await editor.edit((edit) =>
    edit.insert(new vscode.Position(1, 0), 'Preserve this unsaved draft.\n'),
  )
  return { document, text: document.getText() }
}

/** Finds the article the Wiki shows in its book. @example shownArticle(state.view)?.title */
function shownArticle({ selection, book }: RepositoryState['view']) {
  return book?.revision.document.nodes.find(
    (node) => node.id === selection?.nodeId,
  )
}

/** Reads the citation the shown article has selected, whose text the native source must hold. @example citedAnchor(state.view)?.startLine */
function citedAnchor(view: RepositoryState['view']) {
  return shownArticle(view)?.anchors[view.selection?.anchorIndex ?? 0]
}

/** Finds the editor group that holds a source's text tab. @example groupOfSource(state.sourceUri)?.viewColumn // => 1 */
function groupOfSource(sourceUri: string): vscode.TabGroup | undefined {
  return vscode.window.tabGroups.all.find((group) =>
    group.tabs.some(
      (tab) =>
        tab.input instanceof vscode.TabInputText &&
        tab.input.uri.toString() === sourceUri,
    ),
  )
}

/** Reads the one-based lines an editor has selected; both are undefined without a visible editor. @example selectedLinesOf(editor) // => { selectedStartLine: 4, selectedEndLine: 9 } */
function selectedLinesOf(editor: vscode.TextEditor | undefined) {
  if (!editor)
    return { selectedStartLine: undefined, selectedEndLine: undefined }
  return {
    selectedStartLine: editor.selection.start.line + 1,
    selectedEndLine: editor.selection.end.line + 1,
  }
}

/** Compares the editor's own copy of the cited source with the citation. @returns `undefined` while no article shows a source. @throws When the article has no citation, or its source owns no native tab. @example (await nativeSourceOf(api.inspectRepository()))?.nativeTextMatches // => true */
async function nativeSourceOf(state: RepositoryState | undefined) {
  if (!state?.opened || !state.sourceUri) return undefined
  const { sourceUri } = state
  const anchor = citedAnchor(state.view)
  assert.ok(anchor)
  const uri = vscode.Uri.parse(sourceUri)
  assert.equal(uri.scheme, REPOSITORY_SOURCE_SCHEME)
  const document = await vscode.workspace.openTextDocument(uri),
    editor = vscode.window.visibleTextEditors.find(
      (candidate) => candidate.document.uri.toString() === sourceUri,
    )
  const group = groupOfSource(sourceUri)
  assert.ok(group, 'Captured repository source owns a native tab.')
  return {
    uri: sourceUri,
    hash: sha256(document.getText()),
    expectedHash: anchor.hash,
    nativeTextMatches: sha256(document.getText()) === anchor.hash,
    expectedStartLine: anchor.startLine,
    expectedEndLine: anchor.endLine,
    visible: Boolean(editor),
    readOnlyScheme: uri.scheme,
    ...selectedLinesOf(editor),
    column: group.viewColumn,
  }
}

/** Reads the learner's saved progress of the shown Study's library; `undefined` without one. @example (await savedProgressOf(api.inspectStudy()))?.repositorySelection */
async function savedProgressOf(study: StudyState) {
  if (!study?.libraryDirectory) return undefined
  return new LearningLibrary(
    study.libraryDirectory,
    study.libraryDirectory.split('/').at(-1)!,
  ).readProgress()
}

/** Names the editor and the debugger the suite runs in. @example hostFacts().appName // => 'Visual Studio Code' */
function hostFacts() {
  return {
    appName: vscode.env.appName,
    apiVersion: vscode.version,
    node: process.versions.node,
    electron: process.versions.electron,
    debugger:
      vscode.extensions.getExtension('ms-vscode.js-debug')?.packageJSON.version,
  }
}

/** Names the folder the window has open. @example openedFolder() // => '/repo' */
function openedFolder(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
}

/** Lists the window's editor groups with their tabs. @example tabReport()[0]?.tabs[0]?.label // => 'page.tsx' */
function tabReport() {
  return vscode.window.tabGroups.all.map((group) => ({
    column: group.viewColumn,
    tabs: group.tabs.map((tab) => ({
      label: tab.label,
      dirty: tab.isDirty,
      active: tab.isActive,
      uri:
        tab.input instanceof vscode.TabInputText
          ? tab.input.uri.toString()
          : undefined,
    })),
  }))
}

/** Says whether the Wiki shows an article whose loading ended. @example showsArticle(state) // => false while it loads */
function showsArticle({ opened, view }: RepositoryState): boolean {
  return opened && !view.loading && Boolean(view.selection)
}

/** Says whether the Wiki's renderer acknowledged the state it was last given. @example isRendered(state) // => true once the acknowledgement of the shown revision came */
function isRendered({ rendered, view }: RepositoryState): boolean {
  return rendered?.revision === view.revision
}

/** Runs the driving agent's commands against the real Repository Wiki, and writes one report after each; made once by {@link run}. */
class NativeRepositorySuite {
  /** The last command taken; its number names the report. */
  private sequence = 0
  /** The agent server's connection descriptor, while the server runs. */
  private descriptorPath?: string

  constructor(
    private readonly api: ExtensionApi,
    private readonly directory: string,
    private readonly prefix: 'reload' | 'live',
    private readonly unrelatedDraft: Awaited<
      ReturnType<typeof openUnrelatedDraft>
    >,
  ) {}

  /** Starts the agent server and carries out commands until `finish`; the server is stopped however that ends. @throws What starting the server or a report threw. @example await suite.run() */
  async run(): Promise<void> {
    try {
      this.descriptorPath = await vscode.commands.executeCommand<string>(
        'codebook.startAgentServer',
      )
      assert.ok(this.descriptorPath)
      await this.publish()
      await this.carryOutCommands()
    } catch (error) {
      await this.publish(error)
      throw error
    } finally {
      await vscode.commands.executeCommand('codebook.stopAgentServer')
    }
  }

  /** Carries out one command after another until `finish` succeeded; a command that fails is reported and the next one is awaited. @example await this.carryOutCommands() */
  private async carryOutCommands(): Promise<void> {
    while (true) {
      const command = await this.nextCommand()
      try {
        await this.steps[command.action](command)
        await this.publish()
        if (command.action === 'finish') return
      } catch (error) {
        await this.publish(error)
      }
    }
  }

  /** Waits for a command the suite has not taken yet. @example (await this.nextCommand()).action // => 'open-saved' */
  private async nextCommand(): Promise<RepositoryCommand> {
    while (true) {
      const command = await this.readCommand()
      if (command && command.sequence > this.sequence) {
        this.sequence = command.sequence
        return command
      }
      await delay(NATIVE_COMMAND_POLL_MS)
    }
  }

  /** Reads the command file; `undefined` while it is missing or half written. @example await this.readCommand() */
  private async readCommand(): Promise<RepositoryCommand | undefined> {
    try {
      return commandSchema.parse(
        JSON.parse(
          await readFile(
            join(this.directory, 'repository-command.json'),
            'utf8',
          ),
        ),
      )
    } catch {
      return undefined
    }
  }

  /** What each command does before its report. */
  private readonly steps: Record<
    RepositoryCommand['action'],
    (command: RepositoryCommand) => Promise<void>
  > = {
    inspect: async () => {},
    'open-saved': async () => {
      await vscode.commands.executeCommand('codebook.openRepositoryWiki')
      await this.waitForReader()
    },
    select: async ({ selection }) => {
      assert.ok(selection)
      await vscode.commands.executeCommand(
        'codebook.openRepositoryWiki',
        selection,
      )
      await this.waitForReader()
    },
    understand: async ({ understood }) => {
      assert.equal(typeof understood, 'boolean')
      await vscode.commands.executeCommand(
        'codebook.repository.understand',
        understood,
      )
      await this.waitForReader()
    },
    'return-wiki': async () => {
      await vscode.commands.executeCommand('codebook.study.return-wiki')
      await this.waitForReader()
    },
    'close-wiki': async () => {
      await vscode.commands.executeCommand('codebook.closeRepositoryWiki')
    },
    'stop-server': () => this.stopServer(),
    finish: () => this.stopServer(),
  }

  /** Stops the agent server, whose descriptor the next report no longer names. @example await this.stopServer() */
  private async stopServer(): Promise<void> {
    await vscode.commands.executeCommand('codebook.stopAgentServer')
    this.descriptorPath = undefined
  }

  /** Waits until the Wiki's renderer acknowledged the shown article. @example await this.waitForReader() */
  private async waitForReader(): Promise<void> {
    await waitUntil(
      () => {
        const state = this.api.inspectRepository()
        return state && showsArticle(state) && isRendered(state)
      },
      'repository native renderer acknowledgement',
      NATIVE_OBSERVATION_TIMEOUT_MS,
    )
  }

  /** Writes the report of the current command: what the editor and the extension show, after checking that the unrelated draft was kept. @param error - What the command threw, if it did. @example await this.publish(new Error('no citation')) // live-3.json names the error */
  private async publish(error?: unknown): Promise<void> {
    const study = this.api.inspectStudy(),
      repository = this.api.inspectRepository()
    assert.equal(this.unrelatedDraft.document.isDirty, true)
    assert.equal(
      this.unrelatedDraft.document.getText(),
      this.unrelatedDraft.text,
    )
    const report = {
      sequence: this.sequence,
      descriptorPath: this.descriptorPath,
      error: error ? String(error) : undefined,
      host: hostFacts(),
      workspace: openedFolder(),
      repository,
      study,
      nativeSource: await nativeSourceOf(this.api.inspectRepository()),
      progress: await savedProgressOf(study),
      unrelatedDraftPreserved: true,
      nativePixelsInspected: false,
      activeDebugSession: vscode.debug.activeDebugSession?.name,
      layout: await vscode.commands.executeCommand('vscode.getEditorLayout'),
      groups: tabReport(),
    }
    await writeFile(
      join(this.directory, `${this.prefix}-${this.sequence}.json`),
      JSON.stringify(report, null, 2),
      { mode: PRIVATE_FILE_MODE },
    )
  }
}

/** Reports real editor source/renderer receipts while the driving agent independently authors through MCP. @example --extensionTestsPath dist/nativeRepositoryBootstrap.js */
export async function run(): Promise<void> {
  const directory = process.env.CODEBOOK_REPOSITORY_SUITE
  if (!directory)
    throw new Error('Missing repository native evidence directory.')
  const extension = vscode.extensions.getExtension<ExtensionApi>(
    'laststance.codebook',
  )
  assert.ok(extension)
  const api = await extension.activate()
  const suite = new NativeRepositorySuite(
    api,
    directory,
    process.env.CODEBOOK_REPOSITORY_RELOAD === '1' ? 'reload' : 'live',
    await openUnrelatedDraft(),
  )
  await suite.run()
}
