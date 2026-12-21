import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { callWebsiteProvider, transferWebsiteGit } from "../src/connections/website-publisher.ts";

const run=promisify(execFile);
const current=()=>{};
test("Git transports exact source and binary assets, previews, private checkout and stale pushes",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"hardy-website-test-"));
  const src=path.join(root,"source"), repo=path.join(root,"owner","site.git");
  await mkdir(src); await mkdir(path.dirname(repo));
  const git=async (...args:string[])=>(await run("git",["-C",src,...args])).stdout.trim();
  // A real Git HTTP backend acts as a disposable authenticated hosting provider.
  const server=createServer((req,res)=>{
    if(req.headers.authorization!=="Basic "+Buffer.from("x-access-token:fixture").toString("base64")){
      res.writeHead(401);res.end();return;
    }
    const url=new URL(req.url!,"http://localhost");
    const child=spawn("git",["http-backend"],{env:{...process.env,GIT_PROJECT_ROOT:root,GIT_HTTP_EXPORT_ALL:"1",
      PATH_INFO:url.pathname,QUERY_STRING:url.search.slice(1),REQUEST_METHOD:req.method,
      CONTENT_TYPE:req.headers["content-type"]??"",REMOTE_USER:"website-test"}});
    const chunks:Buffer[]=[];
    req.pipe(child.stdin);child.stdout.on("data",c=>chunks.push(c));
    child.on("close",()=>{
      const data=Buffer.concat(chunks), split=data.indexOf("\r\n\r\n");
      if(split<0){res.writeHead(500);res.end();return;}
      const headers=data.subarray(0,split).toString().split("\r\n");
      for(const line of headers){const i=line.indexOf(":");if(i<=0)continue;const name=line.slice(0,i),value=line.slice(i+1).trim();
        if(name.toLowerCase()==="status")res.statusCode=parseInt(value);else res.setHeader(name,value);}
      res.end(data.subarray(split+4));
    });
  });
  try{
    await run("git",["init","--bare","-b","main",repo]);
    await git("init","-b","main");await git("config","user.name","Jarvis");await git("config","user.email","jarvis@example.invalid");
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const host=new URL("http://127.0.0.1:"+(server.address() as any).port);
    async function save(message:string){
      await writeFile(path.join(src,"index.html"),message);
      await git("add","index.html","image.bin");await git("commit","-m",message);
      const file=path.join(root,"site.bundle");await git("bundle","create",file,"HEAD");
      return {revision:await git("rev-parse","HEAD"),bundle:(await readFile(file)).toString("base64")};
    }
    await writeFile(path.join(src,"image.bin"),Buffer.from([0,255,85]));
    const request=(action:string,branch:string,more={})=>transferWebsiteGit({action,branch,repository:"owner/site",...more},"fixture",{current},host);
    const first=await save("First site"); await request("push","main",first);
    const second=await save("Second site"); await request("push","preview",second);
    assert.equal((await request("checkout","main")).revision,first.revision);
    await request("push","main",second);
    const checkout=await request("checkout","main");
    assert.equal(checkout.revision,second.revision);
    const imported=path.join(root,"checkout.bundle");await writeFile(imported,Buffer.from(checkout.bundle!,"base64"));
    const clone=path.join(root,"clone");await run("git",["clone","-b","main",imported,clone]);
    assert.deepEqual(await readFile(path.join(clone,"image.bin")),Buffer.from([0,255,85]));
    await assert.rejects(request("push","main",first),{code:"website_push_check_remote_revision"});
    assert.equal((await request("checkout","main")).revision,second.revision);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(root,{recursive:true,force:true});}
});
test("Cloudflare Git integration preserves site, branch, build settings, deployment and rollback identities",async()=>{
  const account="1".repeat(32), token="private-test-token";
  const seen:string[]=[], ctx={current}, row={id:"deploy1",environment:"production",url:"https://fixture.invalid",
    latest_stage:{name:"deploy",status:"success"},deployment_trigger:{metadata:{branch:"main",commit_hash:"a".repeat(40)}}};
  const api=async(url:any,init:any)=>{
    seen.push(String(url));assert.equal(init.headers.Authorization,"Bearer "+token);assert.equal(init.redirect,"error");
    let result:any=row;
    if(String(url).endsWith("/projects")){
      const config=JSON.parse(init.body);assert.equal(config.source.config.owner,"member");assert.equal(config.source.config.repo_name,"portfolio");
      assert.equal(config.build_config.destination_dir,"dist");assert.equal(config.production_branch,"main");
      result={name:"portfolio",subdomain:"portfolio.pages.dev",canonical_deployment:row,deployment_configs:{production:{env_vars:{SECRET:token}}}};
    }else if(String(url).includes("?"))result=[row];
    return Response.json({success:true,result});
  };
  const invoke=(action:string,extra={})=>callWebsiteProvider("cloudflare",account,token,{action,project:"portfolio",...extra},ctx,api);
  const result=await invoke("create_project",{repository:"member/portfolio",branch:"main",buildCommand:"npm run build",outputDirectory:"dist"});
  assert.equal(result.url,"https://portfolio.pages.dev");assert.ok(!JSON.stringify(result).includes(token));
  assert.equal((await invoke("deployments"))[0].revision,"a".repeat(40));
  assert.equal((await invoke("rollback",{deploymentId:"deploy1"})).id,"deploy1");
  assert.ok(seen.at(-1)!.endsWith("/pages/projects/portfolio/deployments/deploy1/rollback"));
  await assert.rejects(invoke("rollback",{deploymentId:"../other"}),{code:"invalid_website_request"});
});
