import { guardedVisit } from './shared/guarded-visit.mjs'

export default {
  application: 'guarded-edge14',
  // Also under TURBOPACK=1: Codebook follows Turbopack from Next 15.5 on.
  bundler: 'webpack',
  ...guardedVisit('middleware.ts'),
}
