/** Maximum number of CLI arguments a `node-script` declaration may pass after the verified entry file. */
export const NODE_SCRIPT_MAX_ARGS = 32

/** Maximum UTF-16 character length of a single `node-script` CLI argument. */
export const NODE_SCRIPT_ARG_MAX_CHARS = 1_024

/** Maximum total UTF-8 byte length across all `node-script` CLI arguments combined. */
export const NODE_SCRIPT_ARGS_MAX_BYTES = 8_192

/** Maximum character length of the complete redacted CLI arguments preview in the `node-script` confirmation modal. */
export const NODE_SCRIPT_MODAL_ARGS_PREVIEW_MAX_CHARS = 1_024

/** Header format version for a `node-script` history storing `argCount` (with optional `library`, never raw `args`). */
export const NODE_SCRIPT_HISTORY_ARGS_FORMAT_VERSION = 3

/** Minimum MCP API version supporting explicit `loader: "node"` on `.ts`/`.mts`/`.cts` and bounded CLI `args` in `node-script`. */
export const NODE_SCRIPT_ARGS_MINIMUM_API = '1.55'
