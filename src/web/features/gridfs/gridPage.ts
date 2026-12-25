export interface GridBatch<T> {
  files:T[];
  offset:number;
  limit:number;
  has_more:boolean;
}

/** Cached rows may still refer to the batch being refreshed. Only settle
 * navigation with the response to the current request. */
export function gridPage(offset:number, batch:GridBatch<unknown> | undefined, loaded:boolean) {
  const ready=loaded && batch?.offset===offset && batch.limit>0;
  const previous=ready && offset>0 ? Math.max(0,offset-batch.limit) : undefined;
  return {
    offset: ready && !batch.files.length && previous!==undefined ? previous : offset,
    previous,
    next: ready && batch.files.length && batch.has_more===true ? offset+batch.limit : undefined,
  };
}
