import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { GridFSBucket } from "mongodb";
import { once } from "node:events";
import { collection, createAccount, database, isolated, output, report } from "./permission-fixtures.js";
import { connectionPath, createConnection, terminal } from "./harness.js";
import { decide } from "../../src/shared/permissions.js";
import { gridRules, toolRule } from "../../src/shared/tool-permissions.js";

await isolated(async({fixtures,admin})=>{
  const {client,uri}=await fixtures.standalone();
  const db=client.db(database);
  await db.collection(collection).insertOne({title:"sample"});
  const snapshots=[];
  // Use the actual bundled executables with scoped, synthetic credentials.
  for(const actions of [["find"],["find","listCollections"],["find","listCollections","listIndexes"]]){
    const role="tools"+actions.length;
    await client.db("admin").command({createRole:role,roles:[],privileges:[
      {resource:{db:database,collection:""},actions},
    ]});
    const raw=await createAccount(client,uri,role,[{db:"admin",role}]);
    const id=await createConnection(admin,raw,role);
    const info=await report(admin,id);
    for (const tool of ["mongoexport","mongodump"]) {
      const decision=decide(info,toolRule(tool,database,collection,{},info.deployment));
      const submitted=await admin.call("POST",connectionPath(id)+"/jobs",{tool,database,collection,options:{},timeout_seconds:60});
      const job=await terminal(admin,id,submitted.id);
      const success=actions.length>=(tool==="mongoexport"?2:3);
      assert.equal(job.state,success?"succeeded":"failed",tool+" "+role);
      assert.equal(decision.state,success?"available":"denied");
      snapshots.push({tool,actions,state:job.state,decision:decision.state});
    }
  }
  const stream=new GridFSBucket(db).openUploadStream("example.txt");
  const finished=once(stream,"finish");
  stream.end("sample");
  await finished;
  for (const content of [false,true]){
    const role=content?"contentReader":"listReader";
    await client.db("admin").command({createRole:role,roles:[],privileges:
      (content?["fs.files","fs.chunks"]:["fs.files"]).map(ns=>({resource:{db:database,collection:ns},actions:["find"]}))});
    const id=await createConnection(admin,await createAccount(client,uri,role,[{db:"admin",role}]),role);
    const info=await report(admin,id,database,"fs.files",{targets:JSON.stringify([[database,"fs.chunks"]])});
    const rules=gridRules(database,"fs");
    assert.equal(decide(info,rules.list).state,"available");
    const files=await admin.call("GET",connectionPath(id)+"/gridfs?database=library");
    assert.equal(files.files.length,1);
    assert.equal(decide(info,rules.download).state,content?"available":"denied");
    if(content){
      const data=await admin.download(connectionPath(id)+"/gridfs/"+
        encodeURIComponent(JSON.stringify(files.files[0]._id))+"?database=library");
      assert.equal(Buffer.from(data).toString(),"sample");
    }
    assert.equal(decide(info,rules.remove).state,"denied");
    snapshots.push({tool:"GridFS",content,files:files.files.length,download:decide(info,rules.download).state});
  }
  assert.equal(await db.collection(collection).countDocuments(),1);
  assert.equal(await db.collection("fs.files").countDocuments(),1);
  await fs.writeFile(path.join(output,"permission-tools.json"),JSON.stringify(snapshots,null,2));
  console.log("PASS",snapshots.length,"tool and GridFS grant combinations");
});
