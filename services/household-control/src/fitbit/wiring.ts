import type { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FitbitConfiguration } from "./contracts.ts";

const execute = promisify(execFile);
const checklist = "/workspace/fitbit-kids/CLOUD-SETUP-CHECKLIST.md";
const hardware = ["guest1","guest2"] as const;
type Guest = typeof hardware[number];

export function healthConnection(db: DatabaseSync, owner: string) {
  try {
    const link = db.prepare(`SELECT c.status, c.pending_credential_digest IS NOT NULL AS pending
      FROM health_account_bindings h LEFT JOIN credential_connections c
      ON h.connection_id=c.id AND h.owner_id=c.owner_profile_id AND c.kind='google'
      WHERE h.owner_id=?`).get(owner);
    if (!link) return "not_connected";
    if (link.pending || !link.status) return "unknown";
    if (link.status==="connected" || link.status==="needs_reauthorization") return link.status;
    return "unknown";
  } catch { return "unknown"; }
}

export function profileWiring(db: DatabaseSync, config: FitbitConfiguration | undefined, profileId:string) {
  const guest = config?.profiles[profileId]?.guestId;
  const dataConnection = healthConnection(db, profileId);
  const guidance:string[]=[];
  if (!guest) guidance.push("No physical tracker binding for this profile. Check the intended member before restoring fitbit.profiles in protected domains.json.");
  if (dataConnection==="not_connected") guidance.push("No Health link for this profile. If desired, add Google Health in this member’s Connections using their tracker account.");
  if (dataConnection==="needs_reauthorization") guidance.push("Edit this member’s Google connection and authorize Health again.");
  if (dataConnection==="unknown") guidance.push("Check the Health binding and Google connection in the credential service before changing consent.");
  return {profileId,deviceBound:!!guest,dataConnection,guidance,...(guidance.length?{checklist}:{})};
}

// Inspect systemd metadata only. Idle emulators are expected between sync sessions.
async function inspectUnit(name:string,user:boolean) {
  const uid=process.getuid?.();
  if (uid===undefined) return "unknown";
  const runtime="/run/user/"+uid;
  try {
    const {stdout}=await execute("/usr/bin/systemctl",[
      ...(user?["--user"]:[]),"show",name,"-p","LoadState","-p","ActiveState"
    ],{timeout:1800,maxBuffer:4096,env:{PATH:"/usr/bin:/bin",LANG:"C",XDG_RUNTIME_DIR:runtime,DBUS_SESSION_BUS_ADDRESS:"unix:path="+runtime+"/bus"}});
    if (/^LoadState=not-found$/m.test(stdout)) return "missing";
    if (!/^LoadState=loaded$/m.test(stdout)) return "unknown";
    return /^ActiveState=(active|inactive|failed|activating|deactivating)$/m.exec(stdout)?.[1]??"unknown";
  } catch { return "unknown"; }
}

export async function fitbitWiring(db:DatabaseSync,config?:FitbitConfiguration,inspect:(name:string,user:boolean)=>Promise<string>=inspectUnit) {
  const profiles=new Set(Object.keys(config?.profiles??{}));
  for(const row of db.prepare("SELECT owner_id FROM health_account_bindings").all())profiles.add(String(row.owner_id));
  const [radio,...units]=await Promise.all([inspect("charge6-radio-pilot.service",false),
    ...hardware.flatMap(guest=>[inspect("charge6-"+guest+".service",true),inspect("charge6-sync-"+guest+".service",true)])]);
  const guests=hardware.map((guest:Guest,index)=>{
    const member=Object.keys(config?.profiles??{}).find(id=>config?.profiles[id]?.guestId===guest);
    const vm=units[index*2],sync=units[index*2+1];
    const guidance:string[]=[];
    if (!member && [vm,sync].some(state=>!["unknown","missing"].includes(state))) guidance.push("Check this guest’s member binding in protected domains.json.");
    if ([vm,sync].some(value=>["missing","failed","unknown"].includes(value))) guidance.push("Verify the guest and sync user units on Hardybot.");
    return {guest,member,vm,sync,guidance};
  });
  return {radio,guests,profiles:[...profiles].sort().map(id=>profileWiring(db,config,id)),
    ...(radio==="active"?{}:{radioGuidance:"Check charge6-radio-pilot.service and Bluetooth availability on Hardybot."}),
    metadataOnly:true};
}
