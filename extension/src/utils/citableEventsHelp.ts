import { CITABLE_EVENTS_MINIMUM_API } from '../constants'

/**
 * Words how a chat finds the sequences its saved explanation cites, without reading a history's whole events list ({@link listCitableEvents}).
 * Called by the save section of each profile's help.
 * @param historyUri - The field of the run resource that holds the history's address.
 * @param listed - What the list holds for this profile.
 * @returns Two sentences.
 * @example citableEventsHelp('bashScript.historyUri', 'every stop and the end')
 */
export function citableEventsHelp(historyUri: string, listed: string): string {
  return `Read ${historyUri}: its citableEvents (since API ${CITABLE_EVENTS_MINIMUM_API}) list ${listed}, each with the sequence a step cites and a stop also with its sourceHash. Read /events at the same address only for output you want to cite.`
}
