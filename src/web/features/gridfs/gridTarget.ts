interface Load {
  data?:{files?:unknown[]};
  loading:boolean;
  refreshing:boolean;
  error:string;
}

export function gridTarget(input:string, requested:string, remote:Load) {
  const loaded=Array.isArray(remote.data?.files) && !remote.loading && !remote.refreshing && !remote.error;
  const changed=input!==requested;
  return {loaded,changed,writable:loaded && !changed && input.trim().length>0};
}
