import { guardedVisit } from './shared/guarded-visit.mjs'

export default {
  application: 'guarded-node15',
  ...guardedVisit('middleware.ts'),
}
