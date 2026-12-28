import {
  RUST_SUMMARY_LIST_LIMIT,
  RUST_SUMMARY_NESTING_LIMIT,
  RUST_SUMMARY_TEXT_LIMIT,
} from '../constants'

/**
 * The Python source that bounds what rustc's LLDB formatters read for one summary; the real debugger (`lldb-dap` of LLVM 21.0.0 with toolchains 1.98.1 and 1.100.0) verified it, and the SHA-256 that `rustSummaryBound.test.ts` pins names the source a native check verifies.
 *
 * Nesting: it wraps `lldb_providers.aggregate_field_summary`, which builds a struct's summary from the summary of every field with no limit on nesting and follows references: past {@link RUST_SUMMARY_NESTING_LIMIT} levels each field reads `…`. That wrapper is a generator, so it changes nothing when the function does not exist (older and future toolchains), is no generator function (a toolchain whose function returns a string or a list), or is already wrapped.
 *
 * Length: a variable the program has not assigned yet holds whatever lay in that memory, and its length can read as billions. The formatters believe it and read on for minutes. So a text is read up to {@link RUST_SUMMARY_TEXT_LIMIT} bytes, an `OsString` or a path, which is read byte by byte, up to {@link RUST_SUMMARY_LIST_LIMIT}, and a longer one ends in `…`; a hash table whose counts no real table can have reads as empty. Only reads that the formatters themselves make are bounded.
 *
 * `…` is written `\u2026` inside the Python strings, so the source stays ASCII; it holds no double quote and no backslash besides that escape.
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
def _codebook_whole_characters(data):
    for cut in range(4):
        try:
            data[:len(data) - cut].decode('utf-8')
            return data[:len(data) - cut]
        except UnicodeDecodeError:
            pass
    return data
def _codebook_bound_rust_texts(limit):
    process = getattr(sys.modules.get('lldb'), 'SBProcess', None)
    original = getattr(process, 'ReadMemory', None)
    if original is None or getattr(original, 'codebook_bound', False):
        return
    def bounded(self, address, size, error):
        reader = sys._getframe(1).f_globals.get('__name__')
        if size <= limit or reader != 'lldb_providers':
            return original(self, address, size, error)
        data = original(self, address, limit, error)
        if not data:
            return data
        return _codebook_whole_characters(data) + '\\u2026'.encode('utf-8')
    bounded.codebook_bound = True
    process.ReadMemory = bounded
def _codebook_bound_rust_lists(limit):
    providers = sys.modules.get('lldb_providers')
    lldb = sys.modules.get('lldb')
    original = getattr(providers, 'vec_to_string', None)
    if original is None or lldb is None or getattr(original, 'codebook_bound', False):
        return
    def bounded(vec):
        if vec.GetNumChildren() <= limit:
            return original(vec)
        error = lldb.SBError()
        address = vec.GetChildAtIndex(0).GetLoadAddress()
        data = vec.GetProcess().ReadMemory(address, limit, error)
        if not data or not error.Success():
            return '<error: invalid length>'
        return _codebook_whole_characters(data).decode('utf-8', 'replace') + '\\u2026'
    bounded.codebook_bound = True
    providers.vec_to_string = bounded
def _codebook_check_rust_tables():
    providers = sys.modules.get('lldb_providers')
    table_provider = getattr(providers, 'StdHashMapSyntheticProvider', None)
    original = getattr(table_provider, 'update', None)
    if original is None or not hasattr(table_provider, 'table'):
        return
    if getattr(original, 'codebook_bound', False):
        return
    def checked(self):
        table = self.table().GetChildMemberWithName('table')
        mask = table.GetChildMemberWithName('bucket_mask').GetValueAsUnsigned()
        items = table.GetChildMemberWithName('items').GetValueAsUnsigned()
        if mask & (mask + 1) or items > mask + 1:
            self.size = 0
            self.valid_indices = []
            return
        return original(self)
    checked.codebook_bound = True
    table_provider.update = checked
_codebook_bound_rust_summaries(${RUST_SUMMARY_NESTING_LIMIT})
_codebook_bound_rust_texts(${RUST_SUMMARY_TEXT_LIMIT})
_codebook_bound_rust_lists(${RUST_SUMMARY_LIST_LIMIT})
_codebook_check_rust_tables()
`

/**
 * Builds the LLDB init command that runs {@link RUST_SUMMARY_BOUND_SOURCE} in the debugger's Python: one line, `script exec(` with the source as one JSON string literal (which Python reads as the same string), then `)`.
 *
 * Why it exists: without the bounds, the toolchain's formatters can take minutes to summarize one local that owns a large graph of references (a parsed program), or that the program has not assigned yet, and `lldb-dap` answers no other request meanwhile, so neither the editor's Variables view nor a `continue` is served.
 * Called by {@link OwnedRustTestRun} only when the launch imports the toolchain's formatters, as the command right after theirs.
 *
 * @returns The init command.
 * @example
 * rustSummaryBoundCommand() // => 'script exec("import inspect\\nimport sys\\ndef _codebook_bound_rust_summaries(limit):\\n …")'
 */
export function rustSummaryBoundCommand(): string {
  return `script exec(${JSON.stringify(RUST_SUMMARY_BOUND_SOURCE)})`
}
