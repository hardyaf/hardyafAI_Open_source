import type {HouseholdDatabase} from "./database.ts";
import type {FamilyProfile} from "./domain.ts";

/** Delivery index only. Native cron owns the queue and native transcripts own message bodies. */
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
  list(profile:FamilyProfile,after:number|null,limit=100){
    const db=this.database.domainConnection();
    const visible="FROM app_notifications n JOIN conversations c ON c.id=n.conversation_id WHERE c.deleted_at IS NULL AND (c.owner_profile_id=? OR c.audience='household')";
    if(after===null){const row=db.prepare("SELECT COALESCE(MAX(n.sequence),0) AS cursor "+visible).get(profile.id)!;return {notifications:[],cursor:Number(row.cursor),hasMore:false};}
    const rows=db.prepare("SELECT n.*,c.title "+visible+" AND n.sequence>? ORDER BY n.sequence LIMIT ?").all(profile.id,after,limit+1);
    const notifications=rows.slice(0,limit).map(row=>({sequence:Number(row.sequence),id:String(row.delivery_id),conversationId:String(row.conversation_id),messageId:String(row.message_id),title:String(row.title),preview:String(row.preview),createdAt:String(row.created_at)}));
    return {notifications,cursor:notifications.at(-1)?.sequence??after,hasMore:rows.length>limit};
  }
}
