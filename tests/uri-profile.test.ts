import assert from "node:assert/strict";
import test from "node:test";
import { MongoClient } from "mongodb";
import { fixture } from "./harness.js";

async function setup(t: import("node:test").TestContext) {
  const f = await fixture(t);
  const cid = f.connection();
  const url = "/api/connections/" + cid + "/uri-profile";
  const read = (login = f.admin) => f.http.inject({method: "GET", url, headers: f.headers(login)});
  const save = (uri: string, options: object = {}) => f.app.store.run(
    "UPDATE connections SET secret=?,read_only=1,updated_at=7,runtime_revision=4 WHERE id=?",
    f.app.vault.encrypt({uri, options}), cid);
  return {...f, cid, read, save, url};
}

test("UX-017 URI profile requires current admin on this connection and never connects", async t => {
  const {app, http, url, save, cid, read} = await setup(t);
  const connect = t.mock.method(MongoClient.prototype, "connect", () => { throw Error("unexpected connection"); });
  const member = await app.auth.add("uri-reader", "regression-password", false);
  const login = await app.auth.login("uri-reader", "regression-password");
  save("mongodb://test-admin:hidden@db1:27018,[::1]/hiddenDb?replicaSet=rs0&retryWrites=true",
    {tls: true, appName: "hiddenApp", authSource: "hiddenAuth", maxPoolSize: 1});
  assert.equal((await http.inject({method: "GET", url})).statusCode, 401);
  assert.equal((await read(login)).statusCode, 404);
  for (const [role, expected] of [["reader",403],["editor",403],["admin",200],["reader",403]] as const) {
    app.store.run("INSERT OR REPLACE INTO grants VALUES(?,?,?)", cid, member.id, role);
    const response = await read(login);
    assert.equal(response.statusCode, expected);
    assert.doesNotMatch(response.body, /test-admin|hidden|retryWrites|maxPoolSize/);
  }
  const profile = await read();
  assert.equal(profile.headers["cache-control"], "no-store");
  assert.deepEqual(profile.json(), {scheme:"mongodb", hosts:["db1:27018","[::1]:27017"],
    options:{replicaSet:"rs0",tls:true}, runtime_revision:4, warnings:[]});
  assert.equal(connect.mock.calls.length, 0);
});

test("UX-017 retains routing and TLS, drops local paths, proxies and weakened validation", async t => {
  const {read, save} = await setup(t);
  save("mongodb+srv://private:private@db.example.test/private?authSource=private&srvMaxHosts=2&srvServiceName=custom");
  assert.deepEqual((await read()).json(), {scheme:"mongodb+srv", hosts:["db.example.test"],
    options:{tls:true,srvMaxHosts:2,srvServiceName:"custom"}, runtime_revision:4, warnings:[]});
  save("mongodb://db.example.test/?directConnection=true&tls=true&tlsInsecure=true", {
    tlsCAFile:"private-ca",tlsCertificateKeyFile:"private-key",tlsCertificateKeyFilePassword:"private-pass",
    proxyHost:"private-proxy",proxyUsername:"private-user",proxyPassword:"private-password",
  });
  const result = await read();
  assert.equal(result.statusCode, 200);
  assert.doesNotMatch(result.body, /private|tlsInsecure|allowInvalid/i);
  assert.deepEqual(result.json().options, {directConnection:true,tls:true});
  assert.match(result.body, /证书/);
  assert.match(result.body, /代理/);
  save("mongodb://router.example.test/?loadBalanced=true");
  assert.deepEqual((await read()).json().options, {loadBalanced:true});
  save("mongodb://router1,router2:28100");
  assert.deepEqual((await read()).json().hosts, ["router1:27017","router2:28100"]);
  save("mongodb+srv://db.example.test/?tls=false");
  assert.equal((await read()).json().options.tls, false);
  assert.match((await read()).body, /TLS/);
});

test("UX-017 unusable saved profiles fail closed without leaking a path or parser diagnostics", async t => {
  const {read, save} = await setup(t);
  for (const uri of ["mongodb://%2Fprivate%2Fmongo.sock", "mongodb://private:bad:secret@/"]) {
    save(uri);
    const result = await read();
    assert.equal(result.statusCode,422);
    assert.doesNotMatch(result.body,/private|secret|\.sock|mongodb:\/\//i);
  }
});
