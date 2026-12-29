import { signedInElsewhere } from './shared/signedInElsewhere.mjs'

export default {
  ...signedInElsewhere({
    selector: '#by-script',
    handler: 'return welcome(request, proof)',
    see: 'proof',
  }),
  application: 'signed-in-elsewhere',
}
