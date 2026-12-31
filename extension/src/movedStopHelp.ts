/** What a chat has to know of every run in which the debugger can move a stop: which of the two lines is the stop's. */
const MOVED_STOP_RULE =
  'A debugger that cannot stop at the declared place takes the next one that can. On a later line of the same statement (the element behind return (, or a chain of calls behind await, for example) that is your stop:'

/**
 * What a chat reads of a stop that the debugger moved to another line, in the help of the runs that share one debugger.
 * Why it exists: the first line of a chain of calls often cannot stop, and the chat then has to name the line the server or the script stood on, not the one it declared.
 * Read by {@link nodeServerHelp} and {@link nodeScriptHelp}; the rule is {@link createStatementLineRule}.
 */
export const MOVED_STOP_HELP = [
  `${MOVED_STOP_RULE} stops[] shows declaredLine and boundLine once the file is loaded, and the pause and its record show line, where it stood, and declaredLine. Name line to the learner.`,
  'In another statement it is not. A start that ends with RUNTIME_FAILED "Declared breakpoint … is bound at …" names the place to declare; otherwise stops[] and the pause say so in heldBecause, with that place. Such a stop holds, also one that would go on by itself, nothing of it is recorded, and you continue it.',
]

/**
 * The same for a test, whose stops are listed once they paused.
 * Read by the help of the `node-test` profile.
 */
export const MOVED_TEST_STOP_HELP = `${MOVED_STOP_RULE} nodeTest.stops[], the stop's own answer and the saved history show line, where it stood, and declaredLine. Name line to the learner. A place in another statement is not: the refusal names it. The first stop then ends the run, a later one is left out (sequence).`

/**
 * The same for a Chrome extension run.
 * Read by {@link chromeExtensionHelp}.
 */
export const MOVED_EXTENSION_STOP_HELP = `${MOVED_STOP_RULE} chromeExtension.stops.captured shows line, where it stood, and declaredLine. Name line to the learner. A stop that the debugger can only put into another statement is not set (STOP_NOT_BOUND): declare a line there in a new run.`
