import { RUST_SUMMARY_NESTING_LIMIT } from '../constants'

/**
 * The Python source that bounds how deeply rustc's LLDB formatters nest one summary; the real debugger (`lldb-dap` of LLVM 21.0.0 with toolchain 1.100.0) verified the wrapper's shape, and the SHA-256 that `rustSummaryBound.test.ts` pins names the source a native check verifies.
 * It wraps `lldb_providers.aggregate_field_summary`, which builds a struct's summary from the summary of every field with no limit on nesting and follows references: past {@link RUST_SUMMARY_NESTING_LIMIT} levels each field reads `…` (written `…` inside the Python string, so the source stays ASCII). The wrapper is a generator, so it changes nothing when that function does not exist (older and future toolchains), is no generator function (a toolchain whose function returns a string or a list), or is already wrapped. It holds no double quote and no backslash besides that escape.
 */
export const RUST_SUMMARY_BOUND_SOURCE = `import inspect
import sys
def _codebook_bound_rust_summaries(limit):
    providers = sys.modules.get('lldb_providers')
    original = getattr(providers, 'aggregate_field_summary', None)
    if original is None or getattr(original, 'codebook_bound', False):
        return
    if not inspect.isgeneratorfunction(original):
        return
    state = {'depth': 0}
    def bounded(valobj, _dict):
        if state['depth'] >= limit:
            for _ in range(valobj.GetNumChildren()):
                yield '\\u2026'
            return
        state['depth'] += 1
        try:
            for item in original(valobj, _dict):
                yield item
        finally:
            state['depth'] -= 1
    bounded.codebook_bound = True
    providers.aggregate_field_summary = bounded
_codebook_bound_rust_summaries(${RUST_SUMMARY_NESTING_LIMIT})
`

/**
 * Builds the LLDB init command that runs {@link RUST_SUMMARY_BOUND_SOURCE} in the debugger's Python: one line, `script exec(` with the source as one JSON string literal (which Python reads as the same string), then `)`.
 *
 * Why it exists: without the bound, the toolchain's formatters can take minutes to summarize one local that owns a large graph of references (a parsed program), and `lldb-dap` answers no other request meanwhile, so neither the editor's Variables view nor a `continue` is served.
 * Called by {@link OwnedRustTestRun} only when the launch imports the toolchain's formatters, as the command right after theirs.
 *
 * @returns The init command.
 * @example
 * rustSummaryBoundCommand() // => 'script exec("import inspect\\nimport sys\\ndef _codebook_bound_rust_summaries(limit):\\n …")'
 */
export function rustSummaryBoundCommand(): string {
  return `script exec(${JSON.stringify(RUST_SUMMARY_BOUND_SOURCE)})`
}
