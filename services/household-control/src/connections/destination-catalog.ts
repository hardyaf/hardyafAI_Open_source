import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ConnectionsError, fields, googleAccess, googleServices, hasService, householdCalendarPreset, object, string } from "./contracts.ts";
import { ConnectionRepository } from "./repository.ts";
import { PlaidStore } from "./plaid-store.ts";
import type { DomainConfiguration } from "../domain-runtime/configuration.ts";
import { calendarId } from "../domains/google/write-input.ts";

type Service = "calendar" | "gmail" | "bank";
type Policy = {aliases:string[]; purpose:string; familyRead:boolean; familyWrite:boolean; jointOwners:string[]};
type Destination = Policy & {connectionId:string; sourceId:string; target:string; ownerProfileId:string; label:string;
  account?:string; service:Service; preset:string; status:string; writable:boolean};
function strings(input:unknown, limit:number) {
  if (!Array.isArray(input) || input.length>limit) throw new ConnectionsError("invalid_connection_request",400);
  return [...new Set(input.map(v=>string(v,120).trim()).filter(Boolean))];
}
function isBankOwner(row:Destination, actor:string) {
  return actor===row.ownerProfileId || row.jointOwners.includes(actor);
}
export function destinationAccess(row:Destination, actor:string) {
  const owner=row.ownerProfileId===actor;
  if(row.service==="bank")return {read:isBankOwner(row,actor),write:false};
  if(row.service==="gmail")return {read:owner,write:owner && row.writable};
  return {read:owner || row.familyRead,write:row.writable && (owner || row.familyWrite && row.familyRead)};
}
function publicView(row:Destination, actor:string) {
  const {connectionId,target,ownerProfileId,service,label,account,preset,status,aliases,purpose,familyRead,familyWrite}=row;
  return {connectionId,ownerProfileId,service,label,account,preset,status,aliases,purpose,familyRead,familyWrite,
    access:destinationAccess(row,actor).write?"write":"read",...(service==="calendar"?{calendarId:target}:{}),
    ...(service==="bank"?{accountId:target}:{})};
}
/** The credential daemon owns the catalog. Catalog IDs address one resource inside a provider connection. */
export class DestinationCatalog {
  private readonly google:ConnectionRepository;
  private readonly bank:PlaidStore;
  private readonly db:DatabaseSync;
  private readonly config:DomainConfiguration["google"];
  constructor(db:DatabaseSync,config:DomainConfiguration["google"]) {
    this.db=db; this.config=config;
    this.google=new ConnectionRepository(db);
    this.bank=new PlaidStore(db);
  }
  private rows():Destination[] {
    const out:Destination[]=[];
    const policies=new Map<string,Map<string,Policy>>();
    for(const row of this.db.prepare("SELECT source_id,target,policy FROM connection_destinations").all()){
      const key=String(row.source_id), entries=policies.get(key)??new Map<string,Policy>();
      entries.set(String(row.target),JSON.parse(String(row.policy))); policies.set(key,entries);
    }
    const add = (sourceId:string,target:string,base:Pick<Destination,"ownerProfileId"|"label"|"service"|"account"|"preset"|"status"|"writable">,primary=false)=>{
      const suffix=createHash("sha256").update(JSON.stringify([sourceId,target])).digest("hex").slice(0,32);
      out.push({...base,sourceId,target,connectionId:primary?sourceId:"destination-"+suffix,aliases:[],purpose:"",
        familyRead:base.service==="calendar" && (base.preset!=="google_account" || target===this.config.calendarId && base.account?.toLowerCase()===this.config.account.toLowerCase() && base.ownerProfileId===this.config.householdCalendarOwnerProfileId),familyWrite:false,jointOwners:[],...policies.get(sourceId)?.get(target)});
    }
    for(const {id} of this.db.prepare("SELECT id FROM profiles").all()){
      const owner=String(id);
      for(const row of this.google.list(owner)){
        if (row.kind !== "google") continue;
        const health=this.google.healthLink(owner);
        if(health?.id===row.id && health.healthOnly)continue;
        for (const service of googleServices.filter(service => row.preset==="google_account" || hasService(row,service))) {
          const family = owner === this.config.householdCalendarOwnerProfileId && row.account?.toLowerCase() === this.config.account.toLowerCase();
          const legacyFamily = householdCalendarPreset(row.preset);
          if (legacyFamily && !family) continue;
          const target = service === "gmail" ? "mailbox" : legacyFamily ? this.config.calendarId : "primary";
          const base = {service,ownerProfileId:owner,label:row.label,account:row.account,preset:row.preset!,status:row.status,writable:row.preset==="google_account" || googleAccess(row,service)==="write"};
          add(row.id,target,base,true);
          if (service !== "calendar" || legacyFamily) continue;
          const extra = new Set(policies.get(row.id)?.keys());
          if (family && row.preset === "google_account") extra.add(this.config.calendarId);
          for (const calendar of extra) if (calendar !== target && calendar !== "mailbox") add(row.id,calendar,base);
        }
      }
      for(const link of this.bank.links(owner,"production")){
        for(const account of link.accounts)add(link.id,account.accountId,{service:"bank",ownerProfileId:owner,label:link.label+" · "+account.name+(account.mask?" · ••"+account.mask:""),
          preset:"bank_read",status:link.status,writable:false});
      }
    }
    return out;
  }
  list(actor:string,service:Service) {
    return this.rows().filter(r=>r.service===service&&destinationAccess(r,actor).read).map(r=>publicView(r,actor));
  }
  /** Household-wide catalog visibility (owner directive, Alex, 2026-12-21): metadata for every connection of the
   *  service with per-speaker access marked. Visibility only — content access stays enforced by resolve(). */
  view(actor:string,service:"gmail"|"calendar") {
    if(service!=="gmail" && service!=="calendar")return [];
    return this.rows().filter(r=>r.service===service).map(r=>{
      if(destinationAccess(r,actor).read)return publicView(r,actor);
      const {connectionId,ownerProfileId,service,label,account,preset,status}=r;
      return {connectionId,ownerProfileId,service,label,account,preset,status,access:"none"};
    });
  }
  manage(owner:string) {
    return this.rows().filter(r=>r.ownerProfileId===owner).map(r=>({...publicView(r,owner),sourceId:r.sourceId,target:r.target,jointOwners:r.jointOwners}));
  }
  save(owner:string,input:unknown) {
    const req=object(input);
    fields(req,["sourceId","target","aliases","purpose","familyRead","familyWrite","jointOwners"]);
    const sourceId=string(req.sourceId,128),target=string(req.target,1024);
    const owned=this.rows().filter(r=>r.ownerProfileId===owner);
    const parent=owned.find(r=>r.sourceId===sourceId&&r.target===target) ?? owned.find(r=>r.sourceId===sourceId&&r.service==="calendar"&&target!=="mailbox");
    if(!parent)throw new ConnectionsError("connection_not_available",404);
    const exists=owned.some(r=>r.sourceId===sourceId&&r.target===target&&r.ownerProfileId===owner);
    if(!exists && (parent.service!=="calendar" || householdCalendarPreset(parent.preset)))throw new ConnectionsError("connection_target_not_allowed",403);
    if(parent.service==="calendar")calendarId(target);
    const aliases=strings(req.aliases,32),jointOwners=strings(req.jointOwners,8);
    const purpose=req.purpose===""?"":string(req.purpose,600);
    if(typeof req.familyRead!=="boolean"||typeof req.familyWrite!=="boolean"||
       (parent.service!=="calendar"&&(req.familyRead||req.familyWrite))||
       (req.familyWrite&&(!req.familyRead||!parent.writable))||
       (jointOwners.length && parent.service!=="bank"))throw new ConnectionsError("invalid_connection_policy",400);
    for(const id of jointOwners)if(!this.db.prepare("SELECT 1 FROM profiles WHERE id=?").get(id))
      throw new ConnectionsError("invalid_connection_member",400);
    const policy={aliases,purpose,familyRead:req.familyRead,familyWrite:req.familyWrite,jointOwners};
    this.db.prepare("INSERT INTO connection_destinations VALUES(?,?,?) ON CONFLICT(source_id,target) DO UPDATE SET policy=excluded.policy")
      .run(sourceId,target,JSON.stringify(policy));
    return {saved:true};
  }
  resolve(actor:string,service:Service,id:unknown,target:unknown,write:boolean,allowRefreshing=false) {
    const view=this.rows().filter(r=>r.service===service&&destinationAccess(r,actor).read);
    const account = view.find(row => row.preset==="google_account" && row.ownerProfileId===actor && row.sourceId===id && row.connectionId===id);
    if (service==="calendar" && account && typeof target==="string" && target!==account.target) {
      const calendar=calendarId(target);
      if (account.status!=="connected" && !(allowRefreshing && account.status==="unknown")) throw new ConnectionsError("connection_not_available",409);
      return {...account,target:calendar};
    }
    const rows=view.filter(r=>(r.connectionId===id||r.sourceId===id&&r.target===target) && (target===undefined||target===r.target));
    if(rows.length!==1||write&&!destinationAccess(rows[0],actor).write)throw new ConnectionsError("connection_destination_not_allowed",403);
    const row=rows[0];
    if(row.status!=="connected" && !(allowRefreshing && service!=="bank" && row.status==="unknown"))throw new ConnectionsError("connection_not_available",409);
    return row;
  }
}
