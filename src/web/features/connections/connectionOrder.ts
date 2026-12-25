/** Move one connection without changing the relative order of the others. */
export function moveConnection(ids: readonly string[], id: string, target: number): string[] {
  const source = ids.indexOf(id), result = [...ids];
  if (source < 0 || !Number.isInteger(target) || target < 0 || target >= ids.length) return result;
  result.splice(source, 1);
  result.splice(target, 0, id);
  return result;
}

/** Convert a row boundary into an index after removing the dragged row. */
export function connectionDropIndex(ids: readonly string[], id: string, target: string, after: boolean): number {
  const source = ids.indexOf(id), row = ids.indexOf(target);
  if (source < 0 || row < 0) return -1;
  const boundary = row + Number(after);
  return boundary - Number(source < boundary);
}
