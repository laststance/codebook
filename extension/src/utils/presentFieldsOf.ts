/**
 * Copies the named fields a view has and leaves out the ones it lacks, so that an answer gains no empty key.
 * Why: the run resource names a fact only for a run that has it, and an agent reads an absent key as "not for this run". Called by {@link StudyService.state} and the functions that make its fields.
 * @param view - The view, if there is one.
 * @param fields - The fields to copy, in the order the answer lists them.
 * @returns The fields that hold something.
 * @example
 * presentFieldsOf({ nextVersion: '16.1.0', apiServer: undefined }, 'nextVersion', 'apiServer') // => { nextVersion: '16.1.0' }
 * presentFieldsOf(undefined, 'nextVersion') // => {}
 */
export function presentFieldsOf<View extends object, Field extends keyof View>(
  view: View | undefined,
  ...fields: Field[]
): Partial<Pick<View, Field>> {
  const present: Partial<Pick<View, Field>> = {}
  if (!view) return present
  for (const field of fields) if (view[field]) present[field] = view[field]
  return present
}
