import {test} from "node:test";
import assert from "node:assert/strict";
import {fixture} from "./harness.js";

test("UX-015 competing setup windows create exactly one administrator and one usable session",async t=>{
  const {app,http}=await fixture(t);
  app.store.run("DELETE FROM sessions");
  app.store.run("DELETE FROM members");
  const setup=(n:number)=>http.inject({method:"POST",url:"/api/auth/setup",payload:{
    username:"first-admin",password:"x".repeat(n),setup_token:app.instance.bootstrapToken,
  }});
  for(const n of [11,1025])assert.ok([400,422].includes((await setup(n)).statusCode));
  const results=await Promise.all([setup(12),setup(1024)]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
  for(const table of ['sessions','members'])assert.equal(app.store.get("SELECT COUNT(*) n FROM "+table)?.n,1);
  const winner=results.find(r=>r.statusCode===200)!;
  const cookie=String(winner.headers['set-cookie']).split(';')[0];
  assert.match(cookie, /^dbforester_session=/);
  const me=await http.inject({method:'GET',url:'/api/auth/me',headers:{cookie}});
  assert.equal(me.statusCode,200);
  assert.deepEqual(me.json(),winner.json());
  assert.equal(me.json().user.is_admin,true);
  const logout=await http.inject({method:'POST',url:'/api/auth/logout',headers:{cookie,'x-csrf-token':me.json().csrf_token}});
  assert.equal(logout.statusCode,200);
  assert.match(String(logout.headers['set-cookie']), /^dbforester_session=;/);
  assert.equal(app.store.get('SELECT COUNT(*) n FROM sessions')?.n,0);
});

test("reset requires the DBForester confirmation and a matching local challenge cookie", async t => {
  const { http } = await fixture(t);
  const headers = { host: "127.0.0.1:9100" };
  const response = await http.inject({ method: "GET", url: "/api/auth/reset-challenge", headers });
  assert.equal(response.statusCode, 200);
  const { challenge, confirmation } = response.json();
  assert.equal(confirmation, "RESET DBForester");
  const cookie = String(response.headers["set-cookie"]).split(";")[0];
  assert.equal(cookie, "dbforester_reset_challenge=" + challenge);
  const reset = (phrase: string, value: string) => http.inject({
    method: "POST", url: "/api/auth/reset", headers: { ...headers, cookie: value },
    payload: { challenge, confirmation: phrase },
  });
  assert.equal((await reset("RESET", cookie)).statusCode, 422);
  assert.equal((await reset(confirmation, "different=" + challenge)).statusCode, 403);
  assert.equal((await reset(confirmation, cookie)).statusCode, 200);
});
