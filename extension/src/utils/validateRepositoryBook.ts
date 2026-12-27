import {
  BOOK_INPUT_LIMIT_BYTES,
  BOOK_REVISION_LIMIT_BYTES,
  BOOK_SCHEMA_VERSION_V2,
} from '../constants'
import type { WorkspaceKey } from '../domainTypes'
import {
  repositoryBookSchema,
  repositoryBookV2Schema,
  type BookRevision,
  type RepositoryBook,
} from '../repositorySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { bookIntentDigest } from './bookIntentDigest'
import { isIntactSource } from './isIntactSource'

type ArticleNode = BookRevision['document']['nodes'][number]

/**
 * Refuses a revision whose content, original intent or size is not what was published; called by {@link validateRepositoryBook} for each revision.
 * @param revision - The retained revision.
 * @param bookId - The book it belongs to, part of its intent.
 * @throws When its hash or its intent digest changed, or its document or the revision is larger than a published one can be.
 * @example assertRevisionBytes({ ...revision, publishedAt: '2030-01-01T00:00:00.000Z' }, 'architecture') // throws 'Book revision or original intent hash changed.'
 */
function assertRevisionBytes(revision: BookRevision, bookId: string): void {
  const { hash, ...content } = revision
  if (
    sha256(JSON.stringify(content)) !== hash ||
    bookIntentDigest({
      bookId,
      key: revision.key,
      expectedRevision: revision.expectedRevision,
      document: revision.document,
    }) !== revision.inputDigest
  )
    throw new Error('Book revision or original intent hash changed.')
  if (
    Buffer.byteLength(JSON.stringify(revision.document)) >
      BOOK_INPUT_LIMIT_BYTES ||
    Buffer.byteLength(JSON.stringify(revision)) > BOOK_REVISION_LIMIT_BYTES
  )
    throw new Error(
      'Retained book exceeds its document or revision byte limit.',
    )
}

/**
 * Gives the copied sources of a revision by path once each is intact and has its one acquisition receipt; called by {@link validateRepositoryBook} before the citations are checked against them.
 * @param revision - The retained revision.
 * @returns The sources by path.
 * @throws When a source is listed twice, its bytes changed, or its receipt is missing or out of order.
 * @example intactSourcesOf(revision).get('src/server.ts')?.lineCount // => 485
 */
function intactSourcesOf(
  revision: BookRevision,
): ReadonlyMap<string, BookRevision['sources'][number]> {
  const sources = new Map(
    revision.sources.map((source) => [source.path, source]),
  )
  if (
    sources.size !== revision.sources.length ||
    revision.sourceChecks.length !== sources.size
  )
    throw new Error('Book has duplicate sources or missing acquisition checks.')
  // Copied source is authoritative even when the current workspace has drifted.
  for (const source of revision.sources) {
    if (!isIntactSource(source))
      throw new Error(`Retained source bytes changed: ${source.path}`)
    const checks = revision.sourceChecks.filter(
      (check) => check.path === source.path && check.hash === source.hash,
    )
    if (checks.length !== 1 || checks[0]!.acquiredAt > checks[0]!.checkedAt)
      throw new Error(`Invalid source acquisition receipt: ${source.path}`)
  }
  return sources
}

/**
 * Refuses a node that cites lines its revision holds no copy of; called by {@link validateRepositoryBook} for each node.
 * @param node - The article node.
 * @param sources - The revision's copied sources ({@link intactSourcesOf}).
 * @throws When a citation names no copied source, another hash of it, or a line past its end.
 * @example assertNodeCitations(node, new Map()) // throws 'Invalid source citation for overview: src/server.ts'
 */
function assertNodeCitations(
  node: ArticleNode,
  sources: ReturnType<typeof intactSourcesOf>,
): void {
  for (const anchor of node.anchors) {
    const source = sources.get(anchor.path)
    if (
      !source ||
      source.hash !== anchor.hash ||
      anchor.endLine > source.lineCount
    )
      throw new Error(`Invalid source citation for ${node.id}: ${anchor.path}`)
  }
}

/**
 * Refuses a node whose links to saved observations are not bound exactly once, each to the node's own learning item; called by {@link validateRepositoryBook} for each node.
 * @param revision - The revision that holds the bindings.
 * @param node - The article node.
 * @param identity - The node's learning identity.
 * @throws When a link has no binding or several, a configured observation belongs to another item, or a runtime alias has no observation of its first cited source.
 * @example assertNodeObservations({ ...revision, observations: [] }, node, 'repository/architecture/overview') // throws 'Missing exact observation binding for overview.'
 */
function assertNodeObservations(
  revision: BookRevision,
  node: ArticleNode,
  identity: string,
): void {
  const bindings = revision.observations.filter(
    (binding) => binding.nodeId === node.id,
  )
  for (const [linkIndex, link] of node.observations.entries()) {
    const matches = bindings.filter(
      (binding) =>
        binding.linkIndex === linkIndex &&
        binding.studyId === link.studyId &&
        binding.observationId === link.observationId &&
        binding.sourceHash === link.sourceHash,
    )
    if (matches.length !== 1)
      throw new Error(`Missing exact observation binding for ${node.id}.`)
    if (
      matches[0]!.itemId.startsWith('repository/') &&
      matches[0]!.itemId !== identity
    )
      throw new Error(
        `Configured observation belongs to another learning item for ${node.id}.`,
      )
  }
  if (
    node.learningItemId &&
    !bindings.some(
      (binding) =>
        binding.itemId === node.learningItemId &&
        binding.sourceHash === node.anchors[0]!.hash,
    )
  )
    throw new Error(
      `Runtime alias lacks a matching primary observation for ${node.id}.`,
    )
}

/**
 * Refuses a revision that keeps a source no node cites or an observation no node links; called by {@link validateRepositoryBook} once every citation and link was checked.
 * @param revision - The retained revision, whose citations all name one of its sources.
 * @throws When the cited paths are fewer than the sources, or the links and the bindings differ in number.
 * @example assertNothingUnlinked({ ...revision, observations: [...revision.observations, extra] }) // throws 'Book contains uncited source or unlinked observations.'
 */
function assertNothingUnlinked(revision: BookRevision): void {
  const { nodes } = revision.document
  const citedPaths = new Set(
    nodes.flatMap(({ anchors }) => anchors.map(({ path }) => path)),
  )
  const links = nodes.flatMap(({ observations }) => observations)
  if (
    citedPaths.size !== revision.sources.length ||
    links.length !== revision.observations.length
  )
    throw new Error('Book contains uncited source or unlinked observations.')
}

/** Verifies every retained revision before reads or replacement, preventing fallback and rebinding through edited JSON. @example validateRepositoryBook(value, workspaceKey, bookId) */
export function validateRepositoryBook(
  value: unknown,
  workspaceKey: WorkspaceKey,
  bookId: string,
): RepositoryBook {
  const schema =
    value &&
    typeof value === 'object' &&
    'version' in value &&
    value.version === BOOK_SCHEMA_VERSION_V2
      ? repositoryBookV2Schema
      : repositoryBookSchema
  const book = schema.parse(value),
    keys = new Set<string>(),
    identities = new Map<string, string>()
  if (book.workspaceKey !== workspaceKey || book.bookId !== bookId)
    throw new Error('Book belongs to another workspace or filename.')
  for (const [index, revision] of book.revisions.entries()) {
    if (
      revision.revision !== index + 1 ||
      revision.expectedRevision !== index ||
      keys.has(revision.key)
    )
      throw new Error('Book revision order or publication key changed.')
    keys.add(revision.key)
    assertRevisionBytes(revision, bookId)
    const sources = intactSourcesOf(revision)
    for (const node of revision.document.nodes) {
      // A node keeps its learning identity through every revision of the book.
      const identity = node.learningItemId ?? `repository/${bookId}/${node.id}`,
        previous = identities.get(node.id)
      if (previous !== undefined && previous !== identity)
        throw new Error(`Learning identity changed for ${node.id}.`)
      identities.set(node.id, identity)
      assertNodeCitations(node, sources)
      assertNodeObservations(revision, node, identity)
    }
    assertNothingUnlinked(revision)
  }
  // Normalization is in memory only; publication later writes v2 without changing old revision content.
  return repositoryBookV2Schema.parse({
    ...book,
    version: BOOK_SCHEMA_VERSION_V2,
  })
}
