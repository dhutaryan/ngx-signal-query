/**
 * The error a promise of a query's data rejects with when the fetch stops
 * with no data to give: it was cancelled before the query had any
 * (`cancelQueries()`, or the last component showing the query went away
 * during an `Observable` fetch), or the query was removed
 * (`removeQueries()` or `clear()`, e.g. on sign-out) or reset with no new
 * fetch started right away (`resetQueries()`). The request didn't fail, so
 * tell the two apart with `instanceof CancelledError`.
 *
 * A mutation fails with it too, when the client's `clear()` cancels it while
 * it waits for its turn in its scope (see {@link MutationOptions}): its write
 * was never sent.
 */
export class CancelledError extends Error {
  constructor(message = 'The query fetch was cancelled') {
    super(message)
    this.name = 'CancelledError'
  }
}
