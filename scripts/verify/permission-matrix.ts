import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { MongoClient, MongoServerError, type Document } from "mongodb";
import { connectionPath, createConnection, execute } from "./harness.js";
import { collection, createAccount, database, isolated, output, platformMember, randomPassword, report } from "./permission-fixtures.js";
import type { Feature } from "../../src/shared/permissions.js";

const local = ["read","readWrite","dbAdmin","userAdmin","dbOwner"];
const global = ["readAnyDatabase","readWriteAnyDatabase","dbAdminAnyDatabase","userAdminAnyDatabase",
  "clusterMonitor","clusterAdmin","backup","restore","root"];
const operations = ["find","insert","update","remove","dbStats","listCollections","collStats","listIndexes",
  "createIndex","dropIndex","indexStats","validate","create","collMod","rename","drop","viewUser","viewRole",
  "createUser","dropUser","createRole","dropRole","grantRole","revokeRole","serverStatus","dropDatabase"] as const;

async function allowed(client:MongoClient,db:string,cmd:Document) {
  try {
    const res=await client.db(db).command(cmd,{timeoutMS:15000});
    if (res.writeErrors?.length) throw new Error("unexpected write error: "+res.writeErrors[0].code);
    return true;
  } catch (err) {
    if (err instanceof MongoServerError && err.code===13) return false;
    throw err;
  }
}
await isolated(async({fixtures,admin,password})=>{
  const {client:root,uri}=await fixtures.standalone();
  const metadata=root.db("admin"), db=root.db(database);
  const accounts=new Map<string,Document[]>();
  for(const role of local)accounts.set(role,[{db:database,role}]);
  for(const role of global)accounts.set(role,[{db:"admin",role}]);
  for(const [role,scope,actions] of [
    ["queries","",["find"]],["patch",collection,["update"]],
    ["oneCollection",collection,["find"]],["parent",collection,["insert"]],
    ["updateWithoutRemove",collection,["find","update"]],
  ] as const) {
    await metadata.command({createRole:role,roles:[],privileges:[{resource:{db:database,collection:scope},actions}]});
  }
  await metadata.command({createRole:"inherited",roles:[{db:"admin",role:"oneCollection"}],privileges:[]});
  for(const role of ["queries","oneCollection","updateWithoutRemove","patch"])
    accounts.set(role,[{db:"admin",role}]);
  accounts.set("combined",[{db:"admin",role:"inherited"},{db:"admin",role:"patch"},{db:"admin",role:"parent"}]);
  accounts.set("noRoles",[]);
  const rows:Document[]=[], mismatches:string[]=[];
  let authenticated="",rootId="",oneId="";
  for(const [name,roles] of accounts){
    const raw=await createAccount(root,uri,"sample-"+name,roles);
    const client=new MongoClient(raw,{retryWrites:false});
    try {
      await client.connect();
      const cid=await createConnection(admin,raw,name);
      if(name==="root") rootId=cid;
      if(name==="oneCollection"){oneId=cid;authenticated=raw;}
      const label="target"+rows.length;
      await db.command({insert:collection,documents:[{_id:"seed",value:0},{_id:"delete-me"}]});
      await db.command({insert:"other",documents:[{_id:"seed"}]});
      await db.command({createIndexes:collection,indexes:[{name:"disposable",key:{value:1}}]});
      await db.command({createUser:label,pwd:randomPassword(),roles:[]});
      await db.command({createRole:label,roles:[],privileges:[]});
      const current=await report(admin,cid);
      assert.equal(current.status,"confirmed",name);
      assert.equal(current.deployment?.topology,"standalone");
      assert.equal(current.operations.transaction.state,"unsupported");
      assert.equal(current.operations.listShards.state,"unsupported");
      assert.equal(current.operations.changeStream.state,"unsupported");
      assert.equal(current.identity?.users[0].user,"sample-"+name);
      const other=await report(admin,cid,database,"other");
      assert.equal(other.detected_at,current.detected_at);
      assert.equal(await db.collection(collection).countDocuments(),2);
      const results:Record<string,boolean>={};
      const check=async(action:Feature,cmd:Document,where=database)=>{
        const actual=await allowed(client,where,cmd);
        results[action]=actual;
        const predicted=current.operations[action].state;
        if(predicted!==(actual?"available":"denied"))mismatches.push([name,action,predicted,actual].join("/"));
      };
      await check("find",{find:collection,filter:{},singleBatch:true});
      await check("insert",{insert:collection,documents:[{_id:"new"}]});
      await check("update",{update:collection,updates:[{q:{_id:"seed"},u:{$set:{value:1}}}]});
      await check("remove",{delete:collection,deletes:[{q:{_id:"delete-me"},limit:1}]});
      const snapshot=await db.collection<{_id:string;value?:number}>(collection).find().toArray();
      assert.equal(snapshot.some(d=>d._id==="new"),results.insert);
      assert.equal(snapshot.find(d=>d._id==="seed")?.value,results.update?1:0);
      assert.equal(!snapshot.some(d=>d._id==="delete-me"),results.remove);
      await check("dbStats",{dbStats:1});
      await check("listCollections",{listCollections:1,nameOnly:false});
      await check("collStats",{collStats:collection});
      await check("listIndexes",{listIndexes:collection});
      await check("createIndex",{createIndexes:collection,indexes:[{key:{title:1},name:"byTitle"}]});
      await check("dropIndex",{dropIndexes:collection,index:"disposable"});
      await check("indexStats",{aggregate:collection,pipeline:[{$indexStats:{}}],cursor:{}});
      await check("validate",{validate:collection});
      await check("collMod",{collMod:collection,validationLevel:"strict"});
      await check("viewUser",{usersInfo:1});
      await check("viewRole",{rolesInfo:1});
      await check("createUser",{createUser:"extra"+label,pwd:randomPassword(),roles:[]});
      await check("createRole",{createRole:"extra"+label,roles:[],privileges:[]});
      await check("grantRole",{grantRolesToUser:label,roles:["read"]});
      await check("revokeRole",{revokeRolesFromUser:label,roles:["read"]});
      await check("dropUser",{dropUser:label});
      await check("dropRole",{dropRole:label});
      await check("serverStatus",{serverStatus:1},"admin");
      if(name==="oneCollection"){
        assert.equal(other.operations.find.state,"denied");
        const restricted=await admin.call("GET",connectionPath(cid)+"/databases/admin/collections");
        assert.equal(restricted.restricted,true);
        assert.deepEqual(restricted.collections,[]);
        const list=await admin.call("GET",connectionPath(cid)+"/databases/library/collections");
        assert.equal(list.names_only,true);
        assert.deepEqual(list.collections.map((v:Document)=>v.name),[collection]);
        await execute(admin,cid,database,{find:collection,filter:{}});
      }
      await check("rename",{renameCollection:database+"."+collection,to:database+".renamed"},"admin");
      if(results.rename)await metadata.command({renameCollection:database+".renamed",to:database+"."+collection});
      await check("drop",{drop:collection});
      if(!results.drop) await db.collection(collection).drop();
      await check("create",{create:collection});
      await check("dropDatabase",{dropDatabase:1});
      if(!results.dropDatabase)await db.dropDatabase();
      assert.equal(Object.keys(results).length,operations.length);
      rows.push({name,results});
      console.log("account",name,operations.length,"checks",mismatches.length,"mismatches so far");
    } finally {await client.close();}
  }
  await fs.writeFile(path.join(output,"permission-matrix.json"),JSON.stringify({operations,rows,mismatches},null,2));
  assert.deepEqual(mismatches,[]);

  const readOnly=await createConnection(admin,uri,"protected",true);
  const ro=await report(admin,readOnly);
  assert.equal(ro.operations.insert.state,"readonly");
  assert.equal(ro.operations.find.state,"available");
  await db.command({insert:collection,documents:[{_id:"preserved"}]});
  const memberMatrix:Document[]=[];
  for(const role of ["reader","editor","admin"]){
    const {actor}=await platformMember(admin,"platform-"+role,password,{[rootId]:role,[readOnly]:role});
    for(const id of [rootId,readOnly]){
      const info=await report(actor,id);
      assert.equal(info.role,role);
      assert.doesNotMatch(JSON.stringify(info),/sample-|authenticatedUser|identity|privileges|acceptance-root/);
      const writable=role!=="reader" && id===rootId;
      assert.equal(info.operations.insert.state==="available",writable);
      assert.equal(info.operations.createIndex.state==="available",writable&&role==="admin");
      await execute(actor,id,database,{insert:collection,documents:[{_id:role+"-"+id}]},{},writable?200:403);
      memberMatrix.push({role,protected:id===readOnly,writable});
    }
  }
  assert.equal(await db.collection(collection).countDocuments(),3);
  const role={role:"patch",db:"admin"};
  const previous=await report(admin,oneId);
  assert.equal(previous.operations.update.state,"denied");
  await metadata.command({grantRolesToUser:"sample-oneCollection",roles:[role]});
  const next=await report(admin,oneId,database,collection,{refresh:"true"});
  assert.equal(next.operations.update.state,"available");
  await metadata.command({revokeRolesFromUser:"sample-oneCollection",roles:[role]});
  const denied=await execute(admin,oneId,database,{update:collection,updates:[{q:{_id:"preserved"},u:{$set:{value:2}}}]},{},403);
  assert.equal(denied.error.details.code,13);
  assert.equal((await report(admin,oneId)).operations.update.state,"denied");
  assert.equal(await db.collection(collection).countDocuments({value:2}),0);
  const writable=await createConnection(admin,authenticated,"account copy");
  assert.equal((await report(admin,writable)).operations.remove.state,"denied");
  // Aliases of the same server have separate credential pools. An explicit role
  // change through another alias must evict stale grants immediately.
  for (const [operation,expected] of [["grantRolesToUser","available"],["revokeRolesFromUser","denied"]] as const) {
    await execute(admin,rootId,"admin",{[operation]:"sample-oneCollection",roles:[role]});
    for (const alias of [oneId,writable])
      assert.equal((await report(admin,alias)).operations.update.state,expected,operation);
  }
  const invalid=await createConnection(admin,uri.replace("authSource=admin","authSource=unrelated"),"incorrect source");
  const failure=await admin.call("POST",connectionPath(invalid)+"/test",{},503);
  assert.equal(failure.error.details.code,18);
  assert.match(failure.error.message,/MongoDB 认证失败/);
  assert.doesNotMatch(JSON.stringify(failure),/acceptance-root|unrelated|mongodb:\/\//);
  assert.equal((await report(admin,rootId)).status,"confirmed");
  const open=await fixtures.node("noauth");
  const noAuth=await createConnection(admin,open.uri,"local test without authorization");
  const status=await report(admin,noAuth);
  assert.equal(status.status,"unknown");
  assert.equal(status.operations.find.state,"unknown");
  assert.equal(status.operations.transaction.state,"unsupported");
  await fs.writeFile(path.join(output,"permission-members.json"),JSON.stringify({memberMatrix,limitedList:true,
    independentWrites:true,grantAndRevoke:true,aliases:true,authenticationFailure:true,unauthenticated:status.status},null,2));
  console.log("PASS",rows.length*operations.length,"independent checks",memberMatrix.length,"platform grant combinations");
});
