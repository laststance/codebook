/**
 * Words the refusal of a Bun test whose process runs in another folder than its working folder when the debugger is bound, so the run ends at once naming the cause and the folder instead of at the attach's budget with a timeout that names neither.
 *
 * Why it exists: Bun has no entry pause like Vitest's `--inspect-brk`, so Bun loads the test file, the modules it imports and the `bunfig.toml` preloads while the debugger attaches, and the binding confirms the test process by its process group and its working folder. A `process.chdir()` at load time leaves a process Codebook cannot confirm as the run's, and every later read finds the same folder.
 * Called by {@link OwnedNodeTestRun} when the binding of an `adapter: "bun-test"` run reads such a folder, or its read of the folder once the test reached the hold does, and by {@link nodeTestBunHelp}, which lists it with placeholders, so the help and the run word it alike.
 * @param seenFolder - Where the test process runs: its repository-relative path (`.` at the root), or `a folder outside the repository`.
 * @param workingFolder - The working folder the test was started in, repository-relative (`.` at the root).
 * @returns The refusal's sentence.
 * @example
 * bunTestFolderChangedText('packages/app/test/fixtures', 'packages/app')
 * // => "The Bun test's process changed its working folder while the test file loaded (…): it runs in packages/app/test/fixtures instead of its working folder packages/app, so Codebook cannot confirm that the debugger belongs to this run and did not run the test. …"
 */
export function bunTestFolderChangedText(
  seenFolder: string,
  workingFolder: string,
): string {
  return `The Bun test's process changed its working folder while the test file loaded (process.chdir() in the test file, in a module it imports or in a bunfig.toml preload): it runs in ${seenFolder} instead of its working folder ${workingFolder}, so Codebook cannot confirm that the debugger belongs to this run and did not run the test. Cite a test that keeps its working folder while its file loads, and start it with a new key.`
}
