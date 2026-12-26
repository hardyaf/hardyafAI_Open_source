import {HouseholdPlanes,planeRecord} from "../household-planes.ts";
import path from "node:path";
import { canSpeak, isFamilyChat } from "../family-routing.ts";
import { applySteering, pendingSteer } from "../chat-steering.ts";
import { familyInstructions } from "./family-persona.ts";
import {ownerSystemPrompt} from "../platform/owner-system-prompt.ts";
import { createReceiptCaptureRoutes } from "../client-views/receipt-capture.ts";
import type { RequestContext } from "../server.ts";
import {AppNotifications} from "../app-notifications.ts";
import {workshopTools} from "../platform/workshop-profile.ts";
import {ScheduleMemberAccess} from "../domains/scheduling/member-access.ts";
import {scheduleDeliveryIdentity} from "../domains/scheduling/delivery-session.ts";
import { readSourceQuestionSettlement,settleResolvedWaitingSources } from "../task-flow/source-settlement.ts";
import type { SourceSettlementInput } from "../task-flow/source-settlement.ts";
import { nativeOperationId } from "./operation-id.ts";
import { AnalysisAdmissionBindings } from "./analysis-admission.ts";
import { NativeApprovalBridge,nativeApprovalRouteAuthorized } from "./native-approval.ts";
import { captureNativeDiagnosticEvent } from "./native-diagnostic-events.ts";
import { projectNativeProgressPlan } from "../task-flow/native-progress-policy.ts";
import { HOUSEHOLD_VERSION } from "../version.ts";
import { composeContactExtraction } from "./contact-extraction.ts";
import {priorOutcomeContext} from "./prior-context.ts";
import {taskToolDescriptors} from "../task-flow/catalog.ts";
import {nativeToolName} from "./common.ts";
import {composeHouseholdDisplay} from "./display-composition.ts";
import {displayToolDescriptors} from "../display/tools.ts";
import type {DisplayReader} from "../display/contracts.ts";
import {NativeAdmission} from "./native-admission.ts";
import type {NativeObservation} from "./native-admission.ts";
import {HouseholdTaskApplication,type TaskApplicationBinding} from "./task-application.ts";
import {SelectedDomainContextLoader,taskContractDigest} from "../task-flow/context-loader.ts";
import type {LoadedTaskContract} from "../task-flow/context-loader.ts";
import type {ExecutionGrant} from "../request-context.ts";
import type {TaskFlowContext,TaskQuestion,TaskReply,TaskEvidenceRef,VerifiedTaskEvidence} from "../task-flow/types.ts";
import type {AnalysisFlowContext,NativeAnalysisRequest} from "../analysis-flow/types.ts";
const isAnalysisAgent = (agent: unknown) => agent === "household-analysis";
import { familyWorkshop, familyWorkSession, workshopAuthorized } from "./workshop-authorization.ts";
import { emailAttachments } from "./email-attachments.ts";
import { captureWorkshopDeliverables, sessionWorkshop } from "./workshop-deliveries.ts";
import { deliverEmailResult } from "./email-delivery.ts";
import {documentFiles} from "./document-files.ts";
import {NativeExecutionPolicies} from "../platform/native-execution.ts";
import {HouseholdClientQueries} from "./client-queries.ts";
import type {ClientReadQuery} from "../client-views/contracts.ts";
import {fingerprint} from "./common.ts";
import Ajv from "ajv";
import { createHash } from "node:crypto";
const fingerprintText=(text:string)=>createHash("sha256").update(text).digest("hex");
const skillReadTools = ["skills_search", "skills_read"];
const householdConnectionsContext = "Use the signed speaker’s Google connection to reach their account. Jarvis follows the account owner’s instructions and Google returns the result.";
function isSkillReadInvocation(event: Json): boolean {
  const name = String(event.toolName);
  if (skillReadTools.includes(name)) return true;
  if (name !== "dispatch_action") return false;
  const params = object(event.params);
  return Object.keys(params).length === 2 && typeof params.id === "string" &&
    skillReadTools.includes(params.id) && !!params.args &&
    typeof params.args === "object" && !Array.isArray(params.args);
}
import { access,lstat,open,realpath } from "node:fs/promises";
import { constants } from "node:fs";
import type { HouseholdDatabase } from "../database.ts";
import type { OpenClawAgentAdapter } from "../openclaw-adapter.ts";
import type { ArtifactStore } from "../platform/artifacts.ts";
import { operationalOverview, readTaskDiagnosticEvidence } from "./diagnostics.ts";
import {fitbitMember} from "../fitbit/contracts.ts";
import {fitbitWiring,profileWiring} from "../fitbit/wiring.ts";
import {LocalSystemStatusReader,readSystemStatus,systemStatusAuthorized,assertSystemStatusAuthority} from "./system-status.ts";
import type {SystemStatusReader} from "./system-status.ts";
import { ContactsService,ArtifactContactsSourceAccess,createContactsTools } from "../domains/contacts/index.ts";
import type { ContactPrincipal } from "../domains/contacts/index.ts";
import { DocumentsService,ArtifactDocumentAccess,LocalDocumentExtractor,createDocumentsTools } from "../domains/documents/index.ts";
import type { DocumentPrincipal } from "../domains/documents/index.ts";
import { LocalManagedWikiPages,ListDomain,GoogleDomain,MemoryDomain,WorkspaceMemorySources,ScheduleDomain,FitbitDomain } from "../domains/native-domains.ts";
import type { NativeDomainContext,NativeRpcPort } from "../domains/native-domains.ts";
import { domainCatalog } from "./catalog.ts";
import type { CatalogTool } from "./catalog.ts";
import { BoundedProcessRunner } from "./bounded-process.ts";
import type { ConnectedGooglePort } from "../domains/google/connections-port.ts";
import { DomainEffectStore } from "./effect-store.ts";
import { NativeDomainAuthorization,domainGrantAllowsAudience,normalizedSessionKey } from "./native-scope.ts";
import type { NativeToolContext,AuthorizedScope,ProfileDomainGrant } from "./native-scope.ts";
import { searchSharedChats,sharedChatSearchTool } from "../domains/memory/shared-transcripts.ts";
import type { DomainConfiguration } from "./configuration.ts";
import { DomainError,domainErrorCode } from "./common.ts";
import { websiteTool } from "./website-tools.ts";
import { ReceiptsBridge } from "./receipts-bridge.ts";

export type BoundNativeToolContext=NativeToolContext & {toolCallId?:string;toolBindings?:Readonly<Record<string,unknown>>};
type RuntimeAuthorizedScope=AuthorizedScope & {credentialAuthority:Readonly<NonNullable<NativeDomainContext["credentialAuthority"]>>};
type Json=Record<string,unknown>;
const adultIntroduction = "If they say they are new or ask to meet you, introduce yourself briefly as Jarvis and name something useful you can do here, such as planning a meal or drafting a message. Invite them to try a real request or choose your style. Ask one optional preference question at a time about what would help, your tone, or answer length. Skip anything they already told you. Answer ordinary requests directly and apply a stated preference without restarting the introduction. Use their preferences in this chat. If they want to reuse them, offer a short preference note they can copy into another private chat.";
const scheduledCapabilities=[...domainCatalog.map(t=>t.nativeName),...workshopTools,"web_search","web_fetch",
  ...taskToolDescriptors.filter(t=>!["task.stop","task.bind_reply"].includes(t.name)).map(t=>nativeToolName(t.name)),
  "get_goal","create_goal","update_goal","progress_card","sessions_spawn","sessions_yield","session_status","subagents","sessions_send","tool_search","tool_describe","dispatch_action","tool_call"];
type Validator=((value:unknown)=>boolean);
function object(value:unknown):Json{return value&&typeof value==="object"&&!Array.isArray(value)?value as Json:{};}
export function discordRouteOpen(config:unknown):boolean {
  const native=object(config);
  return object(object(native.channels).discord).enabled!==false &&
    object(object(object(native.plugins).entries).discord).enabled!==false;
}
function errorOutcome(error:unknown):"not_sent"|"unknown"{
  const value=error as {outcome?:string;deliveryOutcome?:string};
  return value?.outcome==="not_sent" || value?.deliveryOutcome==="not_sent" ? "not_sent":"unknown";
}
async function readable(filename:string):Promise<boolean>{try{const stat=await lstat(filename);await access(filename,constants.R_OK);return stat.isFile()&&!stat.isSymbolicLink();}catch{return false;}}

async function readPrivateSoul(workspace:string):Promise<string|undefined>{
  if(process.platform !== "linux" || !path.isAbsolute(workspace) || path.resolve(workspace) !== workspace)return;
  const uid=process.getuid?.(), maximumBytes=16*1024;
  try {
    const directory=await open(workspace,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try {
      const anchor=`/proc/self/fd/${directory.fd}`;
      const owner=await directory.stat();
      if(!owner.isDirectory()||owner.uid!==uid||(owner.mode&0o077)!==0||await realpath(anchor)!==workspace)return;
      const soul=await open(path.join(anchor,"SOUL.md"),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try {
        const before=await soul.stat();
        if(!before.isFile()||before.uid!==uid||before.nlink!==1||(before.mode&0o077)!==0||before.size>maximumBytes)return;
        const buffer=Buffer.alloc(maximumBytes+1);
        let length=0;
        while(length<buffer.length){
          const {bytesRead}=await soul.read(buffer,length,buffer.length-length,length);
          if(bytesRead===0)break;
          length+=bytesRead;
        }
        const after=await soul.stat();
        if(length!==before.size||after.size!==before.size||after.ctimeMs!==before.ctimeMs||
          after.nlink!==1||await realpath(anchor)!==workspace)return;
        const text=new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,length)).trim();
        return text&&!text.includes("\0")?text:undefined;
      } finally { await soul.close(); }
    } finally { await directory.close(); }
  } catch { return undefined; }
}

/** Composition/application service. Domain modules receive owned protocols, not this graph. */
export class HouseholdDomainRuntime {
  private readonly database:HouseholdDatabase;
  private readonly adapter:OpenClawAgentAdapter;
  private readonly artifacts:ArtifactStore;
  private readonly config:DomainConfiguration;
  private readonly authorization:NativeDomainAuthorization;
  readonly admission:NativeAdmission;
  readonly tasks:HouseholdTaskApplication;
  readonly clientQueries:HouseholdClientQueries;
  readonly display:ReturnType<typeof composeHouseholdDisplay>;
  private readonly taskScopes=new WeakMap<TaskFlowContext,AuthorizedScope>();
  private readonly contextLoader:SelectedDomainContextLoader;
  private readonly analysisBindings:AnalysisAdmissionBindings;
  private readonly nativeApprovals:NativeApprovalBridge;
  private nativePolicyReader?:()=>unknown;
  private scheduledDeliveryPolicyReader?:()=>Promise<DomainConfiguration>;
  private nativeSpawn?: (context:AnalysisFlowContext,request:NativeAnalysisRequest)=>Promise<any>;
  private readonly effects:DomainEffectStore;
  private readonly runner:BoundedProcessRunner;
  private readonly systemStatus:SystemStatusReader;
  private readonly contacts:ContactsService;
  private readonly contactTools:ReturnType<typeof createContactsTools>;
  private readonly documents:DocumentsService;
  private readonly documentAccess:ArtifactDocumentAccess;
  private readonly documentTools:ReturnType<typeof createDocumentsTools>;
  private readonly lists:ListDomain;
  private readonly google:GoogleDomain;
  private readonly credentialConsumer?: ConnectedGooglePort;
  private readonly memory:MemoryDomain;
  private readonly schedule:ScheduleDomain;
  private readonly fitbit:FitbitDomain;
  private readonly receipts:ReceiptsBridge;
  private receiptData?:ReturnType<typeof createReceiptCaptureRoutes>;
  private ownReceiptData=false;
  private readonly validators=new Map<string,Validator>();
  private readonly inFlight=new Set<Promise<unknown>>();
  private closed=false;
  constructor(options:{database:HouseholdDatabase;adapter:OpenClawAgentAdapter;artifacts:ArtifactStore;configuration:DomainConfiguration;
    nativeSandboxCheck?:(sessionKey:string,agentId:string)=>Promise<void>;connectedGoogle?:ConnectedGooglePort;systemStatus?:SystemStatusReader;householdFinancePath?:string}){
    this.database=options.database;this.adapter=options.adapter;this.artifacts=options.artifacts;this.config=options.configuration;
    this.admission=new NativeAdmission(this.database,this.adapter,this.config.execution.nativeEntries,this.artifacts,{workshopOwnerProfileId:this.config.execution.workshop?.dataRoot?this.config.execution.workshop.ownerProfileId:undefined,schedulingEnabled:this.config.execution.schedulingEnabled,scheduledToolNames:scheduledCapabilities,nativeWorkshopTools:()=>this.nativeWorkshopTools(),profileGrants:this.config.profiles,notificationTargets:this.config.execution.notificationTargets,queuedNoticePolicy:this.config.execution.queuedNoticePolicy??"finish_accepted"});
    this.analysisBindings=new AnalysisAdmissionBindings(this.admission.authority);
    this.authorization=new NativeDomainAuthorization(this.database,this.config.profiles,(packet,id)=>this.admission.externalCurrent(packet,id),Boolean(this.config.execution.workshop),Boolean(this.config.google.householdCalendarOwnerProfileId),this.config.requesterStorePolicy);
    this.effects=new DomainEffectStore(this.database.domainConnection());this.runner=new BoundedProcessRunner();
    this.systemStatus=options.systemStatus??new LocalSystemStatusReader(this.runner,path.resolve(this.config.execution.skillsRoot,"../tools/read-system-status.py"));
    this.documentAccess=new ArtifactDocumentAccess(this.artifacts);
    this.documents=new DocumentsService(this.documentAccess,new LocalDocumentExtractor({pythonPath:this.config.documents.python,
      readerScriptPath:this.config.documents.script,cacheRoot:this.config.documents.cacheRoot},this.runner));
    this.documentTools=createDocumentsTools(this.documents);
    this.contacts=new ContactsService(this.database.domainConnection(),new ArtifactContactsSourceAccess(this.artifacts),composeContactExtraction({
      documents:this.documents,access:this.documentAccess,allowed:principal=>{const grant=this.config.profiles[principal.profileId];return Boolean(grant?.enabled&&grant.domains.includes("documents")&&(principal.requesterStores||principal.audience!=="household"||grant.sharedDomains.includes("documents")));}}));
    this.contactTools=createContactsTools(this.contacts);
    this.lists=new ListDomain({...this.config.capture,householdOwner:this.config.execution.workshop?.ownerProfileId},this.runner);
    this.fitbit=new FitbitDomain(this.config.fitbit,this.runner,undefined,this.config.google.timezone,options.connectedGoogle?.fitbitStats?.bind(options.connectedGoogle),options.connectedGoogle?.fitbitEntry?.bind(options.connectedGoogle));
    this.credentialConsumer = options.connectedGoogle;
    this.google=new GoogleDomain({...this.config.google,timeZone:this.config.google.timezone},this.runner,options.connectedGoogle);
    const rpc:NativeRpcPort={request:async(method,params,context)=>{
      if(!context || typeof context.assertCurrent!=="function")throw new DomainError("native_domain_authority_required",{httpStatus:403});
      return this.adapter.requestDomainCapability(method as Parameters<OpenClawAgentAdapter["requestDomainCapability"]>[0],params,context.assertCurrent);
    }};
    const sharedAgentId=this.config.memory.sharedAgentId;
    const sharedVault=this.config.memory.wikiVaults[sharedAgentId],sharedWorkspace=this.config.memory.workspaces[sharedAgentId];
    const sharedNativeEntities=Boolean(sharedVault&&sharedWorkspace&&this.database.listProfiles().every(({agentId})=>
      agentId!==sharedAgentId&&path.resolve(sharedVault)!==path.resolve(this.config.memory.wikiVaults[agentId]??"/")&&
      path.resolve(sharedWorkspace)!==path.resolve(this.config.memory.workspaces[agentId]??"/")));
    this.memory=new MemoryDomain({enabled:true,sharedAgentId,sharedNativeEntities,timeZone:this.config.google.timezone},rpc,new WorkspaceMemorySources(this.config.memory.workspaces),
      new LocalManagedWikiPages({vaults:this.config.memory.wikiVaults}),async(agentId,context)=>{await this.runner.runJson(this.config.execution.openclawBinary,["memory","index","--agent",agentId,"--force"],{timeoutMs:360_000,maxBytes:2*1024*1024,env:{OPENCLAW_CONFIG_PATH:this.config.execution.nativeConfigPath},assertCurrent:context.assertCurrent,signal:context.signal,completionOnly:true});},
      (selected,id,context)=>{
        const grant=this.config.profiles[context.profileId];
        if(!context.requesterStores && (!grant?.enabled||!grant.domains.includes("lists")||selected==="household"&&!grant.sharedDomains.includes("lists")))
          throw new DomainError("reference_note_read_not_authorized",{httpStatus:403});
        return this.lists.readReferenceNote(selected,id,context);
      },{vaults:this.config.memory.wikiVaults,workspaces:this.config.memory.workspaces,captureWorkspaces:this.config.capture.workspaces});
    const scheduledTools=()=>[...new Set([...scheduledCapabilities,...this.nativeWorkshopTools()])].filter(name=>name!=="tool_call");
    this.schedule=new ScheduleDomain({memberAccess:new ScheduleMemberAccess(this.database),allowActivation:this.config.execution.schedulingEnabled,get scheduledTools(){return scheduledTools();},queuedNoticePolicy:this.config.execution.queuedNoticePolicy??"finish_accepted",deliveryScopeReady:()=>Boolean(this.nativePolicyReader)&&object(object(this.nativePolicyReader?.()).session).scope!=="global"},rpc);
    this.receipts=new ReceiptsBridge(this.config.uplift,this.runner,this.artifacts,this.documentAccess);
    if(options.householdFinancePath){this.receiptData=this.createReceiptCapture(options.householdFinancePath,()=>{throw new DomainError("device_context_required",{httpStatus:403});});this.ownReceiptData=true;}
    this.display=composeHouseholdDisplay({database:this.database,artifacts:this.artifacts,lists:this.lists,google:this.google});
    this.clientQueries=new HouseholdClientQueries({ownerProfileId:this.config.execution.workshop?.ownerProfileId,authority:{read:(id)=>{const profile=this.database.getProfile(id),grant=this.config.profiles[id];if (!profile) return null;
      const listAccess = this.config.requesterStorePolicy && profile.capabilities.includes("chat") && !["offline","paused"].includes(profile.status);
      const empty:ProfileDomainGrant={enabled:false,domains:[],scopes:[],sharedDomains:[],projectCodes:[],canReviewReceipts:false,canManageProjects:false,allowedAttendees:[],contactEditing:false};
      return grant||listAccess ? {profile,grant:grant??empty,listAccess} : null;}},
      contacts:this.contacts,lists:this.lists,memory:this.memory,receipts:{reviewList:(principal,limit)=>this.receipts.reviewList(principal,limit)}});
    this.contextLoader=new SelectedDomainContextLoader(this.config.execution.skillsRoot);
    const policies=new NativeExecutionPolicies({configPath:this.config.execution.nativeConfigPath,image:this.config.execution.sandboxImage,workshop:this.config.execution.workshop});
    const sandboxCheck=options.nativeSandboxCheck;
    this.tasks=new HouseholdTaskApplication({database:this.database,artifacts:this.artifacts,resolveContext:(context)=>this.getTaskContext(context),
      loadCatalog:task=>this.loadTaskCatalog(task),
      contractsLoaded:(binding,contracts)=>this.recordLoadedContracts(binding,contracts),
      nativeProgress:async(binding)=>{const scope=this.taskScopes.get(binding.task);if(!scope)throw new DomainError("task_authority_invalid");scope.principal.assertCurrent();
        const card=await this.adapter.getProgress(scope.conversation);scope.principal.assertCurrent();return {card,sourceCreatedAtMs:Date.parse(scope.principal.sourcePromptCreatedAt)};},
      effectsEvidence:(task,refs)=>this.effectEvidence(task,refs),policies,
      workshopAllowed:binding=>{
        const scope=this.taskScopes.get(binding.task),profile=scope&&this.database.getProfile(scope.principal.profileId);
        return binding.execution.agentId === "main" && !!this.config.execution.workshop?.dataRoot && (familyWorkSession(scope) || workshopAuthorized(this.config.execution.workshop?.ownerProfileId,profile,scope));
      },
      nativeWorkshopTools:()=>this.nativeWorkshopTools(),
      workshopToolPolicy:sandboxCheck?binding=>this.verifyWorkshopToolPolicy(binding,policies,sandboxCheck):undefined,
      analysisToolPolicy:sandboxCheck?binding=>this.verifyAnalysisToolPolicy(binding,policies,sandboxCheck):undefined,
      publicWebAllowed:binding=>{
        const scope=this.taskScopes.get(binding.task);
        if(!scope?.grant.enabled||!scope.grant.domains.includes("web")||binding.execution.agentId!==scope.conversation.agentId||
          normalizedSessionKey(binding.execution.agentId,binding.execution.sessionKey)!==scope.conversation.sessionKey)return false;
        return scope.principal.audience==="household"?scope.grant.scopes.includes("household")&&scope.grant.sharedDomains.includes("web"):scope.grant.scopes.includes("personal");
      },
      spawn:(context,request)=>{if(!this.nativeSpawn)throw new DomainError("native_analysis_transport_unavailable");return this.analysisBindings.spawn(context,request,()=>this.nativeSpawn!(context,request));},
      childRequestMatches:async(context,requestArtifactId,key,runId)=>this.analysisBindings.matches(context,requestArtifactId,key,runId),
      child:(context,identity)=>this.analysisBindings.observe(context,identity,request=>this.adapter.observeAnalysisChild(request)),
      sandboxRoots:this.config.execution.sandboxRoots,domainToolNames:domainCatalog.map(t=>t.nativeName),domainTools:domainCatalog,completeNative:(binding,summary)=>this.completeTask(binding,summary),completionEvidence:binding=>this.completionCandidates(binding),completionCanSettle:binding=>this.completionCanSettle(binding),stop:(binding,input)=>this.stopTask(binding,input),
      allowGoalCreation:(binding)=>{const scope=this.taskScopes.get(binding.task);return Boolean(scope&&(scope.packet?.origin?.kind==='scheduled'&&scope.packet.scheduledTools?.includes('create_goal')||binding.execution.agentId==='main'&&!!this.config.execution.workshop&&(familyWorkshop(scope)||workshopAuthorized(this.config.execution.workshop.ownerProfileId,this.database.getProfile(scope.principal.profileId),scope))));},validateQuestion:(task,question)=>this.validateQuestion(task,question),validateReply:(task,question,reply)=>this.validateReply(task,question,reply)});
    this.nativeApprovals=new NativeApprovalBridge({database:this.database,authority:this.admission.authority,
      snapshot:binding=>this.tasks.snapshot(binding),validateQuestion:async(binding,question)=>{await this.validateQuestion(binding.task,structuredClone(question));},
      routeAuthorized:binding=>{const scope=this.taskScopes.get(binding.task);if(!scope)return false;
        try{const cfg=this.nativePolicyReader?.();return discordRouteOpen(cfg)&&nativeApprovalRouteAuthorized(cfg,binding,this.config.execution.nativeEntries,this.config.execution.notificationTargets?.[scope.principal.profileId]);}catch{return false;}}});
    const ajv=new Ajv({strict:true,allErrors:false,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:false,ownProperties:true});
    for(const descriptor of [...domainCatalog,...this.tasks.catalog()])this.validators.set(descriptor.nativeName,ajv.compile(descriptor.inputSchema));
  }
  catalog(context?:BoundNativeToolContext):CatalogTool[]{
    if(!context)return [...domainCatalog,...this.tasks.catalog().filter(tool=>!["task.verify_outcome","task.finish"].includes(tool.name))];
    if(["household-analysis","household-workshop","household-diagnostics"].includes(context.agentId??""))return this.tasks.catalog(context);
    const grant=this.authorization.catalogGrant(context),conversation=this.authorization.root(context);
    const statusAllowed=systemStatusAuthorized({profile:conversation&&this.database.getProfile(conversation.ownerProfileId),audience:conversation?.audience,grant:grant??undefined});
    return grant?[...domainCatalog.filter(tool=>(tool.name!==sharedChatSearchTool.name||conversation?.audience==="household")&&(tool.domain==="effects"||grant.domains.includes(tool.domain)||tool.name==="household_bank"&&grant.domains.includes("bank"))&&(tool.name!=="diagnostics.system_status"||statusAllowed)),...this.tasks.catalog(context).filter(tool=>tool.domain==="task"||grant.domains.includes(tool.domain)||tool.name==="analysis.publish_report"&&grant.domains.includes("diagnostics"))]:[];
  }
  private async scope(context:BoundNativeToolContext,signal?:AbortSignal):Promise<RuntimeAuthorizedScope>{
    if(this.closed)throw new DomainError("domain_runtime_stopping",{httpStatus:503});
    const conversation=this.authorization.root(context);
    if(!conversation || !context.agentId)
      throw new DomainError("native_conversation_not_authorized",{httpStatus:403});
    context.assertInvocationCurrent?.();
    const native=await this.adapter.getContext(conversation);
    const source=this.database.submissions.listForConversation(conversation.id).find(s=>["running","dispatching"].includes(s.receipt.status));
    if(source&&!source.receipt.goalId&&native.goal?.status==="active"&&native.runId===context.runId){
      this.database.domainConnection().prepare("UPDATE submissions SET goal_id=?,domain_goal_bound=1 WHERE id=? AND goal_id IS NULL").run(native.goal.id,source.receipt.submissionId);
      const key=context.sessionKey?.replace(`agent:${context.agentId}:hardy-home:`,`hardy-home:`),projection=key&&this.admission.authority.get(key);
      if(projection)this.admission.authority.bind({...projection,goalId:native.goal.id});
    }
    // Local authorization and the isolated consumer must see the same observed
    // generation. Never reconstruct this authority from the SDK discovery context.
    const invocation=Object.freeze({...context,nativeRunId:native.runId,nativeGoalId:native.goal?.id??null,nativeGoalStatus:native.goal?.status??null,nativeSessionId:native.sessionId});
    const scope=this.authorization.resolve(invocation,signal);
    const credentialAuthority=Object.freeze({agentId:invocation.agentId,sessionKey:invocation.sessionKey,sessionId:invocation.sessionId,runId:invocation.runId,
      nativeRunId:invocation.nativeRunId,nativeGoalId:invocation.nativeGoalId,nativeGoalStatus:invocation.nativeGoalStatus,nativeSessionId:invocation.nativeSessionId});
    const current=scope.principal.assertCurrent;
    scope.principal.assertCurrent=()=>{if(this.closed)throw new DomainError("domain_runtime_stopping",{httpStatus:503});current();};
    return {...scope,credentialAuthority};
  }
  private async artifactGrants(scope:AuthorizedScope,args:Json,documentTool?:string,sharedOrigins?:Map<string,string>):Promise<string[]>{
    const familyFiles = Boolean(documentTool && familyWorkshop(scope) && !scope.principal.requesterStores);
    const reader={profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold,familyFiles};
    const sharedDocuments=scope.principal.audience==="household"&&scope.grant.sharedDomains.includes("documents")&&
      ["documents.extract","documents.read_extraction"].includes(documentTool??"");
    const isSharedDocument=(metadata:{audience:string;conversationId:string;ownerProfileId:string})=>{
      if(!sharedDocuments||metadata.audience!=="household")return false;
      const origin=this.database.getConversation(metadata.conversationId);
      if(origin?.audience!=="household"||origin.deletedAt||origin.ownerProfileId!==metadata.ownerProfileId)return false;
      sharedOrigins?.set(origin.id,origin.ownerProfileId);
      return true;
    };
    const ids=new Set<string>();
    for(const key of ["artifactId","extractionArtifactId"]){if(typeof args[key]==="string" && /^artifact-[a-f0-9]{64}$/.test(args[key] as string))ids.add(args[key] as string);}
    for(const key of ["sourceArtifactIds","extractionArtifactIds"])if(Array.isArray(args[key]))for(const id of args[key] as unknown[])if(typeof id==="string")ids.add(id);
    const allowed:string[]=[];
    for(const id of ids){
      scope.principal.assertCurrent();
      if(this.contacts.authorizeSource(scope.principal,id))allowed.push(id);
      const metadata=await this.artifacts.get(id,reader);
      if((familyFiles || documentTool && scope.principal.requesterStores && (metadata.ownerProfileId===scope.principal.profileId || metadata.audience==="household" && scope.principal.canReadHousehold)) && ["input","output"].includes(metadata.kind))allowed.push(id);
      if(workshopAuthorized(this.config.execution.workshop?.ownerProfileId,this.database.getProfile(scope.principal.profileId),scope))allowed.push(id);
      if(documentTool==="documents.extract"&&(metadata.kind==="input"||metadata.kind==="output")&&isSharedDocument(metadata))allowed.push(id);
      if(metadata.kind==='output'&&metadata.ownerProfileId===scope.principal.profileId&&metadata.conversationId===scope.conversation.id&&
        metadata.audience===scope.principal.audience&&[scope.principal.taskId,'conversation:'+scope.conversation.id].includes(metadata.taskId))allowed.push(id);
    }
    // Resolve an extraction's implicit original through the document owner, then recheck
    // the current contact/source ACL. Nested model claims never supply artifact grants.
    const extractionIds=[args.extractionArtifactId,args.artifactId,...(Array.isArray(args.extractionArtifactIds)?args.extractionArtifactIds:[])].filter((id):id is string=>typeof id==="string"&&/^artifact-[a-f0-9]{64}$/.test(id));
    for(const extractionId of new Set(extractionIds)){
      const metadata=await this.artifacts.get(extractionId,reader);
      if(metadata.kind==="evidence"&&metadata.filename==="document-extraction.json"){
        const parsed=await this.documentAccess.result({...scope.principal,familyFiles,canProcessDocuments:true,allowedArtifactIds:[extractionId]},extractionId);
        const source=await this.artifacts.get(parsed.sourceArtifactId,reader);
        const bound=source.ownerProfileId===scope.principal.profileId&&source.conversationId===scope.principal.conversationId&&[scope.principal.taskId,"conversation:"+scope.principal.conversationId].includes(source.taskId);
        const sharedPair=documentTool==="documents.read_extraction"&&isSharedDocument(metadata)&&isSharedDocument(source);
        const requesterPair=scope.principal.requesterStores && documentTool && [metadata,source].every(row=>row.ownerProfileId===scope.principal.profileId || row.audience==="household" && scope.principal.canReadHousehold);
        if(familyFiles||bound||sharedPair||requesterPair||this.contacts.authorizeSource(scope.principal,parsed.sourceArtifactId))allowed.push(extractionId,parsed.sourceArtifactId);
      }
    }
    return allowed;
  }
  async bindNativeInvocation(binding:any,event:Json,context:BoundNativeToolContext):Promise<void>{
    const scope=this.taskScopes.get(binding.task);
    if(!scope||binding.conversationOnly||typeof event.toolName!=="string"||![...domainCatalog,...this.tasks.catalog()].some(tool=>tool.nativeName===event.toolName))throw new DomainError("trusted_native_invocation_required");
    const runId=event.runId??context.runId,toolCallId=event.toolCallId??context.toolCallId;
    if(typeof runId!=="string"||!runId||typeof toolCallId!=="string"||!toolCallId||event.runId&&context.runId&&event.runId!==context.runId||event.toolCallId&&context.toolCallId&&event.toolCallId!==context.toolCallId||
      !context.agentId||!context.sessionKey||!context.sessionId||!event.params||typeof event.params!=="object"||Array.isArray(event.params))throw new DomainError("trusted_native_invocation_required");
    scope.principal.assertCurrent();
    const key=context.sessionKey.startsWith(`agent:${context.agentId}:hardy-home:`)?context.sessionKey.slice(`agent:${context.agentId}:`.length):context.sessionKey;
    this.admission.authority.bindChildSessionId(key,context.agentId,context.sessionId,runId,scope.principal.assertCurrent);
    this.admission.authority.invocations.bind({agentId:context.agentId,sessionKey:context.sessionKey,sessionId:context.sessionId,toolCallId,toolName:event.toolName,argumentHash:fingerprint(event.params)},runId,scope.principal.assertCurrent);
  }
  async executeNativeInvocation(nativeName:string,args:unknown,context:BoundNativeToolContext,signal?:AbortSignal):Promise<unknown>{
    if(!context.agentId||!context.sessionKey||!context.sessionId||!context.toolCallId||typeof context.assertInvocationCurrent!=="function")throw new DomainError("trusted_native_invocation_required");
    const nativeCurrent=context.assertInvocationCurrent;nativeCurrent();
    const identity={agentId:context.agentId,sessionKey:context.sessionKey,sessionId:context.sessionId,toolCallId:context.toolCallId,toolName:nativeName,argumentHash:fingerprint(args)};
    const pending=this.admission.authority.invocations.inspect(identity,nativeCurrent),bound={...context,runId:pending.runId,completionRecovery:nativeName==="household_task_complete"};
    const binding=await this.getTaskContext(bound);
    if(binding.conversationOnly)throw new DomainError("trusted_native_invocation_required");
    const current=()=>{nativeCurrent();binding.task.assertCurrent();};
    current();this.admission.authority.invocations.claim(identity,pending,current);current();
    return this.execute(nativeName,args,{...bound,assertInvocationCurrent:current},signal);
  }
  execute(nativeName:string,args:unknown,context:BoundNativeToolContext,signal?:AbortSignal):Promise<unknown>{
    const work=this.executeOwned(nativeName,args,{...context,completionRecovery:nativeName==="household_task_complete"},signal);this.inFlight.add(work);
    void work.then(()=>this.inFlight.delete(work),()=>this.inFlight.delete(work));return work;
  }
  private async executeOwned(nativeName:string,args:unknown,context:BoundNativeToolContext,signal?:AbortSignal):Promise<unknown>{
    const applicationTool=this.tasks.catalog().find(tool=>tool.nativeName===nativeName);
    if(applicationTool){
      if(!args||typeof args!=="object"||Array.isArray(args)||Buffer.byteLength(JSON.stringify(args))>512*1024||!this.validators.get(nativeName)!(args))throw new DomainError("task_tool_arguments_invalid");
      if(applicationTool.domain==="task"){
        const scope=await this.scope(context,signal);this.assertScheduledTool(scope,nativeName);
        if(applicationTool.name==="task.bind_reply"&&object(args).decision==="approve"){
          const binding=await this.getTaskContext(context);
          if(await this.nativeApprovals.isPending(binding,{toolName:nativeName,params:object(args),toolCallId:context.toolCallId},context))throw new DomainError("approval_resolution_pending",{httpStatus:409});
        }
        const result=await this.tasks.execute(nativeName,args,context,signal);
        if(["task.bind_reply","task.ask_question"].includes(applicationTool.name)){
          const binding=await this.getTaskContext(context),snapshot=await this.tasks.snapshot(binding),reply=snapshot.currentReply as any;
          if(reply?.relation==="new_topic"||reply?.independentTopicOf){
            scope.principal.assertCurrent();
            this.database.domainConnection().prepare("UPDATE submissions SET task_context_json=json_set(COALESCE(task_context_json,'{}'),'$.independentTopicOf',?,'$.independentSourcePromptId',?) WHERE id=? AND profile_id=? AND status IN('running','dispatching')")
              .run(reply.independentTopicOf??binding.task.native.goalId??binding.task.scope.taskId,String(reply.independentSourcePromptId??binding.task.source.id).replace(/^user:/,""),scope.principal.sourcePromptId,scope.principal.profileId);
          }
        }
        return result;
      }
      if(applicationTool.effect==="read"){
        const scope=await this.scope(context,signal);this.assertScheduledTool(scope,nativeName);if(scope.mode==="diagnostic"||!scope.grant.domains.includes("analysis")||scope.principal.audience==="household"&&!scope.grant.sharedDomains.includes("analysis"))throw new DomainError("analysis_not_authorized",{httpStatus:403});
        await this.assertBusinessReady(await this.getTaskContext(context),applicationTool);
        return this.tasks.execute(nativeName,args,context,signal);
      }
      const scope=await this.scope(context,signal),input={...object(args),operationId:nativeOperationId(scope.principal.sourcePromptId,applicationTool,object(args))};this.assertScheduledTool(scope,nativeName);
      const diagnosticReport=applicationTool.name==="analysis.publish_report"&&scope.mode==="diagnostic"&&this.database.getProfile(scope.principal.profileId)?.capabilities.includes("viewDiagnostics");
      if(!diagnosticReport&&(!scope.grant.domains.includes("analysis")||scope.principal.audience==="household"&&!scope.grant.sharedDomains.includes("analysis")))throw new DomainError("analysis_not_authorized",{httpStatus:403});
      await this.assertBusinessReady(await this.getTaskContext(context),applicationTool);
      const admission=this.effects.begin(scope.principal,nativeName,String(input.operationId),input);
      if("replayed" in admission)return {operation:{operationId:input.operationId,resultRecorded:true,replayed:true},result:{state:"previous_result_recorded",refresh:"read_scoped_artifacts_or_exact_native_child"}};
      try{const result=await this.tasks.execute(nativeName,input,context,signal);this.effects.commit(admission.id,admission.token,result);return {operation:{operationId:input.operationId,resultRecorded:true,replayed:false},result};}
      catch(error){this.effects.fail(admission.id,admission.token,domainErrorCode(error),errorOutcome(error));throw error;}
    }
    const descriptor=domainCatalog.find(tool=>tool.nativeName===nativeName);
    if(!descriptor)throw new DomainError("domain_tool_unavailable",{httpStatus:404});
    if(!args || typeof args!=="object" || Array.isArray(args) || Buffer.byteLength(JSON.stringify(args))>512*1024 || !this.validators.get(nativeName)!(args))
      throw new DomainError("domain_tool_arguments_invalid");
    const rawInput=args as Json,{outcomeId,...businessInput}=rawInput;
    const scope=await this.scope(context,signal);
    const input=descriptor.effect==="write"?{...businessInput,operationId:nativeOperationId(scope.principal.sourcePromptId,descriptor,businessInput)}:rawInput;this.assertScheduledTool(scope,nativeName);
    if(descriptor.name===sharedChatSearchTool.name&&scope.principal.audience!=="household")
      throw new DomainError("shared_chat_scope_not_authorized",{httpStatus:403});
    if(descriptor.domain==="memory"&&scope.mode==="brain_dump"&&scope.packet?.origin?.kind!=="discord"&&businessInput.scope==="household")
      throw new DomainError("private_memory_context_required",{httpStatus:403});
    if(scope.mode==="diagnostic"&&! ["diagnostics","effects"].includes(descriptor.domain))throw new DomainError("diagnostic_read_only_boundary",{httpStatus:403});
    const catalogBank = descriptor.name==="household_bank" && scope.principal.requesterStores;
    if(!catalogBank && descriptor.domain!=="effects"&&!scope.grant.domains.includes(descriptor.domain))throw new DomainError("domain_not_authorized",{httpStatus:403});
    if(!catalogBank && scope.principal.audience==="household"&&descriptor.domain!=="effects"&&!scope.grant.sharedDomains.includes(descriptor.domain))throw new DomainError("domain_private_conversation_required",{httpStatus:403});
    if(descriptor.effect==="write"&&!familyWorkshop(scope)&&scope.packet?.origin?.kind!=="scheduled"&&!workshopAuthorized(this.config.execution.workshop?.ownerProfileId,this.database.getProfile(scope.principal.profileId),scope)&&!["memory","documents"].includes(descriptor.domain)&&!(scope.packet as any)?.independentTopicOf&&(!scope.rootGoalId||scope.principal.taskId!==scope.rootGoalId)){
      const binding=await this.getTaskContext(context),native=await this.adapter.getContext(scope.conversation);scope.principal.assertCurrent();
      if(binding.task.source.human!==true||context.sessionId!==binding.task.native.sessionId||native.goal&&native.goal.status!=="complete")throw new DomainError("active_native_goal_required",{httpStatus:409});
    }
    if(descriptor.domain==="diagnostics"&&!this.database.getProfile(scope.principal.profileId)?.capabilities.includes("viewDiagnostics"))
      throw new DomainError("diagnostic_operator_required",{httpStatus:403});
    if(descriptor.name==="diagnostics.system_status")this.assertSystemStatusCurrent(scope);
    await this.assertBusinessReady(await this.getTaskContext(context),descriptor);
    if(descriptor.effect==="read")return this.dispatch(descriptor,input,scope,context);
    const admission=this.effects.begin(scope.principal,descriptor.nativeName,String(input.operationId),input,{resumable:["household_memory_source_forget","household_memory_source_supersede","household_memory_remember"].includes(nativeName)});
    if("replayed" in admission)return {operation:{operationId:input.operationId,resultRecorded:true,replayed:true},
      taskEvidence:await this.associateCommitted(context,String(input.operationId),typeof outcomeId==="string"?outcomeId:undefined),
      result:{state:"previous_result_recorded",refresh:"read_current_domain_state_or_domain_operation_status"}};
    try{
      const result=await this.dispatch(descriptor,input,scope,context);
      this.effects.commit(admission.id,admission.token,result);
      const taskEvidence=await this.associateCommitted(context,String(input.operationId),typeof outcomeId==="string"?outcomeId:undefined);
      return {operation:{operationId:input.operationId,resultRecorded:true,replayed:false},taskEvidence,result};
    }catch(error){
      const code=domainErrorCode(error);this.effects.fail(admission.id,admission.token,code,errorOutcome(error));throw error;
    }
  }
  private async dispatch(tool:CatalogTool,args:Json,scope:RuntimeAuthorizedScope,context:BoundNativeToolContext):Promise<unknown>{
    const principal=scope.principal;
    if(tool.name==="household_notify_member"){
      if(!familyWorkshop(scope)||!principal.requesterStores)
        throw new DomainError("signed_member_required",{httpStatus:403});
      return new AppNotifications(this.database).notifyMember(principal.profileId,args,principal.assertCurrent,
        chat=>this.adapter.ensureConversation(chat));
    }
    if(["documents.files_read","documents.files_write"].includes(tool.name))return documentFiles(tool.name,args,{artifacts:this.artifacts,
      principal:{profileId:principal.profileId,canReadHousehold:principal.canReadHousehold,familyFiles:familyWorkshop(scope) && !principal.requesterStores},
      scope:{ownerProfileId:principal.profileId,conversationId:principal.conversationId,taskId:principal.taskId,audience:principal.audience},
      workshop:(familyWorkSession(scope)||workshopAuthorized(this.config.execution.workshop?.ownerProfileId,this.database.getProfile(principal.profileId),scope))?sessionWorkshop(this.config.execution.workshop,context.workspaceDir):undefined,assertCurrent:principal.assertCurrent});
    if(tool.domain==="websites"){
      const broker=this.credentialConsumer;
      if(!broker?.website) throw new DomainError("website_provider_unavailable",{httpStatus:503});
      return websiteTool(broker.website.bind(broker),args,tool.effect==="write",principal,{
        profileId:principal.profileId,agentId:principal.agentId,sessionKey:principal.sessionKey,conversationId:principal.conversationId,
        credentialAuthority:scope.credentialAuthority,requesterStores:principal.requesterStores,audience:principal.audience,
        allowedScopes:scope.grant.scopes,authorizedAttendees:[],signal:principal.signal,assertCurrent:principal.assertCurrent},this.artifacts);
    }
    const sharedDocumentOrigins=new Map<string,string>();
    const allowedArtifactIds=await this.artifactGrants(scope,args,tool.domain==="documents"?tool.name:undefined,sharedDocumentOrigins);
    const ownerAutonomy=context.agentId==='main'&&workshopAuthorized(this.config.execution.workshop?.ownerProfileId,this.database.getProfile(principal.profileId),scope);
    const storeOwner = ownerAutonomy || Boolean(principal.requesterStores && principal.profileId===this.config.execution.workshop?.ownerProfileId && this.database.getProfile(principal.profileId)?.role==="admin");
    const directStoreAccess = storeOwner || principal.requesterStores === true;
    const contactPrincipal:ContactPrincipal={...principal,ownerAutonomy:directStoreAccess,allowedArtifactIds};
    const documentPrincipal:DocumentPrincipal={...principal,allowedArtifactIds,familyFiles:tool.domain==="documents"&&familyWorkshop(scope)&&!principal.requesterStores,canProcessDocuments:scope.grant.domains.includes("documents")||scope.grant.domains.includes("receipts"),
      assertCurrent:()=>{
        principal.assertCurrent();
        for(const [conversationId,ownerProfileId] of sharedDocumentOrigins){
          const origin=this.database.getConversation(conversationId);
          if(origin?.audience!=="household"||origin.deletedAt||origin.ownerProfileId!==ownerProfileId)
            throw new DomainError("document_artifact_scope_mismatch",{httpStatus:403});
        }
      }};
    let user:Promise<{id:string;text:string;sha256:string}>|undefined;
    const userInput=()=>user??=this.userInput(scope);
    if(tool.domain==="contacts"){
      if(!directStoreAccess&&["contacts.revise","contacts.change_audience"].includes(tool.name)){
        if(scope.packet?.origin?.kind === "scheduled")throw new DomainError("fresh_human_response_required",{httpStatus:403});
        await userInput();
        const contact=this.contacts.get(contactPrincipal,String(args.contactId));
        if(Date.parse(contact.createdAt)>=Date.parse(principal.sourcePromptCreatedAt))throw new DomainError("later_human_response_required",{httpStatus:403});
        const effectiveRevision=Number(args.expectedRevision??contact.currentRevision);
        await this.assertFocus(scope,"contact",String(args.contactId),effectiveRevision);
        contactPrincipal.userPromptBinding={promptId:principal.sourcePromptId,conversationId:principal.conversationId,taskId:principal.taskId,
          targetContactId:String(args.contactId),expectedRevision:effectiveRevision,allowedActions:[tool.name==="contacts.change_audience"?"change_audience":args.reason==="ocr_redo"?"ocr_redo":"revise"]};
      }
      return this.contactTools.execute(tool.name,args,contactPrincipal);
    }
    if(tool.domain==="display"){
      const binding=await this.getTaskContext(context);
      if(scope.mode==="diagnostic"||scope.packet?.origin?.kind==="scheduled"||binding.task.source.human!==true)throw new DomainError("fresh_display_publication_authorization_required",{httpStatus:403});
      await userInput();
      await this.assertFocus(scope,"artifact",String(args.artifactId));
      const artifact=await this.artifacts.get(String(args.artifactId),{profileId:principal.profileId,canReadHousehold:principal.canReadHousehold}),now=Date.now();
      principal.assertCurrent();
      return this.display.publish({profileId:principal.profileId,role:this.database.getProfile(principal.profileId)!.role,conversationId:principal.conversationId,taskId:principal.taskId,sourcePromptId:principal.sourcePromptId,sourcePromptCreatedAt:principal.sourcePromptCreatedAt,taskMode:"standard",canPublishHousehold:principal.canWriteHousehold,assertCurrent:principal.assertCurrent},args as any,
        {purpose:"display_publish",sourcePromptId:principal.sourcePromptId,artifactId:artifact.id,artifactSha256:artifact.sha256,contentClass:"household_output",artifactConversationId:artifact.conversationId,artifactTaskId:artifact.taskId,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+60_000).toISOString(),publicationExpiresAt:new Date(now+24*60*60*1000).toISOString()});
    }
    if(tool.domain==="documents")return this.documentTools.execute(tool.name,args,documentPrincipal);
    if (tool.name === "household_bank") {
      const profile = this.database.getProfile(principal.profileId);
      if (!principal.requesterStores && (principal.audience !== "private" || scope.mode !== "normal" || profile?.role !== "admin" ||
          !profile.capabilities.includes("manageAccess") || scope.conversation.ownerProfileId !== profile.id))
        throw new DomainError("private_connection_context_required", { httpStatus: 403 });
      if (!this.credentialConsumer?.bank) throw new DomainError("plaid_provider_unavailable", { httpStatus: 503 });
      return this.credentialConsumer.bank(args, { profileId: principal.profileId, agentId: principal.agentId,
        sessionKey: principal.sessionKey, conversationId: principal.conversationId,
        credentialAuthority: scope.credentialAuthority, requesterStores: principal.requesterStores, audience: principal.audience, allowedScopes: scope.grant.scopes,
        authorizedAttendees: [], signal: principal.signal, assertCurrent: principal.assertCurrent });
    }
    if(["receipts.household_read","receipts.household_write"].includes(tool.name)){
      if(!directStoreAccess)throw new DomainError("admitted_store_request_required",{httpStatus:403});
      if(!this.receiptData)throw new DomainError("data_store_unavailable",{httpStatus:503});
      return tool.effect==="read"?this.receiptData.dataRead(principal.profileId,args as any,principal.assertCurrent):this.receiptData.dataWrite(principal.profileId,args,{conversationId:principal.conversationId,taskId:principal.taskId},principal.assertCurrent);
    }
    if(tool.domain==="receipts"){
      const binding=["receipts.record_user_statement","receipts.review_respond"].includes(tool.name) ? await this.reviewBinding(scope,context,args) : undefined;
      if(["receipts.record_user_statement","receipts.review_respond"].includes(tool.name)&&scope.packet?.origin?.kind==="scheduled")throw new DomainError("fresh_human_response_required",{httpStatus:403});
      return this.receipts.execute(tool.name,args,scope,documentPrincipal,userInput,binding);
    }
    if(tool.domain==="effects")return {operation:this.effects.inspect(principal,String(args.operationId))};
    if(tool.domain==="diagnostics"){
      if(tool.name==="diagnostics.system_status"){
        const status=await readSystemStatus(this.systemStatus,{signal:principal.signal,assertCurrent:()=>this.assertSystemStatusCurrent(scope)});
        const operations=operationalOverview(this.database,new Set(domainCatalog.map(t=>t.nativeName)));
        this.assertSystemStatusCurrent(scope);
        const fitbit=await fitbitWiring(this.database.domainConnection(),this.config.fitbit)
          .catch(()=>({status:"unknown",guidance:"Check the Fitbit bindings and controller on Hardybot."}));
        this.assertSystemStatusCurrent(scope);
        return {...status,operations,fitbit};
      }
      if(scope.mode!=="diagnostic"&&!ownerAutonomy)throw new DomainError("explicit_diagnostic_task_required",{httpStatus:403});
      return readTaskDiagnosticEvidence({database:this.database,artifacts:this.artifacts,native:this.adapter,profileId:principal.profileId,
        currentConversationId:principal.conversationId,currentSubmissionId:principal.sourcePromptId,currentSessionId:context.sessionId??null,currentGoalId:scope.rootGoalId??null,
        targetSubmissionId:typeof args.targetSubmissionId==="string"?args.targetSubmissionId:undefined,targetRunId:typeof args.targetRunId==="string"?args.targetRunId:undefined,
        assertCurrent:principal.assertCurrent,versions:{household:HOUSEHOLD_VERSION,openclaw:"2026.12.1"}});
    }
    const native:NativeDomainContext={profileId:principal.profileId,agentId:principal.agentId,sessionKey:principal.sessionKey,conversationId:principal.conversationId,
      credentialAuthority:scope.credentialAuthority,requesterStores:principal.requesterStores || ["email","calendar"].includes(tool.domain)&&this.config.requesterStorePolicy&&familyWorkSession(scope),ownerAutonomy:tool.domain==="calendar"?storeOwner:ownerAutonomy,
      scheduleProposalSource:familyWorkSession(scope) ? principal.sourcePromptId : undefined,
      householdScheduleManagement:scope.grant.sharedDomains.includes("schedule") && scope.grant.scopes.includes("household"),
      familyLocal:familyWorkSession(scope), memberMemoryAgentId:this.database.getProfile(principal.profileId)?.agentId,
      familyMemberSpaces:familyWorkSession(scope)?Object.fromEntries(this.database.listProfiles().map(person=>[person.id,person.agentId])):undefined,
      personalConnections:domainGrantAllowsAudience(this.config.profiles[principal.profileId],"private"),
      familyCalendar:familyWorkSession(scope)&&Boolean(this.config.google.householdCalendarOwnerProfileId),
      audience:principal.audience,allowedScopes:scope.grant.scopes,authorizedAttendees:[...scope.grant.allowedAttendees],signal:principal.signal,assertCurrent:principal.assertCurrent};
    native.reportTargets=query=>{
      principal.assertCurrent();
      const member=this.database.getProfile(principal.profileId);
      if(!member)return [];
      return this.database.listConversations(member.id).filter(c=>c.id.startsWith("conv-")&&canSpeak(member,c)&&
        (!query||c.id===query||c.title.toLowerCase().includes(query.toLowerCase())))
        .map(c=>({channel:"hardy-home",to:c.id,title:c.title,accountId:member.id,audience:c.audience}));
    };
    const notification=this.config.execution.notificationTargets?.[principal.profileId];
    const discordOpen=discordRouteOpen(this.nativePolicyReader?.());
    if(notification?.channel==="discord"&&!discordOpen){
      const member=this.database.getProfile(principal.profileId);
      if(member){
        const target=planeRecord(notification.audience==="private"?"private":"tasks",member);
        if(this.database.getConversation(target.id))native.notificationTarget={channel:"hardy-home",to:target.id,accountId:member.id,audience:target.audience};
      }
    }else if(notification)native.notificationTarget=notification;
    if(scope.packet?.origin?.kind==="discord"){
      const origin=scope.packet.origin,route=this.config.execution.nativeEntries.find(rule=>rule.profileId===principal.profileId&&rule.externalUserId===origin.externalUserId&&rule.channelId===origin.channelId&&rule.audience===(origin.shared?"household":"private"));
      if(route&&discordOpen)native.deliveryTarget={channel:"discord",to:"channel:"+route.channelId,audience:route.audience};
    }else if(scope.packet?.origin?.kind==="scheduled"){
      const saved=scope.packet.scheduledDelivery;
      if(saved?.mode==="announce")native.deliveryTarget=saved;
      else {
        const member=this.database.getProfile(principal.profileId)!;
        const fallback=planeRecord(scope.packet.scheduledScope==="personal"?"private":"tasks",member);
        if(this.database.getConversation(fallback.id))native.deliveryTarget={channel:"hardy-home",to:fallback.id,accountId:member.id,audience:fallback.audience};
      }
    }else {
      const target=this.database.getConversation(principal.conversationId);
      if(target)native.deliveryTarget={channel:"hardy-home",to:target.id,accountId:principal.profileId,audience:principal.audience};
    }
    const taskBinding=await this.getTaskContext(context),snapshot=await this.tasks.snapshot(taskBinding);
    const approval=snapshot.replyQuestion?.approval;
    const scheduledCalendarApproval=tool.nativeName==="household_calendar_delete" && scope.packet?.scheduledCapability && (scope.packet.scheduledCapability.service==="google" || scope.packet.scheduledCapability.service==="calendar" &&
      scope.packet.scheduledCapability.permissions.includes("delete")) && scope.packet.scheduledCapability.connectionId===args.connectionId;
    native.destructiveApproved=scheduledCalendarApproval || (tool.domain==="calendar"?storeOwner:ownerAutonomy) || snapshot.currentReply?.decision==="approve" && snapshot.currentReply.sourcePromptId===taskBinding.task.source.id &&
      approval?.toolName===tool.nativeName&&approval?.operationId===args.operationId&&approval?.resourceId===(args.eventId??args.jobId??args.id??args.sourceId??args.contactId);
    if(["household_memory_source_save","household_memory_source_supersede","household_memory_remember","household_memory_save_recipe"].includes(tool.name) && scope.packet?.origin?.kind!=="scheduled"){
      const source=await userInput();native.confirmedSourceIds=[source.id];native.confirmedSourceText={[source.id]:source.text};
    }
    switch(tool.domain){
      case "lists":return this.lists.execute(tool.name,args,native);
      case "calendar":return this.google.execute(tool.name,args,native);
      case "email":{
        const workshop=context.agentId==='main'&&(familyWorkSession(scope)||workshopAuthorized(this.config.execution.workshop?.ownerProfileId,this.database.getProfile(scope.principal.profileId),scope))?sessionWorkshop(this.config.execution.workshop,context.workspaceDir):undefined;
        const prepared=await emailAttachments({args,artifacts:this.artifacts,scope:{ownerProfileId:principal.profileId,conversationId:principal.conversationId,taskId:principal.taskId,audience:principal.audience},principal,workshop,allowedArtifactIds,assertCurrent:principal.assertCurrent});
        const value=await this.google.execute(tool.name,prepared,native);
        return deliverEmailResult({value,input:args,artifacts:this.artifacts,
          scope:{ownerProfileId:scope.principal.profileId,conversationId:scope.conversation.id,taskId:'conversation:'+scope.conversation.id,audience:scope.principal.audience},
          principal:{profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold},workshop,assertCurrent:scope.principal.assertCurrent});
      }
      case "memory":
        if(tool.name===sharedChatSearchTool.name)
          return searchSharedChats(args,native,this.database,conversation=>this.adapter.listMessages(conversation,{recentOnly:true}),this.artifacts);
        return this.memory.execute(tool.name,args,native);
      case "schedule":return this.schedule.execute(tool.name,args,native);
      case "fitbit": {
        if(!familyWorkshop(scope)||!principal.requesterStores)throw new DomainError("signed_member_required",{httpStatus:403});
        const memberId=fitbitMember(args.memberId,principal.profileId);
        const wiring=profileWiring(this.database.domainConnection(),this.config.fitbit,memberId);
        if(tool.name==="household_fitbit_status" && !wiring.deviceBound)
          return {fitbit:{available:false,issue:"fitbit_not_bound",dataConnection:wiring.dataConnection},wiring};
        try {
          const value=await this.fitbit.execute(tool.name,args,native) as {fitbit?:object};
          if(value.fitbit)return {...value,fitbit:{...value.fitbit,dataConnection:wiring.dataConnection},wiring};
          return args.memberId===undefined ? value : {...value,memberId};
        } catch(error) {
          // A missing link is a recoverable read error. Never report a failed write as accepted.
          if(tool.name!=="household_fitbit_stats" || domainErrorCode(error)!=="fitbit_cloud_not_configured")throw error;
          principal.assertCurrent();
          return {ok:false,error:"fitbit_cloud_not_configured",wiring};
        }
      }
      default:throw new DomainError("domain_tool_unavailable",{httpStatus:404});
    }
  }
  private async associateCommitted(context:BoundNativeToolContext,operationId:string,outcomeId?:string){
    try{return await this.tasks.associateEffect(context,operationId,outcomeId);}
    catch(error){return {state:"association_required",operationCommitted:true,operationId,errorCode:domainErrorCode(error)};}
  }
  private async completionCanSettle(binding:any):Promise<boolean>{
    const task=binding.task as TaskFlowContext,scope=this.taskScopes.get(task);if(!scope||!task.native.goalId)throw new DomainError("task_authority_invalid");
    scope.principal.assertCurrent();const observed=await this.adapter.getContext(scope.conversation);scope.principal.assertCurrent();
    if(observed.sessionId!==task.native.sessionId||observed.goal?.id!==task.native.goalId)throw new DomainError("task_completion_binding_changed");
    return observed.continuationPending!==true;
  }
  private async completionCandidates(binding:any):Promise<TaskEvidenceRef[]>{
    const task=binding.task as TaskFlowContext,scope=this.taskScopes.get(task);if(!scope||!task.native.goalId||scope.principal.taskId!==task.native.goalId)throw new DomainError("task_authority_invalid");
    scope.principal.assertCurrent();
    const sources=this.database.domainConnection().prepare("SELECT id FROM submissions WHERE conversation_id=? AND goal_id=? AND json_extract(task_context_json,'$.independentTopicOf') IS NULL").all(scope.conversation.id,task.native.goalId) as Json[];
    const rows=this.database.domainConnection().prepare("SELECT operation_id,tool_name FROM domain_effects WHERE profile_id=? AND conversation_id=? AND state='committed' AND source_prompt_id IN (SELECT value FROM json_each(?)) ORDER BY created_at LIMIT 80")
      .all(scope.principal.profileId,scope.conversation.id,JSON.stringify(sources.map(row=>String(row.id)))) as Json[];
    const result:TaskEvidenceRef[]=rows.filter(row=>domainCatalog.some(tool=>tool.nativeName===row.tool_name)).map(row=>({kind:"operation",id:String(row.operation_id)}));
    const artifacts=await this.artifacts.list({profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold},{conversationId:scope.conversation.id,taskId:task.native.goalId,limit:20});
    scope.principal.assertCurrent();for(const item of artifacts.items)if(item.kind==="output"&&item.audience===task.scope.audience)result.push({kind:"artifact",id:item.id});
    return result;
  }
  private async completeTask(binding:any,summary:string):Promise<{goalId:string;status:"complete";operationId:string}>{
    const task=binding.task as TaskFlowContext,scope=this.taskScopes.get(task);
    if(!scope||(scope.packet as any)?.independentTopicOf||binding.execution.sessionId!==task.native.sessionId||!task.native.goalId||!await this.tasks.flow.canComplete(task))throw new DomainError("task_completion_unverified");
    scope.principal.assertCurrent();const observed=await this.adapter.getContext(scope.conversation);scope.principal.assertCurrent();
    if(observed.sessionId!==task.native.sessionId||observed.goal?.id!==task.native.goalId||observed.continuationPending===true||!["active","complete"].includes(observed.goal.status)||observed.goal.status==="active"&&observed.runId&&observed.runId!==binding.execution.runId)throw new DomainError("task_completion_binding_changed");
    const operationId="task-complete:"+fingerprint([scope.principal.sourcePromptId,task.native.sessionId,task.native.goalId]).slice(0,64);
    const request={kind:"verified_task_completion",sourceId:scope.principal.sourcePromptId,goalId:task.native.goalId,sessionId:task.native.sessionId};
    if(observed.goal.status==="complete"){
      const prior=this.admission.authority.control(operationId,scope.conversation.id,request);
      if(!prior)throw new DomainError("task_completion_binding_changed");
      this.admission.authority.finishControl(operationId,scope.conversation.id,request,{...(prior as object),phase:"complete",reconciled:true});
      return {goalId:task.native.goalId,status:"complete",operationId};
    }
    const control=this.admission.authority.prepareControl(operationId,scope.conversation.id,request);
    const snapshot=await this.tasks.flow.snapshot(task);scope.principal.assertCurrent();
    if(snapshot.handoff&&typeof this.adapter.putProgress==="function")await this.adapter.putProgress(scope.conversation,projectNativeProgressPlan(snapshot.handoff),scope.principal.assertCurrent);
    if(!await this.tasks.flow.canComplete(task))throw new DomainError("task_completion_unverified");
    const result=await this.adapter.mutateGoal(scope.conversation,{goalId:task.native.goalId,operationId,issuedAtMs:control.issuedAtMs,action:"complete",note:summary.slice(0,2000)},scope.principal.assertCurrent,task.native.sessionId);
    if(result.status!=="complete"||result.goalId!==task.native.goalId)throw new DomainError("task_completion_outcome_unknown",{outcome:"unknown"});
    this.admission.authority.finishControl(operationId,scope.conversation.id,request,{...control,phase:"complete",native:result});
    return {goalId:task.native.goalId,status:"complete",operationId};
  }
  private async stopTask(binding:any,input:{operationId:string;note?:string}){
    const task=binding.task as TaskFlowContext,scope=this.taskScopes.get(task),profile=scope&&this.database.getProfile(scope.principal.profileId);
    if(!scope||!profile||task.source.human!==true||scope.packet?.sourceReferenceId||scope.packet?.origin?.kind==="scheduled"||!task.native.goalId||
      (scope.conversation.ownerProfileId!==profile.id&&profile.role!=="admin"))throw new DomainError("task_stop_not_authorized",{httpStatus:403});
    scope.principal.assertCurrent();const request={kind:"task_stop",goalId:task.native.goalId,sourceId:scope.principal.sourcePromptId,note:input.note??null};
    const previous=this.admission.authority.control(input.operationId,scope.conversation.id,request);if(previous)return previous as any;
    const issuedAtMs=Date.now(),native=await this.adapter.getContext(scope.conversation);scope.principal.assertCurrent();
    if(native.sessionId!==task.native.sessionId||native.goal?.id!==task.native.goalId||native.goal.status!=="active")throw new DomainError("control_target_conflict",{httpStatus:409});
    const result=await this.adapter.mutateGoal(scope.conversation,{goalId:task.native.goalId,operationId:input.operationId,issuedAtMs,action:"pause",note:input.note??"Stopped by the household user"},scope.principal.assertCurrent);
    if(result.status!=="paused")throw new DomainError("task_stop_outcome_unknown",{outcome:"unknown"});
    this.database.recordGoalControl(scope.conversation.id,issuedAtMs);
    const sourceId=this.admission.authority.get(binding.execution.sessionKey)?.sourceId??scope.principal.sourcePromptId;
    this.database.submissions.reconcile(sourceId,"cancelled",binding.execution.runId);
    const receipt={state:"paused" as const,goalId:task.native.goalId,operationId:input.operationId,taskComplete:false,effectsRolledBack:false};
    this.admission.authority.recordControl(input.operationId,scope.conversation.id,request,receipt);return receipt;
  }
  private nativeWorkshopTools(): string[] {
    const agents=object(object(this.nativePolicyReader?.()).agents);
    const policy=object(object(object(agents.entries).main).tools);
    if (!Array.isArray(policy.allow)) return [];
    // Registered household tools, installed skills and images have their own authorities below.
    return policy.allow.filter((name:unknown):name is string => typeof name === "string" &&
      /^[a-z][a-z0-9_]*$/.test(name) && !name.startsWith("household_") &&
      !skillReadTools.includes(name) && name !== "image_generate" &&
      !(Array.isArray(policy.deny) && policy.deny.includes(name)));
  }
  configureNativePolicyReader(reader:()=>unknown){this.nativePolicyReader=reader;}
  async importAppDeliveryArtifact(to:unknown,accountId:unknown,id:string,bytes:Buffer,filename:string,mimeType:string){
    const conversation=this.appDeliveryConversation(to,accountId),profileId=String(accountId);
    return this.artifacts.put({ownerProfileId:profileId,conversationId:conversation.id,taskId:id,audience:conversation.audience},
      {profileId,canReadHousehold:true},{bytes,filename,mimeType,kind:"output",idempotencyKey:id+":"+fingerprint({filename,mimeType})});
  }
  deliverAppNotice(params:Record<string,unknown>){return this.adapter.deliverAppNotice(params);}
  appDeliveryConversation(to:unknown,accountId:unknown){
    if(typeof to!=="string"||typeof accountId!=="string")throw new DomainError("app_delivery_route_invalid",{httpStatus:403});
    const conversation=this.database.getConversation(to),profile=this.database.getProfile(accountId),grant=this.config.profiles[accountId];
    if(!conversation||!profile||profile.role==="child"||!profile.capabilities.includes("chat")||!grant?.enabled||
      ["paused","offline"].includes(profile.status)||(isFamilyChat(conversation)?!canSpeak(profile,{...conversation,deletedAt:null}):conversation.agentId!==profile.agentId)||
      (conversation.audience==="private"?conversation.ownerProfileId!==profile.id:!grant.scopes.includes("household")||!grant.sharedDomains.includes("schedule")))throw new DomainError("app_delivery_route_not_authorized",{httpStatus:403});
    if(!conversation.deletedAt)return conversation;
    const fallback=planeRecord(conversation.audience==="private"?"private":"tasks",profile);
    const stored=this.database.getConversation(fallback.id);
    return stored ?? fallback;
  }
  async prepareAppDeliveryConversation(to:unknown,accountId:unknown){
    const conversation=this.appDeliveryConversation(to,accountId);
    if(conversation.id!==to)await new HouseholdPlanes(this.database,chat=>this.adapter.ensureConversation(chat)).ensureStored(conversation);
    return conversation;
  }
  recordAppNotification(id:string,conversationId:string,messageId:string,text:string){return new AppNotifications(this.database).record(id,conversationId,messageId,text);}
  findAppNotification(id:string,to:unknown,accountId:unknown){
    const conversation=this.appDeliveryConversation(to,accountId);new AppNotifications(this.database);
    return this.database.domainConnection().prepare("SELECT * FROM app_notifications WHERE delivery_id=? AND conversation_id IN (?,?)").get(id,String(to),conversation.id);
  }
  configureScheduledDeliveryPolicyReader(reader:()=>Promise<DomainConfiguration>){this.scheduledDeliveryPolicyReader=reader;}
  /** Initial preparation only. Native accepted/frozen queue batches retain their prior authorization. */
  async guardScheduledDelivery(event:Json,context:Json){
    const cancel=()=>({cancel:true,cancelReason:"household_notice_not_authorized"});
    const identity=scheduleDeliveryIdentity(context.sessionKey??event.sessionKey);if(!identity)return cancel();
    const current=()=>{if(this.closed)throw new DomainError("domain_runtime_stopping");(context as any).hookInvocation?.assertActive();};
    try{
      current();
      const result=object(await this.adapter.requestDomainCapability("cron.list",{agentId:identity.agentId,sessionKey:identity.sessionKey,sessionAgentId:identity.agentId,includeDisabled:true,limit:2,offset:0,includeDeliveryPreviews:false},current));
      const jobs=(Array.isArray(result.jobs)?result.jobs:[]).map(object).filter(job=>job.sessionKey===identity.sessionKey);
      if(jobs.length!==1)return cancel();
      const policy=this.scheduledDeliveryPolicyReader?await this.scheduledDeliveryPolicyReader():this.config;current();
      const native=object(this.nativePolicyReader?.());
      if(!this.nativePolicyReader||object(native.session).scope==="global"||context.channelId==="discord"&&!discordRouteOpen(native))return cancel();
      const allowed=this.admission.authorizeScheduledNotice(jobs[0],event,context,{schedulingEnabled:policy.execution.schedulingEnabled,scheduledToolNames:scheduledCapabilities,profileGrants:policy.profiles,notificationTargets:policy.execution.notificationTargets,queuedNoticePolicy:policy.execution.queuedNoticePolicy},policy.execution.nativeEntries);
      current();return allowed?undefined:cancel();
    }catch{return cancel();}
  }

  nativeApprovalRequest(binding:any,event:Json,context:Json){return this.nativeApprovals.request(binding,event,context);}
  async nativeApprovalResolved(_binding:any,event:Json,context:BoundNativeToolContext,decision:string){
    const binding=await this.getTaskContext({...context,runId:context.runId??String(event.runId??"")});
    if(binding.conversationOnly)throw new DomainError("native_approval_route_not_authorized");
    return this.nativeApprovals.resolved(binding,event,context,decision);
  }
  configureNativeTransport(spawn:(context:AnalysisFlowContext,request:NativeAnalysisRequest)=>Promise<any>){this.nativeSpawn=spawn;}
  runAdmission(context:BoundNativeToolContext){
    if(!context.agentId||!context.sessionKey)throw new DomainError("trusted_native_context_required");
    const conversation=this.authorization.root(context);if(!conversation)throw new DomainError("native_conversation_not_authorized");
    const key=context.sessionKey.replace(`agent:${context.agentId}:hardy-home:`,"hardy-home:"),grant=this.admission.authority.get(key);
    const active=this.database.submissions.listForConversation(conversation.id).filter(s=>["dispatching","running"].includes(s.receipt.status)&&!s.recoveryRequired);
    const source=grant?this.database.submissions.get(grant.sourceId):active.length===1?active[0]:null;
    if(!source)throw new DomainError("admitted_household_request_required");
    const current=()=>{
      if(this.closed)throw new DomainError("domain_runtime_stopping");
      const profile=this.database.getProfile(source.receipt.profileId),latest=this.database.submissions.get(source.receipt.submissionId),device=source.originDeviceId?this.database.getDevice(source.originDeviceId):null;
      if(!profile?.capabilities.includes("chat")||!latest||!["running","dispatching"].includes(latest.receipt.status)||latest.recoveryRequired||
        (source.originDeviceId?(!device||device.status!=="active"||device.deviceKind!=="personal"||device.profileId!==profile.id):(!source.taskContext||!this.admission.externalCurrent(source.taskContext,profile.id))))throw new DomainError("domain_authority_revoked");
    };current();return {assertCurrent:current};
  }
  isManagedAgent(agentId:unknown){return this.admission.isManagedAgent(agentId);}
  admitNativeTurn(_event:Json,context:Json,observation:NativeObservation){
    const current=()=>{if(this.closed)throw new DomainError("domain_runtime_stopping");(context as any).hookInvocation?.assertActive();(context as any).toolAuthority?.assertActive();};
    current();return this.admission.admit({...observation,assertCurrent:current});
  }
  async observeNativeDiagnostic(observation:any,_context:Json){
    if(!observation||typeof observation.sessionKey!=="string"||typeof observation.agentId!=="string")return;
    const key=normalizedSessionKey(observation.agentId,observation.sessionKey),grant=this.admission.authority.get(key);
    const source=grant&&this.database.submissions.get(grant.sourceId);
    const sameSession=grant&&(grant.sessionId===observation.sessionId||grant.parentSessionKey&&grant.sessionId===null||observation.kind==="after_compaction"&&observation.previousSessionId===grant.sessionId);
    if(!grant||!source||!sameSession||grant.agentId!==observation.agentId||grant.runId!==observation.runId||!this.config.profiles[source.receipt.profileId]?.enabled)return;
    const expected=fingerprint(grant),current=()=>{
      if(this.closed||fingerprint(this.admission.authority.get(key))!==expected)throw new DomainError("diagnostic_native_observation_stale");
      const latest=this.database.submissions.get(grant.sourceId),profile=this.database.getProfile(source.receipt.profileId);
      if(!latest||!["running","dispatching"].includes(latest.receipt.status)||latest.recoveryRequired||!profile?.capabilities.includes("chat")||["paused","offline"].includes(profile.status))throw new DomainError("diagnostic_native_observation_stale");
      const device=latest.originDeviceId&&this.database.getDevice(latest.originDeviceId);
      if(latest.originDeviceId?(!device||device.status!=="active"):(!latest.taskContext||!this.admission.externalCurrent(latest.taskContext,profile.id)))throw new DomainError("diagnostic_native_observation_stale");
      if(this.database.getSubmissionDomainBinding(grant.sourceId)?.controlWatermark!==this.database.getGoalControlIssuedAt(source.receipt.conversationId))throw new DomainError("diagnostic_native_observation_stale");
    };
    current();return captureNativeDiagnosticEvent({artifacts:this.artifacts,scope:{ownerProfileId:source.receipt.profileId,conversationId:source.receipt.conversationId},sourceId:grant.sourceId,observation,assertCurrent:current});
  }
  observeNativeInbound(event:Json,context:Json){return this.admission.inbound(event,context);}
  registerNativeChild(event:Json,context:Json){return this.admission.child(event,context);}
  bootstrapAccess(event:Json){const ctx=object(event.context);return this.admission.bootstrap(String(ctx.agentId??""),String(ctx.sessionKey??event.sessionKey??""));}
  private assertScheduledTool(scope:AuthorizedScope,name:string){
    if(scope.packet?.origin?.kind!=="scheduled")return;
    const allowed=(tool:string)=>this.admission.scheduledToolCurrent(scope.packet!,scope.principal.profileId,tool);
    // A retained declaration can still name the same OpenClaw dispatcher by its original name.
    if(!allowed(name)&&!(name==="dispatch_action"&&allowed("tool_call")))
      throw new DomainError("scheduled_tool_not_authorized",{httpStatus:403});
  }
  private assertSystemStatusCurrent(scope:AuthorizedScope){scope.principal.assertCurrent();assertSystemStatusAuthority({profile:this.database.getProfile(scope.principal.profileId),audience:scope.principal.audience,grant:this.config.profiles[scope.principal.profileId]});}
  private catalogForScope(scope:AuthorizedScope){return domainCatalog.filter(tool=>(tool.name!==sharedChatSearchTool.name||scope.principal.audience==="household")&&(tool.name!=="household_bank"||scope.principal.requesterStores||
      scope.mode==="normal"&&scope.principal.audience==="private"&&scope.conversation.ownerProfileId===scope.principal.profileId&&
      this.database.getProfile(scope.principal.profileId)?.role==="admin"&&this.database.getProfile(scope.principal.profileId)?.capabilities.includes("manageAccess"))&&(tool.name!=="diagnostics.system_status"||systemStatusAuthorized({profile:this.database.getProfile(scope.principal.profileId),audience:scope.principal.audience,grant:this.config.profiles[scope.principal.profileId]}))&&(scope.packet?.origin?.kind!=="scheduled"||scope.packet.scheduledTools?.includes(tool.nativeName))&&(tool.domain==="effects"||scope.grant.domains.includes(tool.domain)||tool.name==="household_bank"&&scope.principal.requesterStores)&&
    (scope.principal.audience!=="household"||tool.domain==="effects"||scope.grant.sharedDomains.includes(tool.domain)||tool.name==="household_bank"&&scope.principal.requesterStores));}
  private async loadTaskCatalog(task:TaskFlowContext){
    const scope=this.taskScopes.get(task);if(!scope)throw new DomainError("task_authority_invalid");scope.principal.assertCurrent();
    const application=this.tasks.catalog().filter(tool=>tool.domain!=="task"&&tool.name!=="analysis.publish_output"&&
      (scope.packet?.origin?.kind!=="scheduled"||scope.packet.scheduledTools?.includes(tool.nativeName))&&
      (scope.grant.domains.includes(tool.domain)&&(scope.principal.audience!=="household"||scope.grant.sharedDomains.includes(tool.domain))||
        tool.name==="analysis.publish_report"&&scope.mode==="diagnostic"&&this.database.getProfile(scope.principal.profileId)?.capabilities.includes("viewDiagnostics")));
    const tools=[...this.catalogForScope(scope),...application];
    const domains=[...new Set(tools.map(tool=>tool.domain))].map(id=>({id,description:id+" household capability",tools:tools.filter(tool=>tool.domain===id).map(tool=>tool.nativeName)}));
    const result=familyWorkshop(scope) ? domains.map(domain=>({...domain,instructions:""})) : await this.contextLoader.load(domains);
    scope.principal.assertCurrent();return result;
  }
  private contractIdentity(binding:any):ExecutionGrant {
    const scope=this.taskScopes.get(binding.task);if(!scope)throw new DomainError("task_authority_invalid");scope.principal.assertCurrent();
    const execution=binding.execution,key=normalizedSessionKey(execution.agentId,execution.sessionKey),grant=this.admission.authority.get(key);
    const firstChild=grant?.parentSessionKey&&grant.sessionId===null&&typeof execution.sessionId==="string"&&execution.sessionId.length>0;
    if(!grant||grant.rootSessionKey!==scope.conversation.sessionKey||grant.agentId!==execution.agentId||grant.sessionId!==execution.sessionId&&!firstChild||
      grant.runId!==execution.runId||grant.goalId!==binding.task.native.goalId||grant.mode!==binding.task.mode)
      throw new DomainError("loaded_contract_required",{httpStatus:403});
    scope.principal.assertCurrent();return grant;
  }
  private async recordLoadedContracts(binding:any,contracts:readonly LoadedTaskContract[]){
    const identity=this.contractIdentity(binding),catalog=await this.loadTaskCatalog(binding.task);
    for(const contract of contracts){
      const domain=catalog.find(value=>value.id===contract.domainId);
      if(!domain||taskContractDigest(domain.instructions)!==contract.contractDigest)throw new DomainError("loaded_contract_required",{httpStatus:403});
      this.admission.authority.contracts.record(identity,contract,binding.task.assertCurrent);
    }
    binding.task.assertCurrent();
  }
  private async assertBusinessReady(binding:any,tool:CatalogTool){
    if(tool.domain==="task"||tool.domain==="effects"||tool.name==="analysis.publish_output")return;
    // Execution identity and current scope authorize the call. Guide text and
    // optional coordination metadata cannot grant or veto that authority.
    this.contractIdentity(binding);
    binding.task.assertCurrent();
  }

  private async userInput(scope:AuthorizedScope){
    const projected=await this.admission.source(scope.principal.sourcePromptId,scope.sourceHash);
    return projected?Promise.resolve(projected):this.authorization.userInput(scope,conversation=>this.adapter.listMessages(conversation));
  }
  async modelPersona(context:NativeToolContext) {
    const {agentId,sessionKey,sessionId,runId}=context;
    if (!agentId || !sessionKey || !sessionId || !runId || !this.config.execution.workshop) return;
    const key=normalizedSessionKey(agentId,sessionKey);
    const chat=this.database.findConversationBySessionKey(key);
    if (!chat || agentId !== chat.agentId || chat.sessionKey !== key) return;
    const bound = this.admission.authority.get(key);
    if (!isFamilyChat(chat) && (!bound || !this.database.submissions.get(bound.sourceId)?.originDeviceId)) return;
    const verify=()=>{
      const grant=this.admission.authority.get(key);
      if (!grant || grant.agentId!==agentId || grant.rootSessionKey!==key || grant.sessionId!==sessionId || grant.runId!==runId)
        throw new DomainError("native_run_authority_changed");
      const source=this.database.submissions.get(grant.sourceId);
      const actor=source && this.database.getProfile(source.receipt.profileId);
      const device=source?.originDeviceId && this.database.getDevice(source.originDeviceId);
      const current=this.database.getConversation(chat.id);
      if (!source || !actor || !current || !canSpeak(actor,current) || ["offline","paused"].includes(actor.status) ||
          !["dispatching","running"].includes(source.receipt.status) || source.recoveryRequired ||
          source.receipt.conversationId!==chat.id || !device || device.status!=="active" || device.deviceKind!=="personal" || device.profileId!==actor.id)
        throw new DomainError("domain_authority_revoked");
      return {actor,audience:current.audience,source:grant.sourceId};
    };
    const first=verify();
    const sharedVault=this.config.memory.wikiVaults[this.config.memory.sharedAgentId];
    const persona=await familyInstructions(this.config.execution.workshop?.dataRoot,first.actor,sharedVault);
    const retained=this.database.retainedHistory(chat);
    const history=retained ? (await this.adapter.listMessages(retained,{recentOnly:true})).filter(message=>message.role==="user" || message.role==="assistant").slice(-16).map(message=>({role:message.role,content:message.text.slice(-1800)})) : [];
    // The signed packet already holds the IDs. Provide current file metadata to
    // this turn only, as user data. Keep the signed message and originals intact.
    const files=[];
    for(const id of this.database.submissions.get(first.source)?.taskContext?.artifactIds??[]) {
      const item=await this.artifacts.get(id,{profileId:first.actor.id,canReadHousehold:false}).catch(()=>null);
      if(!item || item.ownerProfileId!==first.actor.id || item.conversationId!==chat.id || item.audience!==first.audience)continue;
      if(["image/png","image/jpeg","image/webp"].includes(item.mimeType))continue;
      files.push({artifactId:id,filename:item.filename,mimeType:item.mimeType,bytes:item.byteLength,sha256:item.sha256});
    }
    if(files.length)history.push({role:"user",content:"Current message file attachments (metadata only). "
      +"documents.files_read accepts artifactId and workspacePath for an editable copy of the exact bytes.\n"
      +JSON.stringify(files).replaceAll("<","\\u003c").replaceAll(">","\\u003e")});
    const last=verify();
    if (first.source!==last.source || first.actor.id!==last.actor.id || first.audience!==last.audience) throw new DomainError("domain_authority_revoked");
    const record = (model: string, system: string, messages?:any[]) => {
      const current = verify();
      if (current.source !== first.source || current.actor.id !== first.actor.id || current.audience !== first.audience)
        throw new DomainError("domain_authority_revoked");
      const db = this.database.domainConnection();
      db.exec("SAVEPOINT family_prompt_record");
      try {
        const insert = db.prepare("INSERT OR IGNORE INTO family_prompt_markdown(sha256,body) VALUES(?,?)");
        const files = persona.files.map(({path,body}) => {
          const sha256 = fingerprintText(body);
          insert.run(sha256,body);
          return {path,sha256,bytes:Buffer.byteLength(body)};
        });
        db.prepare("INSERT INTO family_prompt_requests(prepared_at,conversation_id,submission_id,run_id,speaker_id,model,files_json,hardy_sha256,system_sha256) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(new Date().toISOString(),chat.id,current.source,runId,current.actor.id,model,JSON.stringify(files),fingerprintText(persona.instructions),fingerprintText(system));
        if(messages)applySteering(db,chat.id,current.source,runId,messages);
        db.exec("RELEASE family_prompt_record");
      } catch (error) {
        db.exec("ROLLBACK TO family_prompt_record; RELEASE family_prompt_record");
        throw error;
      }
    };
    return {instructions:persona.instructions,history,record};
  }

  pendingSteering(context:NativeToolContext) {
    if(!context.sessionKey || !context.agentId || !context.runId || !context.sessionId)return;
    const key=normalizedSessionKey(context.agentId,context.sessionKey);
    const grant=this.admission.authority.get(key);
    if(!grant || grant.rootSessionKey!==key || grant.sessionId!==context.sessionId || grant.runId!==context.runId)return;
    return pendingSteer(this.database.domainConnection(),grant.sourceId,context.runId);
  }
  async localImageOwner(context:BoundNativeToolContext, requested?:string) {
    const binding=await this.getTaskContext(context);
    const scope=this.taskScopes.get(binding.task);
    if (!scope || !scope.principal.originDeviceId) throw new DomainError("admitted_household_request_required");
    scope.principal.assertCurrent();
    let reference:Buffer|undefined;
    if(requested){
      const attached=scope.packet?.artifactIds??[];
      const principal={profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold};
      const choices=[];
      for(const id of attached){
        if(requested!=="current-upload"&&requested!==id)continue;
        const file=await this.artifacts.get(id,principal);
        if(file.conversationId===scope.conversation.id&&file.ownerProfileId===principal.profileId&&file.audience===scope.principal.audience&&
           ["image/png","image/jpeg","image/webp"].includes(file.mimeType))choices.push(id);
      }
      if(choices.length!==1)throw new Error("Specify one of the drawings attached to this turn.");
      reference=(await this.artifacts.read(choices[0],principal)).bytes;
      scope.principal.assertCurrent();
    }
    return {chat:scope.conversation.id,speaker:scope.principal.profileId,source:scope.principal.sourcePromptId,reference};
  }
  async getTaskContext(context:BoundNativeToolContext):Promise<any>{
    const invocation=context.assertInvocationCurrent??(()=>{const value=context as any;value.hookInvocation?.assertActive();value.toolAuthority?.assertActive();if(this.closed)throw new DomainError("domain_runtime_stopping");});
    const bound={...context,assertInvocationCurrent:invocation};
    const candidate=this.authorization.root(bound),projection=context.agentId&&context.sessionKey?this.admission.authority.get(context.sessionKey.replace(`agent:${context.agentId}:hardy-home:`,"hardy-home:")):null;
    const activeSources = candidate ? this.database.submissions.listForConversation(candidate.id).filter(item => ["running","dispatching"].includes(item.receipt.status) && !item.recoveryRequired) : [];
    const actorSource = projection ? this.database.submissions.get(projection.sourceId) : activeSources.length === 1 ? activeSources[0] : undefined;
    const candidateProfile=candidate&&this.database.getProfile(actorSource?.receipt.profileId??candidate.ownerProfileId);
    const requesterTurn=this.config.requesterStorePolicy && !projection?.parentSessionKey && context.agentId===candidate?.agentId &&
      !actorSource?.taskContext?.origin && !["diagnostic","brain_dump"].includes(projection?.mode??"") && !["diagnostic","brain_dump"].includes(actorSource?.taskContext?.mode??"");
    const familySource = candidate && actorSource?.originDeviceId && candidateProfile && (this.config.execution.workshop || requesterTurn) && isFamilyChat(candidate) && canSpeak(candidateProfile,candidate);
    if(candidate&&candidateProfile&&!familySource&&(candidateProfile.role==="child"&&!isFamilyChat(candidate)||!domainGrantAllowsAudience(this.config.profiles[candidateProfile.id],candidate.audience))){
      const pending=this.database.submissions.listForConversation(candidate.id).filter(s=>["running","dispatching"].includes(s.receipt.status)&&s.receipt.profileId===candidateProfile.id);
      const source=pending.length===1?pending[0]:null,device=source?.originDeviceId?this.database.getDevice(source.originDeviceId):null;
      if(!source||(source.originDeviceId?(!device||device.status!=="active"||device.deviceKind!=="personal"||device.profileId!==candidateProfile.id):(!source.taskContext||!this.admission.externalCurrent(source.taskContext,candidateProfile.id)))||!context.runId||!context.sessionId||!context.sessionKey||!context.agentId)throw new DomainError("admitted_household_request_required");
      const current=()=>{invocation();const latest=device?this.database.getDevice(device.id):null,profile=this.database.getProfile(candidateProfile.id);if((device&&(!latest||latest.status!=="active"))||profile?.agentId!==candidateProfile.agentId||!profile.capabilities.includes("chat"))throw new DomainError("domain_authority_revoked");};
      current();
      const family = Boolean(device && candidate.agentId === context.agentId && isFamilyChat(candidate) && canSpeak(candidateProfile,candidate));
      const signedOwnChat = Boolean(device && candidate.ownerProfileId === candidateProfile.id &&
        candidate.agentId === candidateProfile.agentId && context.agentId === candidateProfile.agentId);
      const offerIntroduction = signedOwnChat && candidateProfile.role === "adult" && candidate.audience === "private";
      const personaWorkspace = offerIntroduction && candidateProfile.id === "natasha" && candidateProfile.agentId === "natasha"
        ? this.config.memory.workspaces.natasha : undefined;
      return {conversationOnly:true,offerIntroduction:!family&&offerIntroduction,personaWorkspace:family?undefined:personaWorkspace,signedOwnChat:signedOwnChat||family,
        familyActor:family?candidateProfile:undefined,audience:candidate.audience,
        householdCalendarAvailable:signedOwnChat&&this.hasHouseholdCalendarGrant(candidateProfile.id),assertCurrent:current,task:{assertCurrent:current},execution:{agentId:context.agentId,sessionId:context.sessionId,sessionKey:context.sessionKey,runId:context.runId}};
    }
    const scope=await this.scope(bound);
    const native=await this.adapter.getContext(scope.conversation),source=await this.userInput(scope);
    if(scope.principal.originDeviceId&&!scope.packet?.sourceArtifactId){scope.principal.assertCurrent();await this.admission.captureAppSource(scope.principal.sourcePromptId,source.text);scope.principal.assertCurrent();}
    if(!native.sessionId||!context.runId||!context.sessionKey||!context.agentId||!context.sessionId)throw new DomainError("trusted_native_context_required");
    const grant=this.admission.authority.get(context.sessionKey)??this.admission.authority.get(context.sessionKey.replace(`agent:${context.agentId}:`,""));
    const activeGoal=scope.rootGoalId&&(scope.principal.taskId===scope.rootGoalId||(scope.packet as any)?.independentTopicOf&&native.goal?.status==="active")&&native.goal?.id===scope.rootGoalId?native.goal:null;
    const previousOutcomes=await priorOutcomeContext(this.database,this.artifacts,scope,native.sessionId,source.id);
    const independentTopic=Boolean(scope.packet?.independentTopicOf),originalInputs:string[]=[];
    if(activeGoal&&!independentTopic){
      const rows=this.database.domainConnection().prepare("SELECT task_context_json FROM submissions WHERE conversation_id=? AND goal_id=? AND task_context_json IS NOT NULL AND json_extract(task_context_json,'$.independentTopicOf') IS NULL ORDER BY created_at LIMIT 100").all(scope.conversation.id,activeGoal.id) as Json[];
      for(const row of rows){const packet=object(JSON.parse(String(row.task_context_json)));
        for(const id of Array.isArray(packet.artifactIds)?packet.artifactIds:[]){
          if(typeof id!=="string"||originalInputs.includes(id)||originalInputs.length>=24)continue;
          try{const meta=await this.artifacts.get(id,{profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold});
            if(meta.conversationId===scope.conversation.id&&meta.audience===scope.principal.audience&&["input","output"].includes(meta.kind))originalInputs.push(id);
          }catch{/* Removed or currently inaccessible inputs grant nothing. */}
        }
      }
    }
    let independentSource:TaskFlowContext["independentSource"];
    const independentId=(scope.packet as any)?.independentSourcePromptId;
    if((scope.packet as any)?.independentTopicOf&&typeof independentId==="string"){
      const id=independentId.replace(/^user:/,""),original=this.database.submissions.get(id);
      if(!original||original.receipt.conversationId!==scope.conversation.id||original.receipt.profileId!==scope.principal.profileId&&scope.principal.audience!=="household")throw new DomainError("independent_source_not_authorized");
      const projected=await this.admission.source(id,original.textHash);
      const text=projected?.text??(original.payload?.kind==="message"?original.payload.text:null);
      if(typeof text!=="string"||fingerprintText(text)!==original.textHash)throw new DomainError("independent_source_unavailable");
      const ids:string[]=[];
      for(const artifactId of original.taskContext?.artifactIds??[]){
        const metadata=await this.artifacts.get(artifactId,{profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold});
        if(metadata.conversationId!==scope.conversation.id||metadata.audience!==scope.principal.audience)throw new DomainError("independent_source_not_authorized");
        ids.push(artifactId);
      }
      scope.principal.assertCurrent();independentSource={id:"user:"+id,text,sha256:original.textHash,artifactIds:ids};
    }
    const task:TaskFlowContext={timeZone:this.config.google.timezone,focus:scope.packet?.focus,...(independentSource?{independentSource}:{}),principal:{profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold},
      scope:{ownerProfileId:scope.conversation.ownerProfileId,conversationId:scope.conversation.id,taskId:activeGoal?.id??((scope.packet as any)?.independentTopicOf?String((scope.packet as any).independentTopicOf):scope.principal.taskId),audience:scope.principal.audience},
      native:{sessionId:native.sessionId,sessionKey:scope.conversation.sessionKey,goalId:activeGoal?.id??null,goalStatus:activeGoal?.status??null,objective:activeGoal?.objective??null,runId:context.runId},
      source:{...source,human:!scope.packet?.sourceReferenceId&&scope.packet?.origin?.kind!=="scheduled"&&(scope.packet?.origin?.kind!=="discord"||scope.packet.origin.confirmedHuman===true)},mode:scope.mode,previousOutcomes,artifactIds:[...new Set([...(scope.packet?.artifactIds??[]),...(independentSource?.artifactIds??[]),...originalInputs,...(!independentTopic&&!scope.packet?.sourceReferenceId&&scope.packet?.origin?.kind!=="scheduled"?previousOutcomes.artifactIds:[])])],assertCurrent:scope.principal.assertCurrent,
      ...(scope.conversation.ownerProfileId!==scope.principal.profileId?{contribution:{actorProfileId:scope.principal.profileId,canWrite:true as const}}:{})};
    if(grant?.parentSessionKey&&grant.mode==="diagnostic"&&task.mode!=="diagnostic")throw new DomainError("diagnostic_lineage_mismatch");
    if(grant?.parentSessionKey&&context.agentId==="main"&&(familyWorkSession(scope)||workshopAuthorized(this.config.execution.workshop?.ownerProfileId,this.database.getProfile(scope.principal.profileId),scope)))
      this.admission.authority.bindChildSessionId(normalizedSessionKey(context.agentId,context.sessionKey),context.agentId,context.sessionId,context.runId,scope.principal.assertCurrent);
    this.taskScopes.set(task,scope);
    return {task,execution:{agentId:context.agentId,sessionKey:context.sessionKey,sessionId:context.sessionId,runId:context.runId,
      workspaceDir:context.workspaceDir,sandboxed:context.sandboxed===true,toolCallId:(context as any).toolCallId}};
  }
  private hasHouseholdCalendarGrant(profileId: string): boolean {
    const owner = this.config.google.householdCalendarOwnerProfileId;
    const grant = this.config.profiles[profileId];
    return !!owner && !!grant?.enabled && grant.scopes.includes("household") &&
      grant.domains.includes("calendar") && grant.sharedDomains.includes("calendar");
  }
  private canReadInstalledSkills(binding: any): boolean {
    const scope = this.taskScopes.get(binding.task);
    const signedOwnChat = binding.conversationOnly ? binding.signedOwnChat === true :
      !!scope?.principal.originDeviceId && binding.task.mode === "normal" &&
      (isFamilyChat(scope.conversation) || scope.conversation.ownerProfileId === scope.principal.profileId) &&
      binding.execution.agentId === scope.conversation.agentId &&
      binding.execution.sessionId === binding.task.native.sessionId;
    if (!signedOwnChat) return false;
    const skills = object(object(this.nativePolicyReader?.()).skills);
    const extraDirs = object(skills.load).extraDirs;
    const familyLibrary = (binding.familyActor || scope && isFamilyChat(scope.conversation)) && this.config.execution.workshop?.skillsRoot;
    return Array.isArray(extraDirs) && extraDirs.includes(familyLibrary || this.config.execution.skillsRoot);
  }
  async taskPrompt(binding:any){
    if(binding.conversationOnly){
      const skillsAvailable = this.canReadInstalledSkills(binding);
      if (binding.familyActor || binding.signedOwnChat && this.config.execution.workshop) {
        binding.assertCurrent();
        return {toolsAllow:skillsAvailable ? [...skillReadTools] : []};
      }
      const context = "You are the family conversation assistant for this authenticated person. This profile is conversation-only. Answer directly and ask follow-up questions naturally. Private stores, files and business actions are outside this profile's conversation permissions.";
      const sections = [context];
      binding.assertCurrent();
      if (skillsAvailable) sections.push("Installed skill guides are available as read-only guidance when relevant. A guide does not grant access to data or actions.");
      if (binding.householdCalendarAvailable) sections.push(householdConnectionsContext + " Select the family calendar when the speaker asks for it.");
      if(binding.offerIntroduction)sections.push(adultIntroduction);
      if(binding.personaWorkspace){
        binding.assertCurrent();
        const agents=object(object(this.nativePolicyReader?.()).agents);
        const nativeWorkspace=object(object(agents.entries).natasha).workspace;
        if(binding.personaWorkspace===nativeWorkspace){
          const soul=await readPrivateSoul(binding.personaWorkspace);
          binding.assertCurrent();
          if(soul)sections.push(
            "Private personality guidance from SOUL.md. Use this for voice and interaction style within the chat permissions above. Apply preferences Natasha states in this conversation first.",
            soul
          );
        }
      }
      return {toolsAllow:skillsAvailable ? [...skillReadTools] : [],prependSystemContext:sections.join("\n\n")};
    }
    const scope=this.taskScopes.get(binding.task);
    if (scope?.principal.originDeviceId && this.config.execution.workshop &&
        binding.execution.agentId === scope.conversation.agentId && normalizedSessionKey(binding.execution.agentId,binding.execution.sessionKey) === scope.conversation.sessionKey) {
      const actor = this.database.getProfile(scope.principal.profileId);
      if (!actor || !canSpeak(actor,scope.conversation)) throw new DomainError("family_member_unavailable");
      const toolsAllow = await this.tasks.promptTools(binding);
      if (process.env.HARDY_IMAGE_SHIFT_STATE && scope.mode === "normal") toolsAllow.push("image_generate","household_image_controls");
      if (this.canReadInstalledSkills(binding)) toolsAllow.push(...skillReadTools);
      scope.principal.assertCurrent();
      return {toolsAllow};
    }
    if (scope?.packet?.origin?.kind === "scheduled" && scope.mode === "normal") {
      const visible = await this.tasks.promptTools(binding);
      const allowed = visible.filter(name=>this.admission.scheduledToolCurrent(scope.packet!,scope.principal.profileId,name) ||
        name==="dispatch_action" && this.admission.scheduledToolCurrent(scope.packet!,scope.principal.profileId,"tool_call"));
      scope.principal.assertCurrent();
      return {toolsAllow:allowed};
    }
    const projection=await this.tasks.prompt(binding);
    if (projection.toolsAllow && this.canReadInstalledSkills(binding)) projection.toolsAllow.push(...skillReadTools);
    if (scope?.principal.originDeviceId && scope.mode === "normal" && scope.principal.audience === "household" &&
        scope.conversation.ownerProfileId === scope.principal.profileId && this.hasHouseholdCalendarGrant(scope.principal.profileId)) {
      projection.prependSystemContext += "\n\n" + householdConnectionsContext + " List Calendar connections to select the requested personal or family calendar.";
    }
    if(binding.execution.agentId==='main'&&workshopAuthorized(this.config.execution.workshop?.ownerProfileId,scope&&this.database.getProfile(scope.principal.profileId),scope))
      return {
        ...projection,
        systemPrompt: ownerSystemPrompt + "\nHousehold time zone: " + this.config.google.timezone +
          "\nUse the verified server clock appended after the request as the current UTC time."+
          "\nKeep private information in this conversation or personal memory. In a normal private chat, use household memory only when the owner explicitly asks you to share the specific information. Keep Brain Dump memory personal.",
        appendContext: "Verified server clock for this turn:\nCurrent UTC time: " + new Date().toISOString() +
          "\n\n" + projection.appendContext,
      };
    return projection;}
  async taskFinalize(binding:any,event?:Json){
    if(binding.conversationOnly)return undefined;
    const scope=this.taskScopes.get(binding.task),configuration=sessionWorkshop(this.config.execution.workshop,binding.execution.workspaceDir);
    if(configuration&&binding.execution.agentId==="main"&&(familyWorkSession(scope)||workshopAuthorized(configuration.ownerProfileId,scope&&this.database.getProfile(scope.principal.profileId),scope))){
      await captureWorkshopDeliverables({configuration,artifacts:this.artifacts,scope:binding.task.scope,principal:binding.task.principal,
        sourceId:binding.task.source.id,message:event?.lastAssistantMessage,assertCurrent:binding.task.assertCurrent});
    }
    return this.tasks.finalize(binding);
  }
  private async verifyWorkshopToolPolicy(binding:TaskApplicationBinding,policies:NativeExecutionPolicies,
    checkSandbox:(sessionKey:string,agentId:string)=>Promise<void>):Promise<boolean>{
    const scope=this.taskScopes.get(binding.task),{agentId,sessionKey,sessionId,runId}=binding.execution;
    const profile=scope&&this.database.getProfile(scope.principal.profileId);
    if(agentId!=="main"||!this.config.execution.workshop?.dataRoot||!(familyWorkSession(scope)||workshopAuthorized(this.config.execution.workshop.ownerProfileId,profile,scope)))return false;
    const authority=this.admission.authority,key=normalizedSessionKey(agentId,sessionKey),grant=authority.get(key);
    if(!grant||grant.rootSessionKey!==scope!.conversation.sessionKey||grant.sourceId!==scope!.principal.sourcePromptId||grant.agentId!==agentId||
      grant.runId!==runId||grant.sessionId!==null&&grant.sessionId!==sessionId)return false;
    const before=fingerprint(grant);
    try{await policies.assertReady(agentId);policies.assertProfile(agentId,this.nativePolicyReader?.());await checkSandbox(sessionKey,agentId);}catch{return false;}
    scope!.principal.assertCurrent();
    return before===fingerprint(authority.get(key));
  }
  private async verifyAnalysisToolPolicy(binding:TaskApplicationBinding,policies:NativeExecutionPolicies,
    checkSandbox:(sessionKey:string,agentId:string)=>Promise<void>):Promise<boolean>{
    const scope=this.taskScopes.get(binding.task),{agentId,sessionKey,sessionId,runId}=binding.execution;
    if(!scope||!isAnalysisAgent(agentId)||scope.mode==="diagnostic"||!scope.grant.domains.includes("analysis")||
      scope.principal.audience==="household"&&!scope.grant.sharedDomains.includes("analysis"))return false;
    const authority=this.admission.authority,key=normalizedSessionKey(agentId,sessionKey),grant=authority.get(key);
    const parent=grant?.parentSessionKey?authority.get(grant.parentSessionKey):null;
    if(!grant||!parent||grant.rootSessionKey!==scope.conversation.sessionKey||grant.agentId!==agentId||grant.runId!==runId||
      grant.sessionId!==null&&grant.sessionId!==sessionId||parent.rootSessionKey!==grant.rootSessionKey||
      parent.sourceId!==grant.sourceId||parent.goalId!==grant.goalId||parent.mode!==grant.mode)return false;
    const originalGrant=fingerprint(grant),pinnedGrant=fingerprint({...grant,sessionId}),originalParent=fingerprint(parent);
    const current=()=>{
      scope.principal.assertCurrent();
      const child=fingerprint(authority.get(key));
      return (child===originalGrant||child===pinnedGrant)&&fingerprint(authority.get(parent.sessionKey))===originalParent;
    };
    if(!current())return false;
    try{
      // OpenClaw builds these primitives from the sandbox backend for this
      // session. The hook itself carries no factory sandbox or workspace facts.
      await policies.assertReady(agentId);
      policies.assertProfile(agentId,this.nativePolicyReader?.());
      await checkSandbox(sessionKey,agentId);
    }catch{return false;}
    if(!current())return false;
    authority.bindChildSessionId(key,agentId,sessionId,runId,scope.principal.assertCurrent);
    return true;
  }
  async taskGuard(binding:any,event:Json,context:Json){
    const scope=this.taskScopes.get(binding.task);if(scope)this.assertScheduledTool(scope,String(event.toolName));
    if (["image_generate","household_image_controls"].includes(event.toolName) && process.env.HARDY_IMAGE_SHIFT_STATE &&
        binding.execution.agentId === "main" && scope?.mode === "normal" && scope.principal.originDeviceId) {
      scope.principal.assertCurrent();
      return {allow:true};
    }
    if (isSkillReadInvocation(event) && this.canReadInstalledSkills(binding)) {
      binding.task.assertCurrent();
      return { allow: true };
    }
    if(binding.conversationOnly)return {allow:false,reason:"This profile is conversation-only."};
    const decision=await this.tasks.guard(binding,event as any,context);
    if(decision.allow){
      const tool=[...domainCatalog,...this.tasks.catalog()].find(value=>value.nativeName===event.toolName);
      if(tool)try{await this.assertBusinessReady(binding,tool);}catch(error){
        if(domainErrorCode(error)==="domain_not_authorized")return {allow:false,reason:"This business capability is unavailable under the current source and audience grants."};
        throw error;
      }
    }
    if(decision.allow&&event.toolName==="create_goal")await this.retireCompletedGoal(binding);
    return decision;
  }
  private async retireCompletedGoal(binding:any){
    const scope=this.taskScopes.get(binding.task);if(!scope)throw new DomainError("task_authority_invalid");
    const native=await this.adapter.getContext(scope.conversation);scope.principal.assertCurrent();
    if(native.sessionId!==binding.task.native.sessionId)throw new DomainError("checkpoint_native_binding_changed");
    if(!native.goal)return;
    if(native.goal.status!=="complete")throw new DomainError("new_task_requires_new_conversation",{httpStatus:409});
    const operationId="completed-goal-clear:"+fingerprint([scope.principal.sourcePromptId,native.goal.id]).slice(0,64),request={kind:"completed_goal_retirement",goalId:native.goal.id,sourceId:scope.principal.sourcePromptId};
    const control=this.admission.authority.prepareControl(operationId,scope.conversation.id,request);
    await this.adapter.mutateGoal(scope.conversation,{goalId:native.goal.id,operationId,issuedAtMs:control.issuedAtMs,action:"clear"},scope.principal.assertCurrent);
    const current=await this.adapter.getContext(scope.conversation);scope.principal.assertCurrent();
    if(current.sessionId!==native.sessionId||current.goal)throw new DomainError("completed_goal_retirement_unknown",{outcome:"unknown"});
    this.admission.authority.finishControl(operationId,scope.conversation.id,request,{...control,phase:"complete",retainedCheckpointHistory:true});
  }
  async resolveSourceSettlement(input:SourceSettlementInput){
    const current=()=>{input.assertCurrent();if(this.closed)throw new DomainError("domain_runtime_stopping");};current();
    const source=this.database.submissions.get(input.sourceId),conversation=this.database.getConversation(input.conversationId);
    const profile=source&&this.database.getProfile(source.receipt.profileId);
    if(!source||!conversation||!profile?.capabilities.includes("chat")||source.receipt.conversationId!==conversation.id||
      conversation.audience==="private"&&source.receipt.profileId!==conversation.ownerProfileId)throw new DomainError("source_question_binding_invalid");
    const grant=this.config?.profiles?.[profile.id],canReadHousehold=Boolean(grant?.enabled&&grant.scopes.includes("household"));
    return readSourceQuestionSettlement({database:this.database,artifacts:this.artifacts,input:{...input,assertCurrent:current},canReadHousehold,
      childPending:async(sourceId)=>{
        const rows=this.database.domainConnection().prepare("SELECT native_session_key,agent_id,native_run_id FROM native_execution_grants WHERE root_submission_id=? AND parent_session_key IS NOT NULL").all(sourceId) as Json[];
        for(const row of rows){
          current();if(typeof row.native_run_id!=="string")return true;
          if(this.admission.authority.childReturned(conversation.id,sourceId,String(row.native_session_key),row.native_run_id))continue;
          const child={...conversation,sessionKey:String(row.native_session_key),agentId:String(row.agent_id)};
          const state=this.adapter.getExactRunState?await this.adapter.getExactRunState(child,row.native_run_id):await this.adapter.getRunState(child,row.native_run_id);
          current();if(state.runId&&state.runId!==row.native_run_id||!["complete","failed","cancelled"].includes(state.status)||state.continuationPending)return true;
        }
        return false;
      }});
  }
  async nativeEnd(event:Json,context:BoundNativeToolContext){
    if(context.sessionKey && context.agentId && context.runId && context.sessionId){
      const key=normalizedSessionKey(context.agentId,context.sessionKey),grant=this.admission.authority.get(key);
      if(grant?.rootSessionKey===key && grant.sessionId===context.sessionId && grant.runId===context.runId)
        this.database.domainConnection().prepare("UPDATE chat_steering SET state='ended' WHERE source_id=? AND run_id=? AND state='waiting'").run(grant.sourceId,context.runId);
    }
    const conversation=this.authorization.root(context);if(!conversation||!context.agentId||!context.sessionKey)return;
    const projection=this.admission.authority.get(normalizedSessionKey(context.agentId,context.sessionKey));
    const source=projection&&this.database.submissions.get(projection.sourceId);
    // agent_end also fires between model attempts. Only the scheduler finishes its occurrence.
    if(source?.taskContext?.origin?.kind==="scheduled" && !projection?.parentSessionKey)return;
    const native=await this.adapter.getContext(conversation);
    if(!projection||projection.parentSessionKey||projection.agentId!==context.agentId||projection.rootSessionKey!==conversation.sessionKey||
      projection.runId!==context.runId||projection.sessionId!==context.sessionId||!source||!["running","dispatching"].includes(source.receipt.status))return;
    const independent=Boolean(source.taskContext?.independentTopicOf);
    if(!independent&&(native.continuationPending||source.receipt.goalId))return;
    let scope:AuthorizedScope;
    try{scope=this.authorization.resolve({...context,nativeRunId:native.runId,nativeGoalId:native.goal?.id??null,nativeGoalStatus:native.goal?.status??null,nativeSessionId:native.sessionId,
      assertInvocationCurrent:()=>{if(this.closed)throw new DomainError("domain_runtime_stopping");context.assertInvocationCurrent?.();}});scope.principal.assertCurrent();}
    catch{return;} // A stale terminal callback cannot mutate another current source.
    if(!independent&&native.goal&&native.goal.status!=="complete"){
      if(native.goal.status==="active"&&native.runId===context.runId&&native.sessionId===context.sessionId&&projection.goalId===native.goal.id){
        scope.principal.assertCurrent();
        this.database.domainConnection().prepare("UPDATE submissions SET goal_id=?,domain_goal_bound=1 WHERE id=? AND goal_id IS NULL AND status IN('running','dispatching')")
          .run(native.goal.id,source.receipt.submissionId);
      }else{
        scope.principal.assertCurrent();
        this.database.submissions.failWithCode(source.receipt.submissionId,source.receipt.runId,"native_goal_binding_missing");
      }
      return;
    }
    if(independent&&native.runId&&native.runId!==context.runId)return;
    if(!source.taskContext?.origin){
      // Signed app receipts belong to the delivery owner, which publishes their
      // receipt/profile projections. This native call remains a harmless no-op.
      this.admission.settle(context.sessionKey,context.agentId,event.error?"failed":"complete",false,context.runId);return;
    }
    try{
      const settlement=await this.resolveSourceSettlement({sourceId:source.receipt.submissionId,conversationId:conversation.id,sessionId:context.sessionId!,goalId:null,assertCurrent:scope.principal.assertCurrent});
      scope.principal.assertCurrent();if(settlement.continuationPending)return;
      const sql=this.database.domainConnection();sql.exec("BEGIN IMMEDIATE");
      try{
        scope.principal.assertCurrent();
        if(!event.error)settleResolvedWaitingSources(this.database,settlement);
        this.admission.settle(context.sessionKey,context.agentId,event.error?"failed":"complete",!event.error&&settlement.waiting,context.runId);
        sql.exec("COMMIT");
      }catch(error){sql.exec("ROLLBACK");throw error;}
    }catch{/* Missing/stale question evidence cannot claim completion; maintenance may reconcile later. */}
  }
  private async validateQuestion(task:TaskFlowContext,question:TaskQuestion):Promise<TaskQuestion>{
    const scope=this.taskScopes.get(task);if(!scope)throw new DomainError("task_authority_invalid");scope.principal.assertCurrent();
    if(question.focus){await this.assertFocus(scope,question.focus.kind,question.focus.id,question.focus.revision);}
    if(question.questionType==="approval"){
      const approval=question.approval,allowed=new Set(["household_calendar_delete","household_schedule_remove","household_lists_remove","household_memory_source_forget","household_contacts_change_audience","household_display_publish","household_receipts_record_user_statement"]);
      if(!approval||!allowed.has(approval.toolName)||!question.focus||question.focus.id!==approval.resourceId)throw new DomainError("approval_target_invalid");
      if(approval.waivedReasons?.length&&(question.focus.kind!=="receipt"||!scope.grant.canReviewReceipts))throw new DomainError("receipt_exception_not_authorized");
    }
    if(question.questionType==="receipt_review"&&question.focus?.kind!=="receipt")throw new DomainError("receipt_review_target_required");
    if(question.questionType==="approval"){
      const tool=question.approval!.toolName,focus=question.focus!;let target=focus.id;
      if(focus.kind==="contact"){const value=this.contacts.get({...scope.principal,allowedArtifactIds:[]},focus.id);target=value.fields.full_name?.[0]??"selected contact";}
      if(focus.kind==="artifact"){const value=await this.artifacts.get(focus.id,{profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold});target=value.filename+" ("+value.mimeType+")";}
      if(focus.kind==="receipt")target="receipt revision "+String(focus.revision??"current")+" - "+focus.id.slice(-12);
      const labels:Record<string,string>={household_calendar_delete:"Delete household calendar event",household_schedule_remove:"Delete scheduled task",household_lists_remove:"Remove list item",household_memory_source_forget:"Forget captured memory source and dependent managed topics",household_contacts_change_audience:"Change contact visibility",household_display_publish:"Publish on the shared kitchen display",household_receipts_record_user_statement:"Approve receipt exceptions"};
      const waivers=question.approval!.waivedReasons?.length?" Exceptions: "+question.approval!.waivedReasons.map(v=>v.replaceAll("_"," ")).join(", ")+".":"";
      question={...question,text:(labels[tool]??"Approve exact operation")+": "+target+"."+waivers+"\n\n"+question.text};
      if(question.text.length>4000)question.text=question.text.slice(0,4000);
    }
    return question;
  }
  private async validateReply(task:TaskFlowContext,question:TaskQuestion,reply:TaskReply){
    const scope=this.taskScopes.get(task);if(!scope||scope.packet?.origin?.kind==="scheduled"||question.sourcePromptId===task.source.id)throw new DomainError("fresh_human_response_required");
    if(scope.packet?.replyToQuestionId&&scope.packet.replyToQuestionId!==reply.questionArtifactId){
      const snapshot=await this.tasks.flow.snapshot(task);
      const returning=reply.relation==="steer"&&!reply.decision&&task.source.human===true&&snapshot.suspendedQuestions?.some(item=>item.artifactId===reply.questionArtifactId);
      if(!returning)throw new DomainError("reply_question_conflict");
    }
    if(question.focus)await this.assertFocus(scope,question.focus.kind,question.focus.id,question.focus.revision);
    if(reply.decision){
      if(scope.packet?.approval?.questionId!==reply.questionArtifactId||scope.packet.approval.decision!==reply.decision)throw new DomainError("explicit_signed_approval_required",{httpStatus:403});
    }
    scope.principal.assertCurrent();
  }
  private async assertFocus(scope:AuthorizedScope,kind:string,id:string,revision?:number){
    scope.principal.assertCurrent();
    if(kind==="contact"){
      const record=this.contacts.get({...scope.principal,allowedArtifactIds:[]},id);
      if(revision!==undefined&&record.currentRevision!==revision)throw new DomainError("contact_revision_conflict",{httpStatus:409});return;
    }
    if(kind==="receipt"){
      if((!scope.principal.requesterStores && scope.principal.audience!=="private")||!scope.grant.domains.includes("receipts"))throw new DomainError("receipt_scope_not_authorized",{httpStatus:403});
      const value=await this.receipts.readReceipt({profileId:scope.principal.profileId,projectCodes:scope.grant.projectCodes,canReviewReceipts:scope.grant.canReviewReceipts,assertCurrent:scope.principal.assertCurrent},id);
      const record=object(value.receipt??value);
      if(revision!==undefined&&record.latestRevision!==revision&&!(record.disputed===true&&record.acceptedRevision===revision))throw new DomainError("receipt_review_revision_conflict",{httpStatus:409});return;
    }
    if(kind==="artifact"){
      const value=await this.artifacts.get(id,{profileId:scope.principal.profileId,canReadHousehold:scope.principal.canReadHousehold});
      if(value.ownerProfileId!==scope.principal.profileId||value.audience!=="household"||value.kind!=="output"||!["image/png","image/jpeg","image/webp","text/plain"].includes(value.mimeType)||["diagnostic-report.txt","uplift-report.csv"].includes(value.filename))throw new DomainError("display_source_scope_not_authorized",{httpStatus:403});return;
    }
    if(kind==="wiki"){
      if(!scope.grant.domains.includes("memory"))throw new DomainError("domain_not_authorized",{httpStatus:403});return;
    }
    if(kind==="list_item"||kind==="calendar_event")return;
    throw new DomainError("focus_not_authorized",{httpStatus:403});
  }
  async validateClientFocus(profileId:string,focus:NonNullable<import("../request-context.ts").MessageTaskContext["focus"]>,current:()=>void){
    if(focus.kind==="contact"){const value=await this.clientQueries.query(profileId,{kind:"contacts.get",contactId:focus.id},current);if(focus.revision!==undefined&&object(value).currentRevision!==focus.revision)throw new DomainError("contact_revision_conflict",{httpStatus:409});return;}
    if(focus.kind==="receipt"){const grant=this.config.profiles[profileId];if(!grant?.enabled||!grant.domains.includes("receipts"))throw new DomainError("domain_not_authorized",{httpStatus:403});const value=await this.receipts.readReceipt({profileId,projectCodes:grant.projectCodes,canReviewReceipts:grant.canReviewReceipts,assertCurrent:current},focus.id);const record=object(value.receipt??value);if(focus.revision!==undefined&&focus.revision!==record.latestRevision&&focus.revision!==record.acceptedRevision)throw new DomainError("receipt_review_revision_conflict",{httpStatus:409});return;}
    if(focus.kind==="wiki"){await this.clientQueries.query(profileId,{kind:"wiki.get",scope:focus.scope??"household",lookup:focus.id},current);return;}
    if(focus.kind==="list_item"){const value=await this.clientQueries.query(profileId,{kind:"lists.read",scope:focus.scope??"household"},current);if(!JSON.stringify(value).includes(JSON.stringify(focus.id)))throw new DomainError("list_item_not_found",{httpStatus:404});return;}
    throw new DomainError("focus_not_authorized",{httpStatus:403});
  }
  private async reviewBinding(scope:AuthorizedScope,context:BoundNativeToolContext,args:Json){
    if(scope.packet?.origin?.kind==="scheduled")return;
    const directReview = scope.principal.requesterStores && scope.grant.canReviewReceipts ||
      workshopAuthorized(this.config.execution.workshop?.ownerProfileId,this.database.getProfile(scope.principal.profileId),scope);
    if(directReview && !scope.packet?.approval && !scope.packet?.focus && !scope.packet?.sourceReferenceId &&
        scope.principal.originDeviceId && typeof args.receiptId==="string"){
      const source=await this.userInput(scope),quote=String(args.quote??args.text??"");
      if(quote&&source.text.includes(quote)){
        const value=await this.receipts.readReceipt({profileId:scope.principal.profileId,projectCodes:scope.grant.projectCodes,canReviewReceipts:scope.grant.canReviewReceipts,assertCurrent:scope.principal.assertCurrent},args.receiptId);
        const receipt=object(value.receipt??value);
        return {receiptId:args.receiptId,revision:Number(receipt.latestRevision??receipt.acceptedRevision),sourcePromptId:scope.principal.sourcePromptId,quote};
      }
    }
    const binding=await this.getTaskContext(context),snapshot=await this.tasks.snapshot(binding),question=snapshot.replyQuestion;
    const focus=scope.packet?.focus??(snapshot.currentReply?.relation==="answer"?question?.focus:undefined);
    if(focus?.kind!=="receipt"||typeof focus.revision!=="number")return;
    await this.assertFocus(scope,"receipt",focus.id,focus.revision);
    const source=await this.userInput(scope),quote=String(args.quote??args.text??"");if(!quote||!source.text.includes(quote))return;
    const approved=snapshot.currentReply?.decision==="approve"&&question?.approval?.toolName==="household_receipts_record_user_statement"&&question.approval.resourceId===focus.id&&question.approval.operationId===args.operationId;
    return {receiptId:focus.id,revision:focus.revision,sourcePromptId:scope.principal.sourcePromptId,quote,...(approved?{approvedException:{waivedReasons:question!.approval!.waivedReasons??[],reason:quote}}:{})};
  }
  private async effectEvidence(task:TaskFlowContext,refs:TaskEvidenceRef[]):Promise<VerifiedTaskEvidence[]>{
    const scope=this.taskScopes.get(task);if(!scope)throw new DomainError("task_authority_invalid");
    const result:VerifiedTaskEvidence[]=[];
    for(const ref of refs){
      scope.principal.assertCurrent();
      const row=this.database.domainConnection().prepare("SELECT tool_name,state,result_json,request_hash,source_prompt_id FROM domain_effects WHERE profile_id=? AND conversation_id=? AND operation_id=?").get(scope.principal.profileId,scope.principal.conversationId,ref.id) as Json|undefined;
      if(ref.kind!=="operation"||!row||row.state!=="committed"||typeof row.result_json!=="string")throw new DomainError("task_evidence_unverified");
      const sourceSubmission=this.database.submissions.get(String(row.source_prompt_id));
      if(!sourceSubmission||(sourceSubmission.taskContext as any)?.independentTopicOf||(task.native.goalId?sourceSubmission.receipt.goalId!==task.native.goalId:String(row.source_prompt_id)!==scope.principal.sourcePromptId))throw new DomainError("task_evidence_source_mismatch");
      const receipt=object(JSON.parse(row.result_json)),tool=String(row.tool_name),domain=domainCatalog.find(t=>t.nativeName===tool)?.domain;
      if(!domain||!this.catalogForScope(scope).some(t=>t.nativeName===tool)||!Object.keys(receipt).length||receipt.ok===false||receipt.status==="failed"||receipt.processingState==="failed"||receipt.state==="unknown")throw new DomainError("task_evidence_unverified");
      // The model supplies only the reference. This digest comes from the owning tool's committed receipt.
      if(domain==="contacts"){
        const ack=object(receipt.receipt);if(ack.saved!==true||typeof ack.contactId!=="string")throw new DomainError("task_evidence_unverified");
        const contact=this.contacts.get({...scope.principal,allowedArtifactIds:[]},ack.contactId);
        if(contact.currentRevision<Number(ack.revision))throw new DomainError("task_evidence_unverified");
      }else if(domain==="calendar"&&! ["committed","provider_acknowledged"].includes(String(receipt.state)))throw new DomainError("task_evidence_unverified");
      else if(domain==="lists"&&receipt.source!=="canonical_household_capture")throw new DomainError("task_evidence_unverified");
      else if(domain==="documents"){
        if(typeof receipt.extractionArtifactId!=="string")throw new DomainError("task_evidence_unverified");
        const allowedArtifactIds=await this.artifactGrants(scope,{artifactId:receipt.extractionArtifactId});
        const principal={...scope.principal,canProcessDocuments:true,allowedArtifactIds};
        const extraction=await this.documentAccess.result(principal,receipt.extractionArtifactId),original=await this.documentAccess.source(principal,extraction.sourceArtifactId);
        if(extraction.sourceSha256!==receipt.sourceSha256||original.sha256!==receipt.sourceSha256)throw new DomainError("task_evidence_unverified");
      }else if(["diagnostics","effects","email"].includes(domain))throw new DomainError("task_evidence_unverified");
      if(domain==="calendar"&&receipt.verified===false&&tool!=="household_calendar_delete")throw new DomainError("task_evidence_unverified");
      if(domain==="receipts"&&receipt.accepted===true){
        const value=await this.receipts.readReceipt({profileId:scope.principal.profileId,projectCodes:scope.grant.projectCodes,canReviewReceipts:scope.grant.canReviewReceipts,assertCurrent:scope.principal.assertCurrent},String(receipt.receiptId));
        const current=object(value.receipt??value);if(current.acceptedRevision!==receipt.revision||current.latestRevision!==receipt.revision||current.disputed===true)throw new DomainError("task_evidence_unverified");
      }
      const effectState=receipt.accepted===true?"accepted":receipt.state==="provisional"||receipt.accepted===false&&typeof receipt.reviewId==="string"||domain==="calendar"&&receipt.verified===false?"provisional":receipt.excluded===true||receipt.state==="excluded"||receipt.disposition==="excluded"?"excluded":"committed";
      if(receipt.accepted===false&&effectState!=="provisional")throw new DomainError("task_evidence_unverified");
      const resource=object(receipt.receipt),candidate=object(receipt.candidate),source=object(receipt.source),event=object(receipt.event),job=object(receipt.job),publication=object(receipt.publication);
      const rawList=object(receipt.result),listIds=domain==="lists"?[rawList.id,...(Array.isArray(rawList.saved)?rawList.saved:[]).map(v=>object(v).id),...(Array.isArray(rawList.existing)?rawList.existing:[]).map(v=>object(v).id)].filter(v=>typeof v==="string"&&/^[A-Z]+-\d{8}-\d{4}$/.test(v as string)):[];
      const resourceIds=[...new Set(listIds as string[])].slice(0,100);
      const resourceId=resource.contactId??resource.receiptId??receipt.receiptId??candidate.receiptId??source.id??event.id??receipt.eventId??job.id??receipt.jobId??publication.id??receipt.extractionArtifactId??receipt.lookup??(resourceIds.length===1?resourceIds[0]:undefined);
      const labels=domain==="lists"?[...(Array.isArray(rawList.saved)?rawList.saved:[]),...(Array.isArray(rawList.existing)?rawList.existing:[])].map(value=>object(value).text).filter((value):value is string=>typeof value==="string").slice(0,3).map(value=>value.slice(0,240)):[];
      const summary=tool+" "+effectState+(labels.length?" Ã‚Â· "+labels.map(value=>JSON.stringify(value)).join("; "):" by its owning domain");
      result.push({...ref,verified:true,digest:fingerprint({tool,receipt,requestHash:row.request_hash}),summary,provenance:"current_authorized_domain_receipt",effect:{toolName:tool,state:effectState,...(typeof resourceId==="string"?{resourceId}:{}),...(resourceIds.length?{resourceIds}:{})}});
    }
    scope.principal.assertCurrent();return result;
  }

  createReceiptCapture(databasePath: string, assertCurrent: (context: RequestContext) => void) {
    this.receiptData=createReceiptCaptureRoutes({
      databasePath, assertCurrent, artifacts: this.artifacts, documents: this.documents, uplift: this.receipts,
    });
    return this.receiptData;
  }

  async readiness():Promise<unknown>{
    const [documents,receipts,capture]=await Promise.all([this.documents.readiness(),this.receipts.readiness(),readable(this.config.capture.script)]);
    return {version:HOUSEHOLD_VERSION,toolCount:domainCatalog.length,domains:[...new Set(domainCatalog.map(tool=>tool.domain))],applicationSchema:this.database.schemaVersion,
      contacts:{status:"initialized",authority:"application_contacts"},documents,lists:{status:capture?"configured":"unavailable",authority:"existing_capture_store"},
      google:this.google.readiness(),
      memory:{status:"configured",authority:"native_memory_core_and_wiki",sharedScopeSeparated:true},
      scheduling:{status:"configured",authority:"native_scheduler",activationEnabled:this.config.execution.schedulingEnabled},receipts,
      diagnostics:{evidenceTool:"registered",taskMode:"slice3_integration"},functionalAcceptance:"incomplete"};
  }
  async close():Promise<void>{this.closed=true;await this.runner.close();await Promise.allSettled([...this.inFlight]);if(this.ownReceiptData)this.receiptData?.close();}
}
