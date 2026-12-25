import assert from "node:assert/strict";
import test from "node:test";
import type { Document, MongoClient } from "mongodb";
import { fixture } from "./harness.js";

test("BUG-025 checks the actual command and selected node before dispatch", async t => {
  const f = await fixture(t), prefix = "/api/connections/" + f.connection();
  let hello: Document | undefined = { isWritablePrimary: true };
  let commands: Document | undefined = { listShards: {}, balancerStatus: {}, replSetGetStatus: {}, top: {} };
  const dispatched: string[] = [], probes: (string | undefined)[] = [];
  f.app.connections.get = async (_, node) => ({
    db: () => ({ command: async (command: Document) => {
      if (command.connectionStatus) {
        assert.deepEqual(command,{connectionStatus:1,showPrivileges:true});
        probes.push(node);
        return {ok:1,authInfo:{authenticatedUsers:[]}};
      }
      if (command.hello) {
        if (!hello) throw new Error("offline");
        return node ? { setName: "member", secondary: true } : hello;
      }
      if (command.listCommands) {
        if (!commands) throw new Error("restricted");
        return { commands };
      }
      if (command.shardingState) return { enabled: false };
      if (command.buildInfo) return { version: "8.0" };
      dispatched.push(Object.keys(command)[0]);
      return { ok: 1 };
    } }),
  }) as unknown as MongoClient;
  const run = (command: Document, node?: string, mode = "operation") => f.http.inject({
    method: "POST", url: prefix + "/execute", headers: f.headers(f.admin),
    payload: { database: "admin", command, node, mode },
  });
  const reject = async (command: Document, node?: string, mode?: string) => {
    const response = await run(command, node, mode);
    assert.equal(response.statusCode, 422, response.body);
    assert.equal(response.json().error.code, "DEPLOYMENT_UNSUPPORTED");
  };
  await reject({ listShards: 1 });
  await reject({ replSetGetStatus: 1 });
  await reject({ explain: { balancerStatus: 1 } });
  hello = { setName: "rs" };
  await reject({ balancerStatus: 1 }, undefined, "command");
  assert.equal((await run({ replSetGetStatus: 1 })).statusCode, 200);
  hello = { msg: "isdbgrid" };
  await reject({ top: 1 });
  const caps = await f.http.inject({ method: "GET", url: prefix + "/capabilities?node=host%3A1", headers: f.headers(f.admin) });
  assert.equal(caps.json().topology, "replica_set");
  await reject({ listShards: 1 }, "host:1");
  assert.equal((await run({ listShards: 1 })).statusCode, 200);
  commands = { listShards: {} };
  await reject({ balancerStatus: 1 });
  commands = undefined;
  assert.equal((await run({ listShards: 1 })).statusCode, 200);
  hello = undefined;
  assert.equal((await run({ listShards: 1 })).statusCode, 503);
  assert.equal((await run({ serverStatus: 1 })).statusCode, 200);
  assert.deepEqual(probes, ["host:1"]);
  assert.deepEqual(dispatched, ["replSetGetStatus", "listShards", "listShards", "serverStatus"]);
});
