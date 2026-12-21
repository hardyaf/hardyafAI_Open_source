import type { DomainTool, DomainPrincipal } from "./common.ts";
import { DomainError } from "./common.ts";
import type { ArtifactStore } from "../platform/artifacts.ts";
import type { NativeDomainContext } from "../domains/native-contracts.ts";

const text = {type:"string"};
const readActions = ["connections","repositories","repository","branch","checkout","projects","project","deployments","deployment"];
const writeActions = ["create_repository","push","create_project","rollback","add_domain"];
const destination = {connectionId:text, repository:text, branch:text, project:text, deploymentId:text};
export const websiteTools:DomainTool[] = [
  {name:"household_website_read", capability:"websites", effect:"read",
    description:"List connected website accounts, GitHub repositories and branches, or Pages projects and deployments. Checkout returns a Git bundle as a private Hardy Home artifact. Page numbers start at 1.",
    inputSchema:{type:"object",additionalProperties:false,required:["action"],properties:{
      action:{enum:readActions},...destination,page:{type:"integer",minimum:1}}}},
  {name:"household_website_publish",capability:"websites",effect:"write",
    description:"Create a GitHub repository, push an exact Git commit from a workshop Git bundle artifact, create a Git-linked Cloudflare Pages project, add a custom domain, or roll back a Pages deployment. The production branch publishes directly. Pushes to other configured branches produce previews.",
    inputSchema:{type:"object",additionalProperties:false,required:["action"],properties:{
      action:{enum:writeActions},...destination,revision:{type:"string",pattern:"^[a-f0-9]{40}$"},
      bundleArtifactId:{type:"string",pattern:"^artifact-[a-f0-9]{64}$"},name:text,organization:text,
      private:{type:"boolean"},buildCommand:text,outputDirectory:text,rootDirectory:text,domain:text}}}
];

export type WebsitePort = (args:Record<string,unknown>, write:boolean, context:NativeDomainContext)=>Promise<any>;
export async function websiteTool(invoke:WebsitePort, args:Record<string,unknown>, write:boolean, principal:DomainPrincipal,
  context:NativeDomainContext, artifacts:ArtifactStore) {
  const {bundleArtifactId,operationId,...input}=args;
  const access = {profileId:principal.profileId,canReadHousehold:principal.canReadHousehold};
  if(input.action==="push"){
    if(typeof bundleArtifactId!=="string") throw new DomainError("website_bundle_required");
    const opened=await artifacts.openDownload(bundleArtifactId,access,context.assertCurrent);
    const chunks:Buffer[]=[];
    for await(const chunk of opened.stream) chunks.push(Buffer.from(chunk));
    context.assertCurrent();
    input.bundle=Buffer.concat(chunks).toString("base64");
  }
  const result=await invoke(input,write,context);
  if(input.action!=="checkout") return result;
  const {bundle,...metadata}=result;
  const artifact=await artifacts.put({ownerProfileId:principal.profileId,conversationId:principal.conversationId,taskId:principal.taskId,audience:"private"},access,
    {kind:"output",filename:"website.bundle",mimeType:"application/octet-stream",bytes:Buffer.from(bundle,"base64")});
  return {...metadata,bundleArtifactId:artifact.id};
}
