/** Send the reviewed request once. Cancellations and failed writes are never retried. */
export async function requestConfirmed<T, Proof>(
  request: (confirmation?: Proof) => Promise<T>,
  confirm: () => Promise<Proof>,
  needsReview: boolean,
): Promise<T> {
  return request(needsReview ? await confirm() : undefined);
}
