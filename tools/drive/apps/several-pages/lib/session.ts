/** The name of the cookie that a signed-in visitor carries. */
export const SESSION = 'visitor'

/** Tells whether a visitor may see the orders. */
export function maySeeOrders(visitor: string | undefined): boolean {
  const isKnown = visitor !== undefined && visitor.length > 2
  return isKnown
}
