import { readResource } from '../../resources'

/**
 * Reads one page of a resource of the service, as a chat's one tool answer.
 * Used by {@link readWholeResource} and by the tests of the pages themselves.
 * @param service - The service that serves it.
 * @param uri - The resource's address, or a page's `nextUri`.
 * @returns The page object its text holds.
 * @throws When the resource is no JSON.
 * @example (await readResourcePage(service, 'codebook://node-history')).complete // => true
 */
export async function readResourcePage(
  service: Parameters<typeof readResource>[0],
  uri: string,
) {
  const resource = await readResource(service, uri)
  if (!('text' in resource)) throw new Error(`${uri} did not return JSON.`)
  return JSON.parse(resource.text) as {
    sourceUri: string
    content: string
    complete: boolean
    nextUri?: string
    totalBytes: number
  }
}
