import type { SwiftTestIdentity } from '../swiftTestRuntimeTypes'

/**
 * Picks out of a declaration, a live view or a saved header the fields that name the test and the way it is built.
 *
 * Why it exists: the two adapters name a test differently, and the question to the learner, the run resource and the saved replay must name it alike.
 * Called by {@link OwnedSwiftTestRun}, {@link buildSwiftTestHistoryHeader}, {@link swiftTestStorageDescriptor} and {@link projectSwiftTestState}.
 * @param source - Anything that carries these fields.
 * @returns The fields of its adapter, and no others.
 * @example swiftTestIdentityOf(configuration) // => { adapter: 'swift-package', packageRoot: '.', testName: 'PriceTests.DiscountTests/testCutsPrice' }
 */
export function swiftTestIdentityOf(
  source: SwiftTestIdentity,
): SwiftTestIdentity {
  if (source.adapter === 'swift-package') {
    const { adapter, packageRoot, testName } = source
    return { adapter, packageRoot, testName }
  }
  const { adapter, command, testFile, testName, testLine } = source
  return { adapter, command, testFile, testName, testLine }
}
