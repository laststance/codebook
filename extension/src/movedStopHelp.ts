/**
 * What a chat reads of a stop that the debugger moved to another line, in the help of the runs that share one debugger.
 * Why it exists: the first line of a chain of calls often cannot stop, and the chat then has to name the line the server or the script stood on, not the one it declared.
 * Read by {@link nodeServerHelp} and {@link nodeScriptHelp}; the rule is {@link createStatementLineRule}.
 */
export const MOVED_STOP_HELP = [
  'A debugger that cannot stop at the declared place takes the next one that can. On a later line of the same statement (a chain of calls behind await, for example) that is your stop: stops[] shows declaredLine and boundLine once the file is loaded, and the pause and its record show line, where it stood, and declaredLine. Name line to the learner.',
  'In another statement it is not. A start that ends with RUNTIME_FAILED "Declared breakpoint … is bound at …" names the place to declare; otherwise stops[] and the pause say so in heldBecause, with that place. Such a stop holds, also one that would go on by itself, nothing of it is recorded, and you continue it.',
]
