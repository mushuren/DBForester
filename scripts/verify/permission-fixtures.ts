import { MongoClient, type Document } from "mongodb";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import { connectionPath, directories, Fixtures, HttpClient, port, root, Service } from "./harness.js";
import type { PermissionReport } from "../../src/shared/permissions.js";

export const output = path.join(root, "temp", "ux-007");
export const database = "library", collection = "books";
export const randomPassword = () => randomBytes(18).toString("hex");

export async function isolated(
  run:(args:{fixtures:Fixtures;service:Service;admin:HttpClient;password:string;folder:string})=>Promise<void>,
  ui = false,
) {
  const {mongo,tools} = await directories();
  await fs.mkdir(output,{recursive:true});
  const folder = await fs.mkdtemp(path.join(output,"run-"));
  const fixtures = new Fixtures(path.join(folder,"db"),mongo);
  const service = new Service(path.join(folder,"app"),tools,await port(),ui?"auto":"web");
  try {
    await service.start();
    const admin = new HttpClient(service.url);
    const { password } = await service.setup(admin);
    await run({fixtures,service,admin,password,folder});
  } finally {
    try { await service.close(); }
    finally {
      await fixtures.close();
      // Remove only the directory this invocation created, including synthetic credentials.
      assert.equal(path.dirname(folder),output);
      assert.match(path.basename(folder),/^run-[A-Za-z0-9]+$/);
      await fs.rm(folder,{force:true,recursive:true,maxRetries:5,retryDelay:250});
    }
  }
}

export async function createAccount(root:MongoClient, rawUri:string, user:string, roles:Document[]) {
  const password = randomPassword();
  await root.db("admin").command({createUser:user,pwd:password,roles});
  const base=rawUri.replace(/^mongodb:\/\/(?:[^@]*@)?/,"mongodb://"+user+":"+password+"@");
  return base.includes("authSource=") ? base : base+(base.includes("?")?"&":"?")+"authSource=admin";
}
export async function report(http:HttpClient, id:string, db=database, coll=collection,
  extra:Record<string,string>={}) {
  const params = new URLSearchParams({...db?{database:db}:{},...coll?{collection:coll}:{},...extra});
  return http.call<PermissionReport>("GET",connectionPath(id)+"/permissions?"+params);
}

export async function platformMember(admin:HttpClient,name:string,password:string,roles:Record<string,string>) {
  const { member }=await admin.call("POST","/api/members",{username:name,password});
  const actor=new HttpClient(admin.base);
  await actor.call("POST","/api/auth/login",{username:name,password});
  for(const [id,role] of Object.entries(roles))
    await admin.call("PUT",connectionPath(id)+"/grants",{user_id:member.id,role});
  return {member,actor};
}
