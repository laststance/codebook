/** Gives the headers of a request that saves something. */
export function headersFor(token = '') {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
  }
}
