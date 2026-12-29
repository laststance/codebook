#!/usr/bin/env node
/**
 * Answers and resolves the review threads of a pull request in one go (AGENTS.md: every hosted finding gets a fix or an answer).
 *
 *   node tools/answer-threads.mjs <pull request>                 lists the open threads: comment id, file, first line
 *   node tools/answer-threads.mjs <pull request> <answers.json>  posts each answer in its thread and resolves the thread
 *
 * The answers are `{ "<comment id>": "<answer>" }`. When an open thread has no answer, nothing is posted at all.
 * GH_TOKEN (or gh's active account) has to be the owner's account.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const [pullRequest, answersPath] = process.argv.slice(2)
if (!/^\d+$/.test(pullRequest ?? '')) {
  console.error(
    'Usage: node tools/answer-threads.mjs <pull request> [<answers.json>]',
  )
  process.exit(2)
}

/** Sends one GraphQL request through `gh`; numbers go as numbers, everything else as text. */
const askGitHub = (query, variables) =>
  JSON.parse(
    execFileSync(
      'gh',
      [
        'api',
        'graphql',
        '-f',
        `query=${query}`,
        ...Object.entries(variables).flatMap(([name, value]) => [
          typeof value === 'number' ? '-F' : '-f',
          `${name}=${value}`,
        ]),
      ],
      // A hundred threads with long findings are more than the 1 MiB that Node takes by itself.
      { encoding: 'utf8', maxBuffer: 64 * 1024 ** 2 },
    ),
  ).data

const openThreads = []
let after = ''
do {
  const { reviewThreads } = askGitHub(
    `query($number:Int!${after && ',$after:String!'}){repository(owner:"laststance",name:"codebook"){pullRequest(number:$number){
      reviewThreads(first:100${after && ',after:$after'}){pageInfo{hasNextPage endCursor}
      nodes{id isResolved comments(first:1){nodes{databaseId path body}}}}}}}`,
    { number: Number(pullRequest), ...(after && { after }) },
  ).repository.pullRequest
  openThreads.push(
    ...reviewThreads.nodes.filter(({ isResolved }) => !isResolved),
  )
  after = reviewThreads.pageInfo.hasNextPage
    ? reviewThreads.pageInfo.endCursor
    : ''
} while (after)

const answers = answersPath ? JSON.parse(readFileSync(answersPath, 'utf8')) : {}
const unanswered = openThreads.filter(
  ({ comments }) => !answers[comments.nodes[0].databaseId],
)
for (const { comments } of unanswered) {
  const [{ databaseId, path, body }] = comments.nodes
  // The first two bold lines: how grave it is, and what it says.
  const title = body
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .filter((line) => line.startsWith('**'))
    .slice(0, 2)
    .join(' ')
  console.log(databaseId, path, (title || body).slice(0, 200))
}
if (!answersPath) process.exit(0)
if (unanswered.length > 0) {
  console.error(`${unanswered.length} open threads have no answer; none posted`)
  process.exit(1)
}
for (const { id, comments } of openThreads) {
  const [{ databaseId }] = comments.nodes
  askGitHub(
    'mutation($threadId:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId,body:$body}){comment{id}}}',
    { threadId: id, body: answers[databaseId] },
  )
  askGitHub(
    'mutation($threadId:ID!){resolveReviewThread(input:{threadId:$threadId}){thread{isResolved}}}',
    { threadId: id },
  )
  console.log(databaseId, 'answered and resolved')
}
