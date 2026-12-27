/** The Learning summary while it shows a replay, beside the source or below the application. */
const SUMMARY_PAGE = 'body[data-replay=true]:not(.moments-only)'

/**
 * The layout of a replay's controls at the foot of the Learning summary, while the bottom panel does not show them: the narrow form of the low strip ({@link REPLAY_STRIP_STYLES}) at every width, in three rows of 28 px. Part of {@link STUDY_STYLES}.
 * Why so low: below the application the summary is about 370 px high, and the explanation needs the room.
 */
export const SUMMARY_TRANSPORT_STYLES = `/* The replay's controls in the Learning summary: buttons and time, the slider, the moment. */
${SUMMARY_PAGE} #recording-transport{display:flex;flex-wrap:wrap;align-items:center;column-gap:12px;padding:4px 16px}${SUMMARY_PAGE} #recording-transport>*{flex:0 0 100%;min-width:0}
${SUMMARY_PAGE} .playback-row{gap:2px 6px;margin-bottom:2px}${SUMMARY_PAGE} .playback-row button{min-height:28px;padding:2px 8px;font-size:13px}${SUMMARY_PAGE} .playback-row #playback-position{margin-left:auto;line-height:28px}${SUMMARY_PAGE} .playback-row #playhead{min-height:24px;margin:0}${SUMMARY_PAGE} .timeline-track{order:1;flex:0 0 100%}
${SUMMARY_PAGE} .playback-events button{min-width:28px;font-size:0}${SUMMARY_PAGE} .playback-events button::before{font-size:14px;content:'‹' / ''}${SUMMARY_PAGE} .playback-events :is(#next-event,#next-operation)::before{content:'›' / ''}
/* The moment's name takes the room the others leave; its tooltip keeps it whole. The row has no box of its own, so that a refused move can stand above the controls. */
${SUMMARY_PAGE} .playback-status-row{display:contents}${SUMMARY_PAGE} .playback-status-row>*{flex:none;margin:0}${SUMMARY_PAGE} .playback-status-row>:is(#recorded-moment,#recording-status:not(.visually-hidden)){flex:1 1 120px;min-width:0;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
${SUMMARY_PAGE} #playback-options>summary{min-height:28px;padding:5px 0}${SUMMARY_PAGE} .playback-status-row>#playback-options[open]{flex-basis:100%;padding:0}
/* The transport stands at the foot of the page and grows upward, so what is told now and then stands above the controls and moves none of them. */
${SUMMARY_PAGE} .playback-status-row>#recorded-moment:not(:empty)+#recording-status:not(.visually-hidden){order:-1;flex:0 0 100%;white-space:normal}${SUMMARY_PAGE} #recording-transport>:is(#playback-pending,#playback-reason,#playback-hint,#operation-caption):not(:empty){order:-1;margin:0 0 4px}
${SUMMARY_PAGE} #recording-transport>#playback-show-variables{order:-1;flex:none;min-height:28px;margin:0 0 4px;padding:2px 8px;font-size:12px}
${SUMMARY_PAGE} .first-execution-note{order:-1;margin:0;font-size:12px}${SUMMARY_PAGE} .first-execution-note summary{display:inline-block;min-height:24px;padding:3px 0}${SUMMARY_PAGE} .first-execution-note details:not([open]){flex:none}${SUMMARY_PAGE} .first-execution-note:not(:has([open])){flex-wrap:nowrap}${SUMMARY_PAGE} .first-execution-note:not(:has([open]))>#first-execution-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
`
