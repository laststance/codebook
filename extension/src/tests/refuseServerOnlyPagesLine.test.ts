import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { ConfiguredStop } from '../utils/configuredStops'
import { refuseServerOnlyPagesLine } from '../utils/refuseServerOnlyPagesLine'

const PAGE = [
  'import { listOrders } from "../lib/orders"',
  'export async function getServerSideProps() {',
  '  return { props: { orders: listOrders() } }',
  '}',
  'export const getStaticPaths = () => {',
  '  return { paths: [], fallback: true }',
  '}',
  'export default function Orders({ orders }) {',
  '  return orders.length',
  '}',
  'export const getStaticProps = async () => {',
  '  return { props: { orders: listOrders() } }',
  '}',
  '',
].join('\n')

/** Declares a stop in the made-up shop and gives what it is refused with, or nothing. */
function refusalOf(
  path: string,
  line: number,
  {
    participant = 'browser',
    folder = 'pages',
  }: {
    participant?: ConfiguredStop['participant']
    folder?: 'pages' | 'src/pages'
  } = {},
):
  | { code: string; message: string; recovery: string; details: unknown }
  | undefined {
  const stop = { participant, source: { path, line } } as ConfiguredStop
  try {
    refuseServerOnlyPagesLine(stop, {
      path,
      text: PAGE,
      folder,
      pageExtensions: ['tsx', 'ts'],
    })
    return undefined
  } catch (error) {
    if (!(error instanceof StudyError)) throw error
    const { code, message, recovery, details } = error.describe()
    return { code, message, recovery, details: { ...details } }
  }
}

for (const { says, path, line, because } of [
  {
    says: 'in getServerSideProps',
    path: 'pages/orders.tsx',
    line: 3,
    because:
      'it stands in getServerSideProps, which Next runs on the server alone and leaves out of what the browser loads. Declare it with participant "server"',
  },
  {
    says: 'in getStaticProps',
    path: 'pages/orders.tsx',
    line: 12,
    because:
      'it stands in getStaticProps, which Next runs on the server alone and leaves out of what the browser loads. Declare it with participant "server"',
  },
  {
    says: 'in getStaticPaths, written as a constant',
    path: 'pages/orders.tsx',
    line: 6,
    because:
      'it stands in getStaticPaths, which Next runs on the server alone and leaves out of what the browser loads. No stop pauses there',
  },
  {
    says: 'in an API route',
    path: 'pages/api/orders.ts',
    line: 9,
    because: 'it is in an API route, which runs only on the server',
  },
  {
    says: 'in _document',
    path: 'pages/_document.tsx',
    line: 9,
    because:
      'it is in the Pages _document file, which Next renders only on the server',
  },
])
  // Value: protects=a stop that cannot come costs no start: the chat reads that the line runs on the server alone and how to declare it; fails_when=the run starts and ends with a stop that was missed for a reason nobody names
  test(`a stop in the browser ${says} is refused before anything starts`, () => {
    // Act
    const refusal = refusalOf(path, line)

    // Assert
    assert.equal(refusal?.code, 'NEXT_SERVER_ONLY_STOP')
    assert.ok(
      refusal.message.startsWith(
        `Declared stop ${path}:${line} cannot pause in the browser: ${because}`,
      ),
      refusal.message,
    )
    assert.deepEqual(refusal.details, { router: 'pages', sideEffects: 'none' })
    // The recovery of the code itself speaks of a server that was started.
    assert.match(refusal.recovery, /Nothing was started: no development server/)
    assert.doesNotMatch(refusal.recovery, /already ran/)
  })

for (const { says, path, line, options } of [
  { says: 'the component of a page', path: 'pages/orders.tsx', line: 9 },
  {
    says: 'the data function, on the server',
    path: 'pages/orders.tsx',
    line: 3,
    options: { participant: 'server' as const },
  },
  {
    says: 'a function of that name outside the pages',
    path: 'lib/orders.tsx',
    line: 3,
  },
  {
    says: 'a file below another folder named pages',
    path: 'pages/api/orders.ts',
    line: 9,
    options: { folder: 'src/pages' as const },
  },
])
  // Value: protects=an ordinary stop beside such a line; fails_when=the file or the name alone refuses it
  test(`a stop in ${says} is taken`, () => {
    // Act / Assert
    assert.equal(refusalOf(path, line, options), undefined)
  })
