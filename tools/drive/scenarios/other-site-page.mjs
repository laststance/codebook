import { signedInElsewhere } from './shared/signedInElsewhere.mjs'

// The service leads back to a page that reads the code itself, as an application without a server does.
const { stops, ...path } = signedInElsewhere({
  selector: '#to-page',
  handler: 'return welcome(request, proof)',
  see: 'proof',
})

export default {
  ...path,
  application: 'signed-in-elsewhere',
  afterAll: [{ kind: 'text', selector: '#arrived', equals: 'Known' }],
  operations: [path.operations[0]],
  stops: [
    {
      path: 'app/arrived/arrival.tsx',
      at: 'setKnown(',
      in: 'browser',
      after: 1,
      page: '/arrived',
      see: ['proof'],
    },
  ],
  sees: ['[masked]'],
  outcome: 'demonstrated',
}
