import { z } from 'zod'

import {
  DEFAULT_PAGE_SIZE,
  PAGE_HEIGHT_LIMITS_PX,
  PAGE_WIDTH_LIMITS_PX,
} from './runtimeSupport/constants'

/** A side of the page in whole CSS pixels, refused with its limits. */
const sideWithin = ({ min, max }: { min: number; max: number }) => {
  const expected = `expected a whole number of CSS pixels from ${min} to ${max}.`
  return z.number(expected).int(expected).min(min, expected).max(max, expected)
}

/**
 * The optional `viewport` declaration of a run with a page: how large the page is, for a question about the phone layout or a very wide one.
 *
 * Why it has limits: every picture of the page is as large as the page, and a study of eight stops has to hold its pictures.
 * Read by the version 3 repository-browser configuration and by the chrome-extension one, where a popup refuses it ({@link chromeExtensionConfigSchema}). An omitted one stays omitted, so what is saved is what was declared.
 * @example viewportDeclarationSchema.parse({ width: 390, height: 844 }) // => same object
 */
export const viewportDeclarationSchema = z
  .strictObject({
    width: sideWithin(PAGE_WIDTH_LIMITS_PX),
    height: sideWithin(PAGE_HEIGHT_LIMITS_PX),
  })
  .describe(
    `Optional: the size of the run's page in CSS pixels. Left out, the page is ${DEFAULT_PAGE_SIZE.width} × ${DEFAULT_PAGE_SIZE.height}, about an ordinary browser window. Declare it when the question is about another layout, for example { width: 390, height: 844 } for a phone's. It sets the size alone: no touch, no device.`,
  )
