// Required by Node before every other module of a node or tsx launch: `node --inspect-brk=127.0.0.1:0 --require <this file> [--import <Codebook's request-context preload>] [--import <the repository's tsx>] <entry>` ({@link launchCommandOf}). Its one effect turns V8's baseline compiler off before the application's code runs, so a stop inside a callback pauses (Cycle 0168, Issue 423).
// A CommonJS preload, never an `--import`: a plain CommonJS entry with no `--import` keeps Node's synchronous start, where a top-level `process.nextTick` runs before a promise callback.
// It imports only Node's built-in modules and the runtime constants: Node loads it into the learner's process, where no extension module exists.
import { setFlagsFromString } from 'node:v8'

import { V8_BASELINE_TIER_OFF_FLAG } from './constants'

setFlagsFromString(V8_BASELINE_TIER_OFF_FLAG)
