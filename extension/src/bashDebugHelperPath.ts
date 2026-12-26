import { join } from 'node:path'

/**
 * The debugger's half that runs inside the learner's Bash (`src/assets/codebook-debug.bash`), read through `BASH_ENV`.
 * Why this module sits at the top of `src`: `dist/` lies beside `src/assets/` both in a checkout and in the installed extension, where every module is part of `dist/extension.js`.
 * Read by {@link BashDebugServer} when it starts a script.
 * @example spawn('/bin/bash', ['scripts/check'], { env: { BASH_ENV: BASH_DEBUG_HELPER } })
 */
export const BASH_DEBUG_HELPER = join(
  __dirname,
  '..',
  'src',
  'assets',
  'codebook-debug.bash',
)
