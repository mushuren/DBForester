/** One editor creation per frame; inactive pages cancel their queued work. */
const pending=new Set<()=>void>();
let frame=0;
function schedule() {
  if(frame||!pending.size)return;
  frame=requestAnimationFrame(()=>{
    frame=0;
    const next=pending.values().next().value as (()=>void)|undefined;
    if(next){pending.delete(next);next();}
    schedule();
  });
}
export function enqueueEditor(callback:()=>void) {
  pending.add(callback);schedule();
  return ()=>{pending.delete(callback);if(!pending.size&&frame){cancelAnimationFrame(frame);frame=0;}};
}
