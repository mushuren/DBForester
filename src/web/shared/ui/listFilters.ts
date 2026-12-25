export type Filters = Record<string,string|undefined>;
export function listQuery(fields: Filters) {
  const params = new URLSearchParams();
  for (const [key,value] of Object.entries(fields)) {
    if (value!==undefined && value!=='') params.set(key,value);
  }
  return params.toString();
}
export function timeFilter(name: string, from='', to='', now=new Date()): Filters {
  if (!name) return {};
  if (name==='custom') {
    const start = new Date(from).getTime(), end = new Date(to).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end<=start)
      throw new Error('请选择有效的起止时间，结束时间须晚于开始时间。');
    return {from:String(start/1000),to:String(end/1000)};
  }
  const start = new Date(now);
  start.setHours(0,0,0,0);
  start.setDate(start.getDate()-Number(name)+1);
  return {from:String(start.getTime()/1000)};
}

export function nextPositions(positions: string[], first:string|undefined, next:string) {
  return positions.length===1 ? [first || '',next] : [...positions,next];
}
