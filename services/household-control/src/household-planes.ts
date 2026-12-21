import type { Conversation, FamilyProfile } from "./domain.ts";
import type { HouseholdDatabase } from "./database.ts";
import { familyRoute } from "./family-routing.ts";
import { ConversationOrganizationError } from "./conversation-organization.ts";

export const planeNames = ["main","tasks","private"] as const;
export type Plane = typeof planeNames[number];
export function planeId(kind:Plane,profile:FamilyProfile) {
  const personal = kind === "private" || !profile.capabilities.includes("viewHouseholdStatus");
  return "conv-plane-"+kind+(personal?"-"+profile.id:"");
}
export function systemPlane(id:string) { return id.startsWith("conv-plane-"); }
export function planeRecord(kind:Plane,profile:FamilyProfile):Conversation {
  const id=planeId(kind,profile);
  return {id,...familyRoute(id),ownerProfileId:profile.id,title:{main:"Main",tasks:"Tasks",private:"Private"}[kind],
    audience:id==="conv-plane-"+kind?"household":"private",presetId:null,updatedAt:new Date().toISOString()};
}

const creating = new WeakMap<HouseholdDatabase,Map<string,Promise<void>>>();

export class HouseholdPlanes {
  readonly database:HouseholdDatabase;
  readonly ensure:(chat:Conversation)=>Promise<void>;
  constructor(database:HouseholdDatabase,ensure:(chat:Conversation)=>Promise<void>){this.database=database;this.ensure=ensure;}
  async ensureStored(chat:Conversation) {
    if(this.database.getConversation(chat.id))return;
    let pending=creating.get(this.database);
    if(!pending){pending=new Map();creating.set(this.database,pending);}
    const current=pending.get(chat.id);
    if(current)return current;
    const creation=this.ensure(chat).then(()=>{
      if(!this.database.getConversation(chat.id))this.database.insertConversation(chat);
    }).finally(()=>pending.delete(chat.id));
    pending.set(chat.id,creation);
    await creation;
  }
  async open(profile:FamilyProfile) {
    for(const kind of planeNames)await this.ensureStored(planeRecord(kind,profile));
    return this.layout(profile);
  }
  layout(profile:FamilyProfile) {
    const rows=this.database.domainConnection().prepare(
      "SELECT p.conversation_id AS id,p.used,p.pin FROM project_preferences p JOIN conversations c ON c.id=p.conversation_id WHERE p.profile_id=? AND c.deleted_at IS NULL AND (c.owner_profile_id=? OR c.audience='household') ORDER BY p.pin,p.conversation_id"
    ).all(profile.id,profile.id);
    return {main:planeId("main",profile),tasks:planeId("tasks",profile),private:planeId("private",profile),
      pins:rows.filter(row=>row.pin!==null).map(row=>String(row.id)),
      used:Object.fromEntries(rows.filter(row=>row.used!==null).map(row=>[row.id,row.used]))};
  }
  change(profile:FamilyProfile, id:string, action:string, index?:number) {
    const chat=this.database.getConversation(id);
    if(!chat||!id.startsWith("conv-")||systemPlane(id)||chat.deletedAt||
      (chat.ownerProfileId!==profile.id&&chat.audience!=="household"))
      throw new ConversationOrganizationError("project_not_found",404);
    const db=this.database.domainConnection();
    db.exec("BEGIN IMMEDIATE");
    try{
      db.prepare("INSERT OR IGNORE INTO project_preferences(profile_id,conversation_id) VALUES (?,?)").run(profile.id,id);
      if(action==="private"){
        if(chat.ownerProfileId!==profile.id)throw new ConversationOrganizationError("project_owner_required",403);
        db.prepare("UPDATE conversations SET audience='private' WHERE id=? AND owner_profile_id=?").run(id,profile.id);
      } else if(action==="use"){
        db.prepare("UPDATE project_preferences SET used=max(?,1+coalesce((SELECT max(used) FROM project_preferences WHERE profile_id=?),0)) WHERE profile_id=? AND conversation_id=?").run(Date.now(),profile.id,profile.id,id);
      } else {
        const pins=this.layout(profile).pins.filter(p=>p!==id);
        if(action==="pin"){
          if(pins.length>=3)throw new ConversationOrganizationError("three_projects_already_pinned",409);
          pins.splice(index??pins.length,0,id);
        }else if(action!=="unpin")throw new ConversationOrganizationError("invalid_project_action");
        db.prepare("UPDATE project_preferences SET pin=NULL WHERE profile_id=? AND pin IS NOT NULL").run(profile.id);
        pins.forEach((p,i)=>db.prepare("UPDATE project_preferences SET pin=? WHERE profile_id=? AND conversation_id=?").run(i,profile.id,p));
      }
      db.exec("COMMIT");
    }catch(e){db.exec("ROLLBACK");throw e;}
    return this.layout(profile);
  }
}
