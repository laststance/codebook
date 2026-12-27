/**
 * Says whether a path has a segment that a server reads as a step in the path (`.` or `..`) and not as a name.
 * Called for a declared path that takes values, and again once they stand in it ({@link fillCarriedValues}).
 * @param path - The path, its query included.
 * @example hasDotSegment('/items/./archive') // => true
 */
export function hasDotSegment(path: string): boolean {
  const [route = ''] = path.split('?', 1)
  return route.split('/').some((segment) => /^\.{1,2}$/.test(segment))
}
