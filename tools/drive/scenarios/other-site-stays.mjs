import { signedInElsewhere } from './shared/signedInElsewhere.mjs'

// The service waits for somebody: the next operation is not sent, and the run says why.
const { stops, ...path } = signedInElsewhere({
  selector: '#stays',
  handler: 'return welcome(request, proof)',
  see: 'proof',
})

export default {
  ...path,
  application: 'signed-in-elsewhere',
  stops: [stops[2]],
  pauses: 0,
  sees: [],
  endsWith: 'the page is still on another site',
}
