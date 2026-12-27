/** Below this width the timeline of the strip has a row of its own; a replay with operations, whose buttons are wider, needs more. */
const STRIP_ONE_ROW_MIN_WIDTH_PX = 700
const STRIP_OPERATIONS_ONE_ROW_MIN_WIDTH_PX = 830
/** Below this width the event and operation buttons show a sign instead of their words, which their tooltips keep. */
const STRIP_WORDS_MIN_WIDTH_PX = 560
/** Below this width the slider's tooltip has room for two actions beside each other, not three. */
const STRIP_THREE_KEY_COLUMNS_MIN_WIDTH_PX = 720
/** The row the editor draws above the page in the bottom panel (33 px measured in VS Code 1.151.1). */
const PANEL_TITLE_ROW_PX = 35
/** How high the panel may be with the editor's row, and how much more marks of operations may take. */
const PANEL_LIMIT_PX = 180
const MARKS_EXTRA_PX = 60

/** The heights the strip aims at, which its page reports and {@link ReplayPanelHeight} follows. */
export const REPLAY_STRIP_AIMS = {
  /** One line of 12 px text with the gap above it. */
  sentencePx: 22,
  limitPx: PANEL_LIMIT_PX - PANEL_TITLE_ROW_PX,
  limitWithMarksPx: PANEL_LIMIT_PX + MARKS_EXTRA_PX - PANEL_TITLE_ROW_PX,
}

/**
 * The layout of the replay's controls in the bottom panel, the low strip of region 2 of the approved image: the controls with the timeline and the time in one row, then the name of the moment with what belongs to it, then the sentences that come now and then. Part of {@link STUDY_STYLES}.
 * Why it has rules of its own: {@link ReplayPanelHeight} makes the panel as low as the lowest control allows, 180 px with the editor's own title row, so every control stands in the first two rows and a row is 28 px high. The Learning summary has rules of its own ({@link SUMMARY_TRANSPORT_STYLES}).
 */
export const REPLAY_STRIP_STYLES = `/* The replay's controls in the bottom panel: every control in the first rows, sentences below them. */
body.moments-only[data-replay=true]{padding:6px 16px}body.moments-only #recording-transport{display:flex;flex-wrap:wrap;align-items:center}body.moments-only[data-replay=true] #recording-transport{border-bottom:0}body.moments-only #recording-transport>*{flex:0 0 100%;min-width:0}
body.moments-only .playback-row{gap:4px 6px;align-items:flex-end}body.moments-only .playback-row button{min-height:28px;padding:2px 8px;font-size:13px}body.moments-only .playback-row #playback-position{line-height:28px}body.moments-only .playback-row #playhead{min-height:24px;margin:0}body.moments-only .timeline-track{min-width:180px}
body.moments-only[data-replay=true] .playback-status-row{flex-wrap:wrap;align-items:center;gap:4px 12px;margin-top:4px}body.moments-only[data-replay=true] .playback-status-row>*{flex:none;margin:0}body.moments-only[data-replay=true] .playback-status-row :is(button,#show-learning-summary,#playback-show-variables){min-height:28px;margin:0;padding:2px 8px;font-size:12px}
/* The moment's name takes the room the others leave and is cut before it pushes one of them into another line; its tooltip keeps it whole. A refused move is told below, whole. */
body.moments-only[data-replay=true] .playback-status-row>:is(#recorded-moment,#recording-status:not(.visually-hidden)){flex:1 1 160px;min-width:0;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}body.moments-only[data-replay=true] .playback-status-row>#recorded-moment:not(:empty)+#recording-status:not(.visually-hidden){order:1;flex:0 0 100%;white-space:normal}
body.moments-only[data-replay=true] .playback-status-row>#application-covered-remedy{order:1;flex-basis:100%}body.moments-only #playback-options>summary{min-height:28px;padding:5px 0}body.moments-only[data-replay=true] .playback-status-row>#playback-options[open]{order:2;flex-basis:100%;padding:0}body.moments-only #playback-options[open]>p{display:inline;margin:0 8px}
body.moments-only #recording-transport>:is(#playback-pending,#playback-reason,#playback-hint,#operation-caption):not(:empty){order:1;margin:4px 0 0}body.moments-only .first-execution-note{order:1;margin:4px 0 0;font-size:12px}body.moments-only .first-execution-note summary{display:inline-block;min-height:24px;padding:3px 0}body.moments-only .first-execution-note details:not([open]){flex:none}
/* The slider's tooltip names six keys: it is set smaller here, so that it stands below the row it belongs to and not over it. Where three columns would break a name, each two actions that belong together share a line, so that the tooltip stays low enough to leave the slider free also below the marks of operations; a name that finds no room goes on in a second line and is never cut. */
body.moments-only .shortcut-tooltip{padding:3px 8px;font-size:11px;line-height:16px}body.moments-only .shortcut-tooltip>div{padding:0}body.moments-only .shortcut-tooltip kbd{min-width:16px;padding:0 3px;line-height:12px}body.moments-only .shortcut-tooltip-wide{width:min(700px,100vw - 16px);columns:3;column-gap:12px}
@media(max-width:${STRIP_THREE_KEY_COLUMNS_MIN_WIDTH_PX - 1}px){body.moments-only .shortcut-tooltip-wide{display:grid;grid-template-columns:auto auto;gap:0 12px}body.moments-only .shortcut-tooltip-wide>div:not(:has(kbd)){grid-column:1/-1}}
@media(max-width:${STRIP_ONE_ROW_MIN_WIDTH_PX - 1}px){body.moments-only .timeline-track{order:1;flex-basis:100%}}
@media(max-width:${STRIP_OPERATIONS_ONE_ROW_MIN_WIDTH_PX - 1}px){body.moments-only .playback-row:has(#playback-events:not([hidden])>#next-operation:not([hidden]))>.timeline-track{order:1;flex-basis:100%}}
@media(max-width:${STRIP_WORDS_MIN_WIDTH_PX - 1}px){body.moments-only .shortcut-tooltip-wide{gap:0 6px;padding:3px 4px;font-size:10.5px}body.moments-only .shortcut-tooltip-wide kbd{padding:0 2px}body.moments-only .shortcut-tooltip-wide span{margin-right:0}body.moments-only[data-replay=true]{padding:6px 12px}body.moments-only .playback-events button{min-width:28px;font-size:0}body.moments-only .playback-events button::before{font-size:14px;content:'‹' / ''}body.moments-only .playback-events :is(#next-event,#next-operation)::before{content:'›' / ''}body.moments-only[data-replay=true] .playback-status-row>:is(#recorded-moment,#recording-status:not(.visually-hidden)){flex-basis:calc(100% - 150px)}body.moments-only .first-execution-note:not(:has([open])){flex-wrap:nowrap}body.moments-only .first-execution-note:not(:has([open]))>#first-execution-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}
`
