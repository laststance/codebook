import { readResourcePage } from './readResourcePage'

/**
 * Reads every page of a resource by following `nextUri` and parses the joined content, for a test that asks what a chat finds there.
 * @param service - The service that serves it.
 * @param uri - The resource's address.
 * @returns The parsed content and how many pages held it.
 * @example const { value } = await readWholeResource(service, 'codebook://node-history')
 */
export async function readWholeResource(
  service: Parameters<typeof readResourcePage>[0],
  uri: string,
): Promise<{ value: unknown; pages: number }> {
  let page = await readResourcePage(service, uri)
  let content = page.content
  let pages = 1
  while (page.nextUri) {
    page = await readResourcePage(service, page.nextUri)
    content += page.content
    pages++
  }
  return { value: JSON.parse(content), pages }
}
