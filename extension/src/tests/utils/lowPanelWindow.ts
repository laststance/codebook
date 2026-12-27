import { isDeepStrictEqual } from 'node:util'

import type { EditorCommand } from '../../studyWorkspace/panelHeightRecord'
import {
  ReplayPanelHeight,
  type ReplayPanelHeightHost,
  type StripSize,
} from '../../studyWorkspace/replayPanelHeight'

export type KeptRecord = ReturnType<ReplayPanelHeightHost['readRecord']>

/** The view in front of the bottom panel; `undefined` while the panel is hidden. */
type PanelView = 'strip' | 'terminal' | undefined

/** Whether a command that shows a view leaves the keyboard where it is. @example keepsKeyboard('codebook.observedMoments.focus') // => false */
function keepsKeyboard(command: EditorCommand): boolean {
  return (
    typeof command === 'object' &&
    isDeepStrictEqual(command.args, { preserveFocus: true })
  )
}

/**
 * Makes a window of 1,080 px whose bottom panel holds the strip, as VS Code draws it: the strip is the panel without a title row of 33 px, and the pane above gets what the panel leaves. A hidden strip keeps its size and answers messages all the same, as a page that keeps its context does.
 * @param startPx - How high the strip is at first.
 * @param kept - What the workspace keeps for the window after a reload; pass one window's to the next.
 * @example const { height, showReplay, show, window } = windowWithStrip()
 */
export function windowWithStrip(
  startPx = 258,
  kept: { record: KeptRecord } = { record: undefined },
) {
  const window = {
      stripPx: startPx,
      view: 'strip' as PanelView,
      isReplaysPanel: true,
      replay: 'shown' as 'shown' | 'leaving' | 'over',
      hasOneRow: true,
      /** What the resize commands move: the panel, an editor group instead, or nothing, as beside a floating window. */
      resizes: 'panel' as 'panel' | 'group' | 'nothing',
      groupPx: 0,
      /** How high the editor lets the strip get at most. */
      mostPx: Infinity,
      /** How high the window's editors are over a hidden panel; the window has 80 px more. */
      editorsPx: 1_000,
      /** Whether the pane above tells how high the window is now; else it goes on telling the height it had first. */
      isWindowTold: true,
      /** Whether the pane above is covered by another tab, and answers nothing. */
      isPaneCovered: false,
      /** Whether the pane above answers with the height it had before, for some frames after it comes back from behind another tab. */
      isPaneSlow: false,
      /** Runs once, while the pane above is asked for its height. */
      oncePaneRead: undefined as (() => void) | undefined,
      /** Runs once, while the editor is asked for its layout. */
      onceLayoutRead: undefined as (() => void) | undefined,
      /** Whether the panel stands at the side, where the pane above keeps its height. */
      isAtSide: false,
      /** Whether the page learns its new sizes one by one, a moment after the editor answered the command; until then it answers with the old one. */
      isPageSlow: false,
      /** Runs once, right after a command moved the panel and before a page told of it. */
      onceMoved: undefined as (() => void) | undefined,
      /** What has the keyboard; the panel's own commands can take it. */
      keyboard: 'chat' as 'chat' | 'panel' | 'editor',
    },
    ran: string[] = [],
    /** Each batch of commands, in order. */
    batches: string[][] = [],
    /** Where the keyboard stood after each batch. */
    keyboards: string[] = []
  /** What the page answers: the size it was drawn at last. */
  let pagePx = startPx,
    replay: StripSize['replay'],
    toldPanePx: number | undefined,
    /** What the pane answers until the editor laid it out again. */
    earlierPanePx: number | undefined
  const paneHeight = (): number =>
    window.editorsPx -
    (window.view && !window.isAtSide ? window.stripPx + 33 : 0) +
    window.groupPx
  const height = new ReplayPanelHeight({
    isStripShown: () => window.view === 'strip',
    isReplaysPanel: () => window.isReplaysPanel,
    isUntouched: async () => window.isReplaysPanel,
    yieldPanel: () => {
      window.isReplaysPanel = false
    },
    isReplayShown: () => window.replay === 'shown',
    isReplayOver: () => window.replay === 'over',
    hasOneRow: async () => {
      const { onceLayoutRead } = window
      window.onceLayoutRead = undefined
      onceLayoutRead?.()
      return window.hasOneRow
    },
    readPane: async () => {
      const pane = window.isPaneCovered
        ? undefined
        : {
            heightPx: earlierPanePx ?? paneHeight(),
            windowPx: window.isWindowTold ? window.editorsPx + 80 : 1_080,
          }
      const { oncePaneRead } = window
      window.oncePaneRead = undefined
      oncePaneRead?.()
      return pane
    },
    run: async (commands) => {
      const names = commands.map((command) =>
        typeof command === 'string' ? command : command.command,
      )
      batches.push(names)
      for (const command of commands) act(command)
      keyboards.push(window.keyboard)
    },
    noteOwnResize: async () => undefined,
    readRecord: () => kept.record,
    keepRecord: (record) => {
      kept.record = record
    },
  })
  /** Sends the page's report, as it does after each message and at each resize. */
  const report = (): void => {
    if (window.view === 'strip' && !window.isPageSlow) pagePx = window.stripPx
    height.noteStrip({
      heightPx: pagePx,
      widthPx: 1300,
      ...(replay ? { replay } : {}),
    })
  }
  /** Lets the page know the size it is drawn at now. */
  const resizePage = (): void => {
    const drawnPx = window.stripPx
    if (window.view !== 'strip' || pagePx === drawnPx) return
    if (!window.isPageSlow) {
      report()
      return
    }
    setImmediate(() => {
      pagePx = drawnPx
      report()
    })
  }
  /** Lets the pages on both sides of the border tell of a new height. */
  const tellHeights = (): void => {
    resizePage()
    if (window.isPaneCovered || paneHeight() === toldPanePx) return
    toldPanePx = paneHeight()
    height.notePaneHeight()
  }
  /** Puts a view in front of the panel, or hides the panel; the workspace tells of a strip that was hidden, and sends the view a message either way. */
  const show = (view: PanelView): void => {
    const wasShown = window.view === 'strip'
    window.view = view
    if (wasShown && view !== 'strip') {
      window.isReplaysPanel = false
      height.noteHidden()
    }
    report()
    tellHeights()
  }
  /** Does what the editor does at a command. */
  const act = (command: EditorCommand): void => {
    const name = typeof command === 'string' ? command : command.command
    ran.push(name.replace('workbench.action.', ''))
    if (name === 'workbench.action.closePanel') {
      show(undefined)
      window.keyboard = 'editor'
    }
    if (name === 'workbench.action.focusAuxiliaryBar') window.keyboard = 'chat'
    if (name === 'codebook.observedMoments.focus') {
      show('strip')
      if (!keepsKeyboard(command)) window.keyboard = 'panel'
    }
    const change = {
      'workbench.action.increaseViewHeight': 60,
      'workbench.action.decreaseViewHeight': -60,
    }[name]
    if (change === undefined) return
    if (window.resizes === 'group') window.groupPx += change
    if (window.resizes === 'panel' && window.view)
      window.stripPx = Math.min(window.mostPx, window.stripPx - change)
    const { onceMoved } = window
    window.onceMoved = undefined
    onceMoved?.()
    tellHeights()
  }
  return {
    height,
    kept,
    ran,
    batches,
    keyboards,
    window,
    show,
    /** Draws a replay's controls: its name, how high they need the page, and whether marks of operations stand among them. */
    showReplay: (open: string, neededPx: number, hasMarks = false): void => {
      replay = {
        open,
        neededPx,
        roomyPx: neededPx + 22,
        limitPx: hasMarks ? 205 : 145,
      }
      report()
    },
    /** Leaves the replay: its page shows none any more. */
    endReplay: (): void => {
      replay = undefined
      window.replay = 'over'
      report()
    },
    /** Drags the panel's border, as a learner does. */
    drag: (stripPx: number): void => {
      window.stripPx = stripPx
      if (window.view === 'strip') report()
      tellHeights()
    },
    /** Puts another tab in front of the pane above the panel, or takes it away again, which the editor tells the workspace. */
    coverPane: (isCovered: boolean): void => {
      window.isPaneCovered = isCovered
      if (window.isPaneSlow && !isCovered) {
        earlierPanePx = toldPanePx
        setTimeout(() => {
          earlierPanePx = undefined
          tellHeights()
        }, 20)
      }
      height.notePaneHeight()
    },
    /** Makes the window higher or lower, which the editors above the panel follow. */
    resizeWindow: (changePx: number): void => {
      window.editorsPx += changePx
      tellHeights()
    },
  }
}
