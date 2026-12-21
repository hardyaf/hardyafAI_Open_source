import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ArtifactStore, ArtifactScope, ArtifactPrincipal } from "../platform/artifacts.ts";
import { buildWorkshopProfile } from "../platform/workshop-profile.ts";
import type { WorkshopConfiguration } from "../platform/workshop-profile.ts";
import { DomainError } from "./common.ts";
const run=promisify(execFile);

export function workshopFileLinks(message:unknown):string[]{
  const value=message as any;
  const text=typeof message==="string"?message:Array.isArray(value?.content)?value.content.filter((v:any)=>v.type==="text").map((v:any)=>v.text).join("\n"):"";
  const found=new Set<string>();
  for(const match of text.matchAll(/\]\((?:workshop:|sandbox:)?(\/[^\s)]+)\)|\bMEDIA:\s*(\/[^\s]+)/g)){
    const file=decodeURIComponent(match[1]??match[2]);
    if(!file.includes("\0"))found.add(path.posix.normalize(file));
  }
  return [...found];
}

/** OpenClaw scopes Main by its agent workspace, shared by family turns. A native
 * sandbox directory identifies the same destination directly when supplied. */
export function sessionWorkshop(config:WorkshopConfiguration|undefined,workspaceDir?:string) {
  if(!config)return undefined;
  const root=path.posix.resolve(config.sandboxRoot);
  if(workspaceDir?.startsWith(root+"/")){
    const directory=path.posix.resolve(workspaceDir);
    if(path.posix.dirname(directory)===root)return {...config,workspaceSource:directory};
  }
  const native=config.skillsRoot?path.posix.dirname(config.skillsRoot):workspaceDir;
  if(!native||native==="/workspace"||!path.posix.isAbsolute(native))return config;
  const key=createHash("sha256").update(path.posix.resolve(native)).digest("hex").slice(0,32);
  return {...config,workspaceKey:"agent:main:workspace:"+key};
}

type WorkshopTarget=WorkshopConfiguration & {workspaceSource?:string;workspaceKey?:string};
type Mount={Type:string;Source:string;Destination:string;RW:boolean};
type Sandbox={Id:string;Image:string;State:{Running:boolean};Config:{Image?:string;Labels?:Record<string,string>};Mounts:Mount[]};

/** Identify the native workshop by positive evidence. Extra OpenClaw mounts
 * (skills, git-tools, etc.) are independent of the requested file transfer. */
export function selectWorkshopContainer(rows:Sandbox[],config:WorkshopTarget):string{
  const binds=buildWorkshopProfile(config).sandbox.docker.binds.map(value=>{
    const [Source,Destination,mode]=value.split(":");return{Source,Destination,RW:mode==="rw"};
  });
  const main=rows.filter(row=>row.State?.Running===true&&row.Config?.Labels?.["openclaw.sandbox"]==="1"&&
    row.Config.Labels["openclaw.sessionKey"]?.startsWith("agent:main:"));
  if(!main.length)throw new DomainError("workshop_not_running");
  const images=main.filter(row=>row.Image===config.image||(!config.image.startsWith("sha256:")&&row.Config.Image===config.image));
  if(!images.length)throw new DomainError("workshop_image_unavailable");
  const matches=images.filter(row=>
    (!config.workspaceKey||row.Config.Labels?.["openclaw.sessionKey"]===config.workspaceKey)&&
    binds.every(expected=>row.Mounts?.some(m=>m.Type==="bind"&&m.Source===expected.Source&&m.Destination===expected.Destination&&m.RW===expected.RW))&&
    row.Mounts?.some(m=>m.Type==="bind"&&m.Destination==="/workspace"&&
      path.posix.resolve(m.Source).startsWith(path.posix.resolve(config.sandboxRoot)+"/")&&
      (!config.workspaceSource||m.Source===config.workspaceSource)));
  if(!matches.length)throw new DomainError("workshop_workspace_unavailable");
  if(matches.length>1)throw new DomainError("workshop_workspace_ambiguous");
  if(!/^[a-f0-9]{64}$/.test(matches[0].Id))throw new DomainError("workshop_container_invalid");
  return matches[0].Id;
}

export async function resolveWorkshop(config:WorkshopTarget,artifacts:ArtifactStore,assertCurrent:()=>void){
  assertCurrent();
  const listed=await run("/usr/bin/docker",["ps","-q","--no-trunc","--filter","label=openclaw.sandbox=1"],{maxBuffer:1024*1024});
  const ids=listed.stdout.trim().split(/\s+/).filter(Boolean);
  if(!ids.length)throw new DomainError("workshop_not_running");
  const inspected=await run("/usr/bin/docker",["inspect",...ids],{maxBuffer:4*1024*1024});
  const rows:Sandbox[]=JSON.parse(inspected.stdout);
  const id=selectWorkshopContainer(rows,config);
  // The object store, including its parent directories, must never be writable
  // from the workshop. No host path from the tool request is ever opened.
  for(const mount of rows.find(row=>row.Id===id)!.Mounts){
    if(mount.RW&&mount.Source&&await artifacts.overlapsStorage(mount.Source))
      throw new DomainError("workshop_original_store_exposed");
  }
  assertCurrent();
  return id;
}

// All arguments are positional data. Stage in the destination directory so
// a failed or interrupted transfer leaves the previous working copy intact.
const writeCopy=`
set -eu
target=$1
if [ -d "$target" ] || [ "\${target%/}" != "$target" ]; then
  target="\${target%/}/$2"
fi
directory=\${target%/*}
[ -n "$directory" ] || directory=/
mkdir -p -- "$directory"
scratch=$(mktemp -- "$directory/.hardy-copy.XXXXXXXXXX")
trap 'rm -f -- "$scratch"' EXIT
cat > "$scratch"
actual=$(sha256sum < "$scratch")
[ "\${actual%% *}" = "$3" ] || exit 42
mv -fT -- "$scratch" "$target"
trap - EXIT
printf '%s' "$target"
`;

export async function exportWorkshopFile(options:{configuration:WorkshopTarget;artifacts:ArtifactStore;
  principal:ArtifactPrincipal;artifactId:string;destination:string;assertCurrent():void}){
  const {configuration,artifacts,principal,artifactId,destination,assertCurrent}=options;
  if(!path.posix.isAbsolute(destination)||destination.includes("\0"))throw new DomainError("workshop_file_path_invalid");
  const container=await resolveWorkshop(configuration,artifacts,assertCurrent);
  const {metadata,stream}=await artifacts.openDownload(artifactId,principal,assertCurrent);
  const proc=spawn("/usr/bin/docker",["exec","-i",container,"sh","-c",writeCopy,"workshop-export",
    destination,metadata.filename,metadata.sha256],{stdio:["pipe","pipe","ignore"]});
  const result:Buffer[]=[];
  const maxPath=Buffer.byteLength(destination)+Buffer.byteLength(metadata.filename)+1;
  let length=0;
  proc.stdout.on("data",(chunk:Buffer)=>{
    length+=chunk.length;
    if(length<=maxPath)result.push(chunk);
  });
  const [status,copy]=await Promise.allSettled([once(proc,"close"),pipeline(stream,proc.stdin)]);
  assertCurrent();
  if(status.status==="fulfilled"&&status.value[0]===42)throw new DomainError("workshop_copy_checksum_mismatch");
  if(status.status==="rejected"||status.value[0]!==0||copy.status==="rejected"||!result.length||length>maxPath)
    throw new DomainError("workshop_copy_failed");
  const workspacePath=Buffer.concat(result).toString("utf8");
  if(workspacePath!==destination&&workspacePath!==destination.replace(/\/$/,"")+"/"+metadata.filename)
    throw new DomainError("workshop_copy_failed");
  return {artifact:metadata,workspacePath,sha256:metadata.sha256,writable:true};
}

export async function captureWorkshopDeliverables(options:{configuration:WorkshopConfiguration;artifacts:ArtifactStore;
  scope:ArtifactScope;principal:ArtifactPrincipal;sourceId:string;message:unknown;assertCurrent():void}){
  return captureWorkshopFiles({...options,files:workshopFileLinks(options.message)});
}
export async function captureWorkshopFiles(options:{configuration:WorkshopConfiguration;artifacts:ArtifactStore;
  scope:ArtifactScope;principal:ArtifactPrincipal;sourceId:string;parentArtifactId?:string;files:string[];assertCurrent():void}){
  const files=options.files;if(!files.length)return[];
  if(files.some(file=>!path.posix.isAbsolute(file)||file.includes('\0')))throw new DomainError('workshop_file_path_invalid');
  const container=await resolveWorkshop(options.configuration,options.artifacts,options.assertCurrent),outputs=[];
  for(const file of files){
    options.assertCurrent();
    const filename=path.posix.basename(file),extension=path.posix.extname(file).toLowerCase();
    const mimeType=extension===".jpg"||extension===".jpeg"?"image/jpeg":extension===".png"?"image/png":
      extension===".webp"?"image/webp":extension===".svg"?"image/svg+xml":extension===".pdf"?"application/pdf":extension===".json"?"application/json":extension===".csv"?"text/csv":
      [".txt",".md",".patch",".diff",".py",".js",".mjs",".ts",".toml",".yaml",".yml",".log"].includes(extension)?"text/plain":"application/octet-stream";
    outputs.push(await options.artifacts.importOutput(options.scope,options.principal,{filename,mimeType,parentArtifactId:options.parentArtifactId,
      idempotencyKey:"workshop:"+createHash("sha256").update(options.sourceId+"\0"+file).digest("hex")},async destination=>{
        // docker cp resolves paths inside this container. It does not follow a final symlink.
        await run("/usr/bin/docker",["cp",container+":"+file,destination],{maxBuffer:1024*1024});
      },options.assertCurrent));
  }
  return outputs;
}
