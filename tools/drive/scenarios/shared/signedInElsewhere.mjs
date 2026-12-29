import { OTHER_SITE_TRACES } from './other-site.mjs'

/**
 * The path of a visitor whom a sign-in service of another site already knows: there, back to the application's callback by itself, and
 * on to the page behind it. The callback's pause has to read [masked] for what the service sent, and has no picture. Used by other-site-*.mjs.
 */
export const signedInElsewhere = ({ selector, handler, see }) => ({
  application: 'signed-in-elsewhere',
  name: `Signed in elsewhere ${selector.slice(1)}`,
  otherSite: true,
  // What the service sent and the session it leads to; the next number is the application's own.
  sees: ['[masked]', '[masked]', 1],
  traces: OTHER_SITE_TRACES,
  // Pictures are missing on purpose.
  outcome: 'partial',
  entryPath: '/start',
  before: [{ kind: 'visible', selector }],
  afterAll: [{ kind: 'text', selector: '#greet', equals: 'Hello 1' }],
  operations: [
    { kind: 'click', title: 'Sign in with the other site', selector },
    { kind: 'click', title: 'Say hello', selector: '#greet', page: '/orders' },
  ],
  stops: [
    {
      path: 'app/callback/route.ts',
      at: handler,
      in: 'server',
      after: 1,
      see: [see],
    },
    {
      path: 'app/orders/page.tsx',
      at: 'const isKnown',
      in: 'server',
      after: 1,
      page: '/orders',
      see: ['visitor'],
    },
    {
      path: 'app/orders/greeting.tsx',
      at: 'setCount(next)',
      in: 'browser',
      after: 2,
      page: '/orders',
      see: ['next'],
    },
  ],
})
