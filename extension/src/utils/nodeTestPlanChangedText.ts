/**
 * Words the refusal of a node-test launch whose plan, made before the run's history began, no longer holds right before the launch: one sentence for a Vitest run and a Bun run, naming the cited test and what changed.
 * Called by {@link prepareNodeTestLaunch} (the Vitest root, its config or the root claim changed), by {@link prepareBunTestLaunch} (the working folder, its bunfig.toml, the test's path or the Bun changed), by its {@link verifyBunTestFile} after Codebook looked for Bun again, right before Bun starts and at a Bun test's hold once no pause holds it (the test file's path or bytes changed), by its {@link verifyBunTestWorkingFolder} right before Bun starts (the working folder or its bunfig.toml changed), and by {@link nodeTestBunHelp}, which lists it with placeholders, so the help and the run word it alike.
 * @param testFile - The cited test, repository-relative.
 * @param what - What changed, as one clause.
 * @returns The refusal's sentence.
 * @example
 * nodeTestPlanChangedText('packages/app/test/slug.test.ts', 'the Bun found is now 1.4.6, not 1.4.5')
 * // => "node-test's plan for packages/app/test/slug.test.ts changed while the run was preparing (the Bun found is now 1.4.6, not 1.4.5); start the test again."
 */
export function nodeTestPlanChangedText(
  testFile: string,
  what: string,
): string {
  return `node-test's plan for ${testFile} changed while the run was preparing (${what}); start the test again.`
}
