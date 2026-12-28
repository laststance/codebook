/**
 * Words what a chat tells the learner about a replay after its save: what the recording lacks, and nothing worse of an entry without a step.
 * Why it exists: only what was not recorded makes a replay partial. A chat that took the list of entries without a step for a demand wrote a step for every stop, also where it had nothing to say.
 * Called by the save section of each profile's help.
 * @param member - The member of the run resource that holds the run (`rustTest`).
 * @returns The sentences.
 * @example keptReplayHelp('rustTest')
 */
export function keptReplayHelp(member: string): string {
  return `Read the run resource again before you say that the replay is saved. Tell the learner each part that ${member}.captureMissing names: the recording lacks it, it alone makes the replay partial, and only a new run adds it. ${member}.learningCoverage reads saved once an explanation is saved, whatever it cites. ${member}.learningMissing lists the recorded entries without a step, as information: add a step only where the explanation gains from it.`
}
