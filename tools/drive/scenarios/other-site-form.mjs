import { signedInElsewhere } from './shared/signedInElsewhere.mjs'

export default {
  ...signedInElsewhere({
    selector: '#by-form',
    handler: 'return welcome(request, posted)',
    see: 'posted',
  }),
  application: 'signed-in-elsewhere',
}
