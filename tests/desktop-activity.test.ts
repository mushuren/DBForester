import {test} from "node:test";
import assert from "node:assert/strict";
import {fixture} from "./harness.js";

test('UX-008 desktop activity distinguishes pending receipts, interrupted work and active tasks',async t=>{
  const f=await fixture(t),cid=f.connection(),actor=f.admin.user.id;
  const store=f.app.store;
  const add=(state:string,resolved=0,receipt=0)=>{
    const id=state+resolved+receipt;
    store.run(`INSERT INTO operations(operation_id,actor_id,connection_id,revision,fingerprint,database_name,
      command,state,created_at,updated_at,resolved,receipt) VALUES (?,?,?,1,?,'db','insert',?,1,1,?,?)`,
      id,actor,cid,id,state,resolved,receipt);
  };
  add('running',0,1); add('queued'); add('unknown',1); add('succeeded'); add('failed');
  assert.equal(f.activity().pendingReview,0);
  add('unknown');add('partial');add('succeeded',0,1);
  assert.equal(f.activity().pendingReview,3);
  for(const state of ['needs_verification','needs_recovery','unknown','queued','cancelled'] as const){
    store.saveTask({id:state,kind:'tool',actor_id:actor,connection_id:cid,state,created_at:1,updated_at:1});
  }
  assert.equal(f.activity().tasks,1);
  assert.equal(f.activity().pendingReview,6);
  assert(!JSON.stringify(f.activity()).includes(actor));
  store.run("UPDATE operations SET resolved=1,receipt=0");
  store.run("DELETE FROM tasks WHERE connection_id=?",cid);
  assert.equal(f.activity().pendingReview,0);
});
