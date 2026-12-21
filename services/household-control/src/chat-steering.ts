import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type SteeringRequest = { operationId: string; runId: string; text: string };
export type SteeringState = "waiting" | "received" | "ended";
type Row = { operation_id: string; source_id: string; conversation_id: string; speaker_id: string;
  run_id: string; text: string; state: SteeringState; created_at: string; anchor: string | null };

export const steeringSchema = `
CREATE TABLE IF NOT EXISTS chat_steering (
  operation_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES submissions(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id), speaker_id TEXT NOT NULL REFERENCES profiles(id),
  device_id TEXT NOT NULL REFERENCES devices(id), run_id TEXT NOT NULL, text TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('waiting','received','ended')), created_at TEXT NOT NULL, anchor TEXT
);
CREATE INDEX IF NOT EXISTS chat_steering_conversation ON chat_steering(conversation_id,created_at);
CREATE TRIGGER IF NOT EXISTS chat_steering_source_ended AFTER UPDATE OF status,run_id ON submissions
WHEN NEW.status NOT IN ('dispatching','running') OR OLD.run_id IS NOT NEW.run_id
BEGIN UPDATE chat_steering SET state='ended' WHERE source_id=OLD.id AND run_id=OLD.run_id AND state='waiting'; END;`;

export function steeringRow(db: DatabaseSync, id: string) {
  return db.prepare("SELECT * FROM chat_steering WHERE operation_id=?").get(id) as Row | undefined;
}

export function steeringTarget(db: DatabaseSync, conversation: string, speaker: string) {
  return db.prepare(`SELECT id,run_id FROM submissions WHERE conversation_id=? AND profile_id=? AND origin_device_id IS NOT NULL
    AND status='running' AND recovery_required=0 AND run_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM chat_steering s WHERE s.source_id=submissions.id AND s.run_id=submissions.run_id AND s.state='ended') ORDER BY rowid DESC LIMIT 1`).get(conversation,speaker) as
    {id:string;run_id:string}|undefined;
}

export function steeringMessages(db: DatabaseSync, conversation: string) {
  const rows = db.prepare("SELECT * FROM chat_steering WHERE conversation_id=? ORDER BY rowid").all(conversation) as Row[];
  return rows.map(row => ({id:"steering:"+row.operation_id, conversationId:conversation, role:"user" as const,
    text:row.text, createdAt:row.created_at, speakerId:row.speaker_id, steering:row.state, runId:row.run_id}));
}

export function pendingSteer(db:DatabaseSync, source:string, run:string) {
  return db.prepare("SELECT operation_id FROM chat_steering WHERE source_id=? AND run_id=? AND state='waiting' ORDER BY rowid LIMIT 1")
    .get(source,run)?.operation_id as string|undefined;
}

// Use the same position in subsequent requests. Multiple corrections received at one
// boundary keep their arrival order. A compacted active run still needs its guidance.
export function applySteering(db:DatabaseSync, conversation:string, source:string, run:string, messages:any[]) {
  const rows=db.prepare(`SELECT * FROM chat_steering WHERE conversation_id=? AND
    (state='received' OR (state='waiting' AND source_id=? AND run_id=?)) ORDER BY rowid`).all(conversation,source,run) as Row[];
  if(!rows.length)return;
  // The preceding transcript disambiguates repeated short replies in the same chat.
  const prefix=createHash("sha256");
  const positions=new Map<string,number>();
  let anchor:string|undefined;
  for(const [index,message] of messages.entries()){
    if(message.role==="system")continue;
    prefix.update(JSON.stringify([message.role,message.name,message.content,message.tool_call_id,message.tool_calls])+"\n");
    anchor=prefix.copy().digest("hex");
    positions.set(anchor,index);
  }
  if(!anchor)return;
  const tail=messages.length-1;
  const byIndex=new Map<number,Array<{role:string;name:string;content:string}>>();
  for(const row of rows){
    const current=row.source_id===source && row.run_id===run;
    let index=row.anchor ? positions.get(row.anchor) : undefined;
    if(index===undefined && !current)continue;
    index ??= tail;
    if(row.state==="waiting"){
      const changed=db.prepare("UPDATE chat_steering SET state='received',anchor=? WHERE operation_id=? AND state='waiting'")
        .run(anchor,row.operation_id).changes;
      if(!changed)continue;
    }
    const group=byIndex.get(index)??[];
    group.push({role:"user",name:row.speaker_id,content:row.text});byIndex.set(index,group);
  }
  for(const [i,items] of [...byIndex].sort((a,b)=>b[0]-a[0]))messages.splice(i+1,0,...items);
}
