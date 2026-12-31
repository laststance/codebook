import type { createExclusiveEditorPanelGuard } from './createExclusiveEditorPanelGuard'
import type {
  PanelHandOverOptions,
  PanelQuestionPrefillInput,
  PanelWikiHandOver,
} from './runBoundedEditorCommand'
import type { SkillHost } from './skillHost'
import type { WikiRunKind, WikiUpdateHost } from './wikiUpdateRun'

/** A chat that Codebook reaches by the commands of its extension or editor: every chat but VS Code's own, which takes a request as an argument, and Cursor's, which runs as a program. */
export type PanelWikiHost = Exclude<WikiUpdateHost, 'vscode' | 'cursor'>

/** What a Wiki run and a question of the Wiki page need of one such chat; {@link activate} holds one for each {@link PanelWikiHost}, so a chat that lacks a part does not compile. */
export interface PanelWikiChat {
  /** The window's guard over the chat, so two requests never mix there. */
  guard: ReturnType<typeof createExclusiveEditorPanelGuard>
  /** The managed skill whose removal is looked for once more right before a request is handed over; `undefined` where the removal ends no request. */
  checkedSkill: SkillHost | undefined
  /** Says why the chat cannot take a request now, with the next step; `undefined` when it can. */
  refusal: (runKind: WikiRunKind) => Promise<string | undefined>
  /** Words where a request goes, for the confirmation before the start. */
  describeHandOver: (runKind: WikiRunKind) => string
  /** Hands over the request of a generation or an update. */
  handOver: (options: PanelHandOverOptions) => Promise<PanelWikiHandOver>
  /** Copies the request of a run that goes on once more, unless the skill it names was removed since the run began; `undefined` where the chat holds the request itself. */
  copyRequestAgain:
    | ((
        request: Pick<PanelHandOverOptions, 'query' | 'runKind'> & {
          isSkillRemoved: boolean
        },
      ) => Promise<{ isCopied: boolean; message: string }>)
    | undefined
  /** From how many characters on the chat takes a question for a file, in which it calls no skill; `undefined` for a chat without such a limit. */
  questionLimitChars: number | undefined
  /** Hands over a question of the Wiki page; answers the sentence that the page shows. */
  handOverQuestion: (
    options: PanelQuestionPrefillInput,
  ) => Promise<{ handoff: string }>
  /** The tooltip of the status bar entry while Codebook watches for this chat's Wiki. */
  watchTooltip: string
}
