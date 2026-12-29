import { guardedVisit } from './shared/guarded-visit.mjs'

export default {
  application: 'guarded-edge15',
  ...guardedVisit('middleware.ts'),
}
