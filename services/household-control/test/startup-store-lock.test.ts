import test from "node:test";
import assert from "node:assert/strict";
import {Worker} from "node:worker_threads";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {HouseholdDatabase} from "../src/database.ts";
test("store startup waits for a concurrent connection before selecting WAL",async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),"hardy-startup-lock-")),filename=path.join(directory,"data.sqlite");
 const worker=new Worker(`const {parentPort,workerData}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(workerData);db.exec('BEGIN EXCLUSIVE;CREATE TABLE fixture_lock(value TEXT)');parentPort.postMessage('locked');setTimeout(()=>{db.exec('COMMIT');db.close();},150);`,{eval:true,workerData:filename});
 try{
  await new Promise((resolve,reject)=>{worker.once("message",resolve);worker.once("error",reject);});
  const database=new HouseholdDatabase(filename);database.close();
 }finally{await worker.terminate();await rm(directory,{recursive:true,force:true});}
});
