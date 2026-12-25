import assert from "node:assert/strict";
import test from "node:test";
import { catalog } from "../src/core/catalog.js";
import { authorizeCommand } from "../src/core/policy.js";
import { commandRule, commandClassification } from "../src/shared/command-permissions.js";
import { blocked, decide, type Capabilities, type PermissionContext } from "../src/shared/permissions.js";
import { aggregateRule } from "../src/shared/aggregate-permissions.js";

const entries=catalog.map(c=>({name:String(c.name),target:c.target,status:c.status}));
const standalone:Capabilities={topology:"standalone",commands:[],sessions:true,nodes:[],warning:"",
  transactions:{supported:false,reason:"单机实例不支持事务"}};
const reader:PermissionContext={database:"books",collection:"records",role:"admin",read_only:false,status:"confirmed",
  checks:[{database:"books",collection:"records",allowed:["collection/find","collection/update"]},
    {database:"books",collection:"other",allowed:["collection/insert"]}]};
const action=(command:Record<string,unknown>,caps=standalone,c=reader,db="books")=>
  decide({...c,deployment:caps},commandRule(db,command,"operation",caps,entries));

test("UX-007 every supported template has an explicit classification and agrees with platform policy",()=>{
  const supported=catalog.filter(c=>c.status==="supported");
  assert.equal(supported.length,149);
  assert.equal(supported.filter(c=>c.permissions.mongodb.actions.length===0).length,37);
  for(const entry of supported){
    assert(commandClassification(entry.name),entry.name);
    for(const mode of ["command","operation"] as const){
      const rule=commandRule("db",entry.template,mode);
      for(const role of ["reader","editor","admin"] as const)for(const read_only of [false,true]){
        let allowed=true;
        try{authorizeCommand(role,{name:"test",read_only},entry.template,mode);}
        catch{allowed=false;}
        const d=decide({...reader,status:"unknown",role,read_only},rule);
        assert.equal(!blocked(d),allowed,[entry.name,role,mode,read_only].join(" "));
      }
    }
  }
});

test("UX-007 cluster and config grants are valid alternatives for zone and balancing operations",()=>{
  const router:Capabilities={...standalone,topology:"sharded"};
  const d=(command:Record<string,unknown>,cluster:string[],shards:string[]=[],tags:string[]=[],settings:string[]=[])=>{
    const context={...reader,checks:[
      {database:"admin",collection:"",allowed:cluster.map(a=>"cluster/"+a)},
      ...Object.entries({shards,tags,settings}).map(([collection,actions])=>({
        database:"config",collection,allowed:actions.map(a=>"collection/"+a)
      })),
    ]};
    return action(command,router,context,"admin");
  };
  const add={addShardToZone:"A"},remove={removeShardFromZone:"A"},update={updateZoneKeyRange:"books.records"};
  for(const cmd of [add,remove,update]){
    assert.equal(d(cmd,["enableSharding"]).state,"available");
    assert.equal(d(cmd,[]).state,"denied");
  }
  assert.equal(d(add,[],["update"]).state,"available");
  assert.match(blocked(d(remove,[],["update"]))!,/find（config.tags）/);
  assert.equal(d(remove,[],["update"],["find"]).state,"available");
  assert.equal(d(update,[],["find"],["update","remove","find"]).state,"available");
  assert.match(blocked(d(update,[],["find"],["update","find"]))!,/remove（config.tags）/);
  assert.equal(d({balancerStatus:1},[],[],[],["find"]).state,"available");
  assert.match(blocked(d({balancerStart:1},[],[],[],["find"]))!,/update（config.settings）/);
  assert.equal(d({balancerStop:1},[],[],[],["update"]).state,"available");
  const change={configureCollectionBalancing:"books.records",enableBalancing:true};
  assert.match(blocked(action(change,router))!,/splitChunk.*moveChunk/);
  for (const [name,permission] of Object.entries({
    abortMoveCollection:"moveCollection",abortUnshardCollection:"unshardCollection",
    abortReshardCollection:"reshardCollection",commitReshardCollection:"reshardCollection",
    cleanupReshardCollection:"reshardCollection",balancerCollectionStatus:"enableSharding",
    mergeChunks:"splitChunk",mergeAllChunksOnShard:"splitChunk",setAllowMigrations:"moveChunk",
  })){
    const command={[name]:"books.records"};
    assert(blocked(action(command,router))?.includes(permission+"（books.records）"),name);
    assert.equal(action(command,standalone).state,"unsupported",name);
  }
});

test("UX-007 direct shard data access is distinct from local maintenance and single-shard mode",()=>{
  const restricted={...standalone,topology:"replica_set" as const,shard:true,directShardRestricted:true};
  const onShard=(body:Record<string,unknown>)=>action(body,restricted);
  assert.equal(onShard({find:"records"}).state,"unsupported");
  assert.match(onShard({find:"records"}).reason!,/mongos/);
  assert.equal(onShard({rolesInfo:1}).state,"denied");
  assert.equal(onShard({listCollections:1,nameOnly:true,authorizedCollections:true}).state,"unsupported");
  assert.equal(onShard({connectionStatus:1}).state,"available");
  assert.equal(onShard({abortTransaction:1}).state,"available");
  assert.equal(onShard({serverStatus:1}).state,"denied");
  assert.equal(action({find:"records"},{...restricted,directShardRestricted:false}).state,"available");
});

test("UX-007 clone, metadata and lock checks use their effective action scope",()=>{
  const ctx={...reader,checks:[
    {database:"books",collection:"records",allowed:["collection/find","collection/validate","database/validate"]},
    {database:"books",collection:"copy",allowed:["collection/insert","collection/convertToCapped"]},
  ]};
  const cmd=(body:Record<string,unknown>)=>action(body,standalone,ctx);
  const clone={cloneCollectionAsCapped:"records",toCollection:"copy",size:4096};
  assert.match(blocked(cmd(clone))!,/createIndex（books.copy）/);
  ctx.checks[1].allowed.push("collection/createIndex");
  assert.equal(cmd(clone).state,"available");
  assert.equal(cmd({create:"copy",capped:true,size:8192}).state,"available");
  assert.equal(cmd({validateDBMetadata:1,db:"books",collection:"records"}).state,"available");
  assert.match(blocked(cmd({validateDBMetadata:1}))!,/所有数据库/);
  assert.match(blocked(cmd({lockInfo:1}))!,/serverStatus/);
});

test("UX-007 self-service actions use the authentication database without disclosing the account",()=>{
  const self={...reader,identity:{users:[{user:"account",db:"books"}],roles:[],privileges:[]},
    checks:[{database:"books",collection:"records",allowed:["database/changeOwnCustomData","database/changeOwnPassword"]},
      {database:"admin",collection:"",allowed:["database/changeOwnCustomData"]}]};
  const member={...self,identity:undefined};
  for(const change of [{customData:{}},{pwd:"fixture"},{mechanisms:["SCRAM-SHA-256"]}]) {
    const cmd={updateUser:"account",...change};
    assert.equal(action(cmd,standalone,self).state,"available");
    assert.equal(action({...cmd,updateUser:"other"},standalone,self).state,"denied");
    assert.equal(action(cmd,standalone,member).state,"unknown");
    assert.doesNotMatch(JSON.stringify(action(cmd,standalone,member)),/account/);
    assert.equal(action(cmd,standalone,reader).state,"denied");
  }
  assert.equal(action({updateUser:"account",customData:{}},standalone,self,"admin").state,"denied");
  assert.equal(action({updateUser:"account",roles:["read"],customData:{}},standalone,self).state,"denied");
  self.checks[0].allowed.push("database/changeCustomData");
  assert.equal(action({updateUser:"other",customData:{}},standalone,member).state,"available");
});

test("UX-007 an edited command resolves the real action, namespaces, upserts and alternatives",()=>{
  assert(!blocked(action({explain:{find:"records"}})));
  assert.match(blocked(action({explain:{find:"other"}}))!,/find（books.other）/);
  assert.match(blocked(action({findAndModify:"records",remove:true}))!,/remove/);
  assert(!blocked(action({update:"records",updates:[{u:{}}]})));
  assert.match(blocked(action({update:"records",updates:[{upsert:true}]}))!,/insert/);
  const batch={bulkWrite:1,nsInfo:[{ns:"books.records"},{ns:"books.other"}]};
  assert(!blocked(action({...batch,ops:[{update:0},{insert:1}]})));
  assert.match(blocked(action({...batch,ops:[{insert:1},{delete:0}]}))!,/remove（books.records）/);
  assert(!blocked(action({create:"other"})));
  assert(!blocked(action({create:"records"},standalone,{...reader,checks:[
    {database:"books",collection:"records",allowed:["collection/createCollection"]},
  ]})));
  assert(blocked(action({create:"other",capped:true})));
  assert(!blocked(action({listCollections:1,nameOnly:true,authorizedCollections:true})));
  assert(blocked(action({listCollections:1,nameOnly:true})));
  assert(!blocked(action({listDatabases:1})));
  assert(blocked(action({listDatabases:1,authorizedDatabases:false})));
  assert(!blocked(action({connectionStatus:1,showPrivileges:true})));
  assert.equal(action({killOp:1,op:2}).state,"unknown");
  assert.equal(action({customCommand:"target"}).state,"unknown");
  assert.equal(action({explain:{find:"other"}},standalone,{...reader,status:"unknown"}).state,"unknown");
});

test("UX-007 deployment restrictions precede grants, and a known supported command may still be denied",()=>{
  assert.match(blocked(action({listShards:1}))!,/mongos/);
  const secondary:Capabilities={...standalone,topology:"replica_set",writable:false,primaryOnly:["setDefaultRWConcern"]};
  assert.equal(action({setDefaultRWConcern:1},secondary).state,"unsupported");
  assert.equal(action({find:"records"},secondary).state,"available");
  const limited={...reader,checks:[{database:"books",collection:"records",allowed:[],has_database_grant:false}]};
  assert.equal(action({listCollections:1,nameOnly:true,authorizedCollections:true},standalone,limited).state,"denied");
  assert.match(blocked(action({replSetGetStatus:1}))!,/副本集/);
  const router:Capabilities={...standalone,topology:"sharded",commands:["listShards","serverStatus"]};
  assert.equal(action({listShards:1},router).state,"denied");
  assert.equal(action({serverStatus:1},router).state,"denied");
  assert.equal(action({getLog:"global"},router).state,"unsupported");
  assert.equal(action({update:"records"},{...standalone,topology:"replica_set",writable:false}).state,"unsupported");
  assert.equal(action({analyzeShardKey:"books.records"},{...standalone,topology:"replica_set",shard:true}).state,"unsupported");
  const stream=[{$changeStream:{}}];
  assert.equal(decide(reader,aggregateRule("books","records",stream,standalone)).state,"unsupported");
  assert.match(blocked(decide(reader,aggregateRule("books","records",stream,router)))!,/changeStream/);
  assert.match(blocked(decide(reader,aggregateRule("books",1,stream,router)))!,/changeStream（books）/);
  assert(!blocked(action({abortTransaction:1},standalone,{...reader,read_only:true})));
});
