import test from "node:test";
import assert from "node:assert/strict";
import type { MongoClient } from "mongodb";
import { actionsOn, matchesResource, parseAuthorization, PermissionProbe } from "../src/core/permission-probe.js";
import { deferred } from "./harness.js";

const authInfo = {
  authenticatedUsers: [{ user: "only", db: "test", pwd: "secret" }],
  authenticatedUserRoles: [{ role: "root", db: "admin", extra: true }],
  authenticatedUserPrivileges: [
    { resource: { db: "books", collection: "" }, actions: ["find"] },
    { resource: { db: "", collection: "index" }, actions: ["update", "find"] },
  ],
};
const raw = { authInfo, credentials: "secret" };
test("UX-007 effective actions are the union of matching resources, never inferred from roles", () => {
  const auth = parseAuthorization(raw)!;
  assert.deepEqual([...actionsOn(auth, { db: "books", collection: "index" })], ["find", "update"]);
  assert.equal(actionsOn(auth, { db: "books", collection: "" }).has("update"), false);
  assert.equal(actionsOn(auth, { cluster: true }).size, 0);
  assert.doesNotMatch(JSON.stringify(auth), /extra|secret|pwd/);
  assert.equal(parseAuthorization({authInfo:{ ...authInfo, authenticatedUserPrivileges: [] }})?.privileges.length, 0);
  for (const field of Object.keys(authInfo)) {
    assert.equal(parseAuthorization({ authInfo: { ...authInfo, [field]: undefined } }), undefined);
    assert.equal(parseAuthorization({ authInfo: { ...authInfo, [field]: [{}] } }), undefined);
  }
  assert.equal(parseAuthorization({ authInfo: { ...authInfo, authenticatedUsers: [] } }), undefined);
  assert.equal(parseAuthorization({ authInfo: { ...authInfo, authenticatedUserPrivileges: [
    {resource:{cluster:true,db:"x"},actions:["find"]}] } }), undefined);
});

test("UX-007 resource scope respects system collections, local/config, buckets and cluster resources", () => {
  const all = {db:"",collection:""};
  for (const db of ["config", "local"]) {
    assert(!matchesResource(all, {db,collection:"x"}));
    assert(matchesResource({...all,db}, {db,collection:"x"}));
    assert(matchesResource({...all,collection:"x"}, {db,collection:"x"}));
  }
  assert(matchesResource(all, {db:"admin",collection:"x"}));
  assert(!matchesResource(all, {db:"admin",collection:"system.users"}));
  assert(!matchesResource({db:"admin",collection:""}, {db:"admin",collection:"system.users"}));
  assert(matchesResource({db:"",collection:"system.users"}, {db:"admin",collection:"system.users"}));
  const root = parseAuthorization({ authInfo: {...authInfo, authenticatedUserPrivileges:[
    { resource:{system_buckets:""}, actions:["find"] },
  ]}})!;
  assert(actionsOn(root, {db:"metrics",collection:"system.buckets.events"}).has("find"));
  assert(!actionsOn(root, {db:"metrics",collection:"events"}).has("find"));
  assert(matchesResource({db:"a",system_buckets:"b"}, {db:"a",collection:"system.buckets.b"}));
  assert(!matchesResource({db:"a",system_buckets:"b"}, {db:"a",collection:"b"}));
  assert(matchesResource({anyResource:true}, {cluster:true}));
  assert(!matchesResource(all, {cluster:true}));
  assert(!matchesResource({cluster:true}, all));
});

test("UX-007 probes coalesce, expire and isolate nodes, revisions and refresh errors", async () => {
  let time = 0, count = 0;
  const cache = new PermissionProbe(() => time), key = {cid:"a", revision:1};
  let read = async (): Promise<unknown> => raw;
  const client = {db: (db:string) => ({command: (cmd:unknown) => {
    assert.equal(db, "admin");
    assert.deepEqual(cmd, {connectionStatus:1, showPrivileges:true});
    count++;
    return read();
  }})} as unknown as MongoClient;
  const probe = (force = false) => cache.detect(client, key, force);
  await Promise.all([probe(), probe(), probe(true)]);
  time = 59999;
  assert.equal((await probe()).status, "confirmed");
  assert.equal(count, 1);
  time++;
  await probe();
  await cache.detect(client, {...key, node:"a"});
  await cache.detect(client, {...key, revision:2});
  await cache.detect(client, {...key, cid:"b"});
  assert.equal(count, 5);
  read = async () => { throw Error("secret"); };
  const failed = await probe(true);
  assert(failed.status === "failed" && failed.previous_at);
  assert.doesNotMatch(JSON.stringify(failed), /secret|authorization|only/);
  read = async () => { throw {code:13}; };
  assert.equal((await probe(true)).status, "unknown");
  const late = deferred<unknown>();
  read = () => late.promise;
  const pending = probe(true);
  cache.invalidate("a");
  read = async () => ({});
  assert.equal((await probe()).status, "unknown");
  late.resolve(raw);
  await pending;
  assert.equal((await probe()).status, "unknown");
});

test("UX-002 resource revision changes for grants on other collections without exposing their names", async () => {
  const info=structuredClone(authInfo);
  const client={db:()=>({command:async()=>({authInfo:info})})} as unknown as MongoClient;
  const cache=new PermissionProbe();
  const probe=async(cid="one")=>{
    const value=await cache.detect(client,{cid,revision:1},true);
    assert.equal(value.status,"confirmed");
    assert.match(value.resource_revision!,/^[0-9a-f-]{36}$/);
    return value.resource_revision;
  };
  const initial=await probe();
  info.authenticatedUserPrivileges.reverse();
  info.authenticatedUserPrivileges[0].actions.reverse();
  assert.equal(await probe(),initial);
  assert.notEqual(await probe("other"),initial);
  info.authenticatedUserPrivileges[0].actions.pop();
  const changed=await probe();
  assert.notEqual(changed,initial);
  info.authenticatedUserPrivileges.shift();
  assert.notEqual(await probe(),changed);
});
