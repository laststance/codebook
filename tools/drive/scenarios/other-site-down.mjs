import { signedInElsewhere } from './shared/signedInElsewhere.mjs'

// Nobody serves the other site: the run says that Chrome could not reach it, and asks for no sign-in.
const { stops, ...path } = signedInElsewhere({
  selector: '#by-script',
  handler: 'return welcome(request, proof)',
  see: 'proof',
})

export default {
  ...path,
  application: 'signed-in-elsewhere',
  otherSite: false,
  stops: [stops[2]],
  pauses: 0,
  sees: [],
  endsWith: 'Chrome could not reach the other site',
}
