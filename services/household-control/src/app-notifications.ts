import type {HouseholdDatabase} from "./database.ts";
import type {FamilyProfile,Conversation} from "./domain.ts";
import {HouseholdPlanes,planeRecord} from "./household-planes.ts";
import {DomainError,fingerprint,safeOperationId} from "./domain-runtime/common.ts";
import {isFamilyChat} from "./family-routing.ts";

/** Native cron retains its transcript. Direct member alerts live only in the app feed. */
export class AppNotifications {
  private readonly database:HouseholdDatabase;
  constructor(database:HouseholdDatabase){
    this.database=database;
    database.domainConnection().exec(`CREATE TABLE IF NOT EXISTS app_notifications (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id TEXT NOT NULL UNIQUE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      message_id TEXT NOT NULL,
      preview TEXT NOT NULL,
      created_at TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS app_notifications_conversation ON app_notifications(conversation_id,sequence);`);
  }
  record(deliveryId:string,conversationId:string,messageId:string,text:string){
    const db=this.database.domainConnection();
    db.prepare("INSERT OR IGNORE INTO app_notifications(delivery_id,conversation_id,message_id,preview,created_at) VALUES (?,?,?,?,?)")
      .run(deliveryId,conversationId,messageId,text.slice(0,500),new Date().toISOString());
    const row=db.prepare("SELECT * FROM app_notifications WHERE delivery_id=?").get(deliveryId)!;
    if(row.conversation_id!==conversationId||row.message_id!==messageId)throw Error("notification_delivery_conflict");
    return row;
  }
  /** One phone alert, no grant to send messages as another member or read their history. */
  async notifyMember(senderId:string,args:Record<string,unknown>,current:()=>void,ensure:(c:Conversation)=>Promise<void>){
    current();
    const {member,message,operationId}=args;
    if(typeof member!=="string"||!member.trim()||typeof message!=="string"||!message.trim()||
       message.length>400||message.includes("\0")||!safeOperationId(operationId))
      throw new DomainError("invalid_member_notification");
    const lookup=member.trim().toLowerCase();
    const db=this.database.domainConnection();
    const resolve=()=>{
      const sender=this.database.getProfile(senderId);
      const matches=this.database.listProfiles().filter(p=>p.id.toLowerCase()===lookup||p.displayName.toLowerCase()===lookup);
      if(!sender||!sender.capabilities.includes("chat")||["paused","offline"].includes(sender.status))
        throw new DomainError("signed_member_required",{httpStatus:403});
      if(matches.length!==1)throw new DomainError("notification_member_not_found");
      const recipient=matches[0];
      if(!recipient.capabilities.includes("chat")||recipient.status==="paused"||
        !db.prepare("SELECT 1 FROM devices WHERE profile_id=? AND status='active' AND device_kind='personal'").get(recipient.id))
        throw new DomainError("notification_device_unavailable",{httpStatus:409});
      return {sender,recipient};
    };
    const target=planeRecord("private",resolve().recipient);
    await new HouseholdPlanes(this.database,ensure).ensureStored(target);
    current();
    const {sender,recipient}=resolve();
    const plane=this.database.getConversation(target.id);
    if(!plane||!isFamilyChat(plane)||plane.deletedAt||plane.audience!=="private"||plane.ownerProfileId!==recipient.id)
      throw new DomainError("notification_route_unavailable",{httpStatus:409});
    const delivery="member-notice-"+fingerprint([sender.id,operationId]);
    const preview=sender.displayName+": "+message.trim();
    if(preview.length>500)throw new DomainError("invalid_member_notification");
    const row=this.record(delivery,plane.id,delivery,preview);
    if(row.preview!==preview)throw new DomainError("notification_delivery_conflict",{httpStatus:409});
    return {state:"queued",requestedBy:sender.id,member:recipient.id,deliveryId:delivery};
  }
  list(profile:FamilyProfile,after:number|null,limit=100){
    const db=this.database.domainConnection();
    const visible="FROM app_notifications n JOIN conversations c ON c.id=n.conversation_id WHERE c.deleted_at IS NULL AND (c.owner_profile_id=? OR (c.audience='household' AND n.delivery_id NOT GLOB 'member-notice-*'))";
    if(after===null){const row=db.prepare("SELECT COALESCE(MAX(n.sequence),0) AS cursor "+visible).get(profile.id)!;return {notifications:[],cursor:Number(row.cursor),hasMore:false};}
    const rows=db.prepare("SELECT n.*,c.title "+visible+" AND n.sequence>? ORDER BY n.sequence LIMIT ?").all(profile.id,after,limit+1);
    const notifications=rows.slice(0,limit).map(row=>({sequence:Number(row.sequence),id:String(row.delivery_id),conversationId:String(row.conversation_id),messageId:String(row.message_id),title:String(row.title),preview:String(row.preview),createdAt:String(row.created_at)}));
    return {notifications,cursor:notifications.at(-1)?.sequence??after,hasMore:rows.length>limit};
  }
}
