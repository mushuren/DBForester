import assert from "node:assert/strict";
import { MongoClient, type Document } from "mongodb";
import fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { connectionPath, createConnection, execute, Fixtures, port, until } from "./harness.js";
import { collection, createAccount, database, isolated, output, report } from "./permission-fixtures.js";
import { commandRule } from "../../src/shared/command-permissions.js";
import { decide } from "../../src/shared/permissions.js";

await isolated(async({fixtures,admin,folder})=>{
  const keyFile=path.join(folder,"replication.key");
  await fs.writeFile(keyFile, randomBytes(48).toString("base64"), {mode:0o600});
  class Authenticated extends Fixtures {
    override process(name:"mongod"|"mongos",args:string[],label:string) {
      return super.process(name,[...args,"--keyFile",keyFile],label);
    }
    async first(client:MongoClient,uri:string){
      const raw=await createAccount(client,uri,"fixture-owner",[{role:"root",db:"admin"}]);
      const authenticated=new MongoClient(raw,{retryWrites:false});
      this.clients.push(authenticated);
      await authenticated.connect();
      return {client:authenticated,uri:raw};
    }
  }
  const secure=new Authenticated(path.join(folder,"secure"),fixtures.binary);
  const rows:Document[]=[];
  const commands=(await admin.call("GET","/api/catalog")).commands;
  async function inspect(cid:string,label:string,node=""){
    const r=await report(admin,cid,database,collection,node?{node}:{});
    assert.equal(r.status,"confirmed",label);
    assert(r.deployment,label);
    assert.equal(r.node,node);
    const decision=(command:Document)=>decide(r,commandRule("admin",command,"command",r.deployment,commands));
    const row={
      label,topology:r.deployment.topology,shard:r.deployment.shard??null,
      writable:r.deployment.writable,transaction:r.operations.transaction.state,
      insert:r.operations.insert.state,serverStatus:r.operations.serverStatus.state,stream:r.operations.changeStream.state,
      replSetGetStatus:r.operations.replSetGetStatus.state,listShards:r.operations.listShards.state,
      listShardsCommand:decision({listShards:1}).state,
      setDefaultRWConcern:decision({setDefaultRWConcern:1}).state,
    };
    console.log(row);
    rows.push(row);
    return row;
  }
  async function transaction(cid:string,root:MongoClient){
    const ctx=await admin.call("POST",connectionPath(cid)+"/contexts",{kind:"transaction",database});
    assert(ctx.context_id);
    await execute(admin,cid,database,{insert:collection,documents:[{_id:"transient"}]},{context_id:ctx.context_id});
    await admin.call("POST",connectionPath(cid)+"/contexts/"+ctx.context_id+"/action",{action:"abort"});
    assert.equal(await root.db(database).collection<{_id:string}>(collection).countDocuments({_id:"transient"}),0);
  }
  try {
    const rs=await secure.replica("permissionrs",2);
    // A primary can be writable while a newly added member is still in initial
    // sync. Wait for real roles, then replicate a sentinel after user creation.
    await until(async()=>{
      const states=await Promise.all(rs.nodes.map(node=>node.client.db("admin").command({hello:1})));
      return states.some(h=>h.isWritablePrimary===true) && states.some(h=>h.secondary===true);
    },60000);
    const owner=await secure.first(rs.client,rs.uri);
    await owner.client.db(database).collection(collection).insertOne({demo:true},{writeConcern:{w:2,wtimeoutMS:30000}});
    await until(async()=>!!await owner.client.db(database).collection(collection).findOne({demo:true},{
      readPreference:"secondary",timeoutMS:5000,
    }));
    console.log("Secondary independently authenticated and read the replicated fixture");
    const replicaId=await createConnection(admin,owner.uri,"secured replica set");
    const replica=await inspect(replicaId,"replica");
    assert.equal(replica.topology,"replica_set");
    assert.equal(replica.transaction,"available");
    assert.equal(replica.replSetGetStatus,"available");
    assert.equal(replica.listShardsCommand,"unsupported");
    await transaction(replicaId,owner.client);
    const hello=await owner.client.db("admin").command({hello:1});
    const secondary=hello.hosts.find((x:string)=>x!==hello.primary);
    assert(secondary);
    const second=await inspect(replicaId,"secondary",secondary);
    assert.equal(second.writable,false);
    assert.equal(second.insert,"unsupported");
    assert.equal(second.transaction,"unsupported");
    assert.equal(second.setDefaultRWConcern,"unsupported");
    const first=await inspect(replicaId,"primary",hello.primary);
    assert.equal(first.insert,"available");
    assert.equal(first.writable,true);
    const limited=await createAccount(owner.client,owner.uri,"local-reader",[{db:database,role:"read"}]);
    const limitedId=await createConnection(admin,limited,"replica reader");
    const read=await inspect(limitedId,"replica read");
    assert.equal(read.replSetGetStatus,"denied");
    assert.equal((await report(admin,limitedId)).operations.find.state,"available");
    assert.equal(read.stream,"available");
    assert.equal(read.serverStatus,"denied");
    assert.equal(read.listShardsCommand,"unsupported");

    console.log("Starting authenticated sharded cluster");
    const config=await secure.replica("permcfg",1,"config");
    const shards: {client:MongoClient;uri:string;port:number}[]=[];
    for (let i=0;i<2;i++){
      const shard=await secure.replica("permshard"+i,1,"shard");
      const local=await secure.first(shard.client,shard.uri);
      shards.push({...local,port:shard.nodes[0].port});
    }
    const address=await port();
    await secure.process("mongos",["--port",String(address),"--configdb","permcfg/127.0.0.1:"+config.nodes[0].port],"permrouter");
    const uri="mongodb://127.0.0.1:"+address+"/";
    const mongo=new MongoClient(uri,{serverSelectionTimeoutMS:15000});
    secure.clients.push(mongo);
    await mongo.connect();
    const router=await secure.first(mongo,uri);
    for (let i=0;i<2;i++)
      await router.client.db("admin").command({addShard:"permshard"+i+"/127.0.0.1:"+shards[i].port},{timeoutMS:90000});
    await router.client.db(database).collection(collection).insertOne({demo:true});
    const routerId=await createConnection(admin,router.uri,"secured mongos");
    const mongos=await inspect(routerId,"mongos");
    assert.equal(mongos.topology,"sharded");
    assert.equal(mongos.replSetGetStatus,"unsupported");
    assert.equal(mongos.transaction,"available");
    assert.equal(mongos.listShardsCommand,"available");
    assert.equal((await router.client.db("admin").command({listShards:1})).shards.length,2);
    await transaction(routerId,router.client);
    const single=await createAccount(router.client,router.uri,"limited-router",[{role:"readWrite",db:database}]);
    const singleId=await createConnection(admin,single,"limited mongos");
    const m=await inspect(singleId,"mongos readWrite");
    assert.equal(m.listShardsCommand,"denied");
    assert.equal(m.insert,"available");
    const direct=await createConnection(admin,shards[0].uri,"direct shard");
    await until(async()=> (await shards[0].client.db("admin").command({shardingState:1})).enabled,30000);
    const shard=await inspect(direct,"shard member");
    assert.equal(shard.topology,"replica_set");
    assert.equal(shard.shard,true);
    assert.equal(shard.listShardsCommand,"unsupported");
    assert.equal(shard.setDefaultRWConcern,"unsupported");
    const directAuth=await report(admin,direct);
    const directRead=await shards[0].client.db(database).command({find:collection,filter:{},limit:1,singleBatch:true})
      .then(()=>true,(error:unknown)=>{
        if (Number((error as Document).code)===13) return false;
        throw error;
      });
    console.log("direct shard find",directRead,directAuth.operations.find.state,
      directAuth.checks[0].allowed.includes("cluster/issueDirectShardOperations"));
    assert.equal(directAuth.operations.find.state==="available",directRead);
    // A shard-local readWrite user has ordinary namespace privileges but no
    // permission to bypass the router on a multi-shard deployment.
    const localUri=await createAccount(shards[0].client,shards[0].uri,"shard-reader",[{role:"readWrite",db:database}]);
    const localId=await createConnection(admin,localUri,"limited direct shard");
    const local=await inspect(localId,"shard member readWrite");
    const directLimited=await report(admin,localId);
    assert.equal(directLimited.deployment?.directShardRestricted,true);
    assert.equal(local.shard,true);
    assert.equal(local.insert,"unsupported");
    assert.equal(directLimited.operations.find.state,"unsupported");
    assert.match(directLimited.operations.find.reason!,/mongos/);
    assert.equal(directLimited.operations.serverStatus.state,"denied");
    assert.equal(directLimited.operations.session.state,"available");
    const deniedClient=new MongoClient(localUri,{retryWrites:false});
    try {
      await assert.rejects(deniedClient.db(database).command({find:collection,filter:{},limit:1}),
        (error:Document)=>error.code===13 && error.message.includes("mongos"));
    } finally {await deniedClient.close();}
    await fs.writeFile(path.join(output,"permission-topologies.json"),JSON.stringify(rows,null,2));
    console.log("PASS",rows.length,"authenticated deployment targets, rollback verified");
  } finally {await secure.close();}
});
