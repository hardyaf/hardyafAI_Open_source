import { createHash, createPublicKey, verify } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { HouseholdDatabase } from "../../database.ts";
import { canonicalDeviceRequest } from "../../device-auth.ts";
import { ConnectionsError, fields, googleServices, hasService, object, string } from "../../connections/contracts.ts";
import { ConnectionRepository } from "../../connections/repository.ts";

export const capabilityPath = "/v1/connections/schedule-grants";
export type Scope = "read" | "file" | "write" | "delete";
export type AccessRequest = {connectionId:string; service?:"gmail"|"calendar"; purpose:string; permissions:Scope[]};
type Terms = Omit<AccessRequest,"service"> & {service:"gmail"|"calendar"|"google"; account:string; subject:string; jobName:string; instructions:string; delivery:string};
type Grant = {id:string; profile_id:string; job_id:string; definition_digest:string; revoked_at:string|null; terms:string; sequence:number};
type Evidence = {body:string; timestamp:string; nonce:string; signature:string; device:string};

export const capabilitySchema = `
CREATE TABLE IF NOT EXISTS schedule_capability_requests (
  id TEXT PRIMARY KEY REFERENCES schedule_member_grants(id), terms TEXT NOT NULL, sequence INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS schedule_capability_decisions (
  id TEXT NOT NULL REFERENCES schedule_capability_requests(id), sequence INTEGER NOT NULL,
  body TEXT NOT NULL, timestamp TEXT NOT NULL, nonce TEXT NOT NULL, signature TEXT NOT NULL, device TEXT NOT NULL,
  PRIMARY KEY(id,sequence)
);
DROP TRIGGER IF EXISTS schedule_capability_connection_change;
CREATE TRIGGER schedule_capability_connection_change AFTER UPDATE ON credential_connections
WHEN NEW.status IN ('disconnected','needs_reauthorization') OR NEW.account_id IS NOT OLD.account_id
 OR NEW.preset IS NOT OLD.preset OR NEW.secret_id IS NOT OLD.secret_id
BEGIN
 UPDATE schedule_member_grants SET revoked_at=NEW.updated_at WHERE revoked_at IS NULL AND id IN
 (SELECT id FROM schedule_capability_requests WHERE json_extract(terms,'$.connectionId')=NEW.id);
END;
`;

const readTools = {
  gmail: ["connections","search","read","profile","history","thread","labels","drafts","draft_get","filters"],
  calendar: ["connections","calendars","list","get","find_operation"],
};
export function permits(terms:Pick<Terms,"service"|"permissions">, tool:string) {
  if (terms.service==="google") return /^household_(email|calendar)_/.test(tool);
  const prefix = terms.service==="gmail" ? "household_email_" : "household_calendar_";
  if (!tool.startsWith(prefix)) return false;
  const operation=tool.slice(prefix.length);
  if (operation==="connections") return true;
  if (readTools[terms.service].includes(operation)) return terms.permissions.includes("read");
  if (terms.service==="calendar") return operation==="delete" ? terms.permissions.includes("delete") :
    ["create","update"].includes(operation) && terms.permissions.includes("write");
  return operation==="modify" ? terms.permissions.includes("file") : operation==="trash" && terms.permissions.includes("delete");
}

export function requestTerms(db:HouseholdDatabase, owner:string, request:AccessRequest, jobName:string, instructions:string, delivery:string):Terms {
  const connection = new ConnectionRepository(db.domainConnection()).get(owner,request.connectionId);
  if (connection?.preset === "google_account" && connection.kind === "google" && connection.status !== "disconnected" && connection.account && connection.accountId) {
    return {...request,service:"google",account:connection.account,subject:connection.accountId,jobName,instructions,delivery};
  }
  const services = googleServices.filter(service => connection && hasService(connection,service));
  const service = request.service ?? (services.length === 1 ? services[0] : undefined);
  if (!service && services.length > 1) throw new ConnectionsError("schedule_google_service_required",400);
  if (!service || !services.includes(service) || connection?.kind!=="google" || !connection.accountId || !connection.account ||
      connection.status==="disconnected") throw new ConnectionsError("schedule_connection_owner_required",403);
  const available = service==="gmail" ? ["read","file","delete"] : ["read","write","delete"];
  if (!request.permissions.length || !request.permissions.every(p=>available.includes(p)))
    throw new ConnectionsError("invalid_schedule_permissions",400);
  return {...request,permissions:[...new Set(request.permissions)].sort(),service,account:connection.account,subject:connection.accountId,jobName,instructions,delivery};
}

export class ScheduleCapabilities {
  private readonly db:HouseholdDatabase;
  constructor(db:HouseholdDatabase){this.db=db;}
  private row(id:string) {
    return this.db.domainConnection().prepare(`SELECT g.id,g.profile_id,g.job_id,g.definition_digest,g.revoked_at,c.terms,c.sequence
      FROM schedule_capability_requests c JOIN schedule_member_grants g ON g.id=c.id WHERE g.id=?`).get(id) as Grant|undefined;
  }
  private commitment(row:Grant) {
    return createHash("sha256").update(JSON.stringify([row.id,row.profile_id,row.job_id,row.definition_digest,row.terms])).digest("hex");
  }
  private verifies(proof:Evidence,owner:string) {
    const device=this.db.getDevice(proof.device);
    if (!device || device.profileId!==owner || device.status!=="active" || device.deviceKind!=="personal") return false;
    try {
      const key=createPublicKey({key:Buffer.from(device.publicKeyDerBase64,"base64"),format:"der",type:"spki"});
      const request=canonicalDeviceRequest({method:"POST",path:capabilityPath,timestamp:proof.timestamp,nonce:proof.nonce,body:Buffer.from(proof.body)});
      return verify("sha256",Buffer.from(request),key,Buffer.from(proof.signature,"base64"));
    } catch {return false;}
  }
  view(id:string) {
    const row=this.row(id);
    if (!row) return undefined;
    const terms=JSON.parse(row.terms) as Terms, commitment=this.commitment(row);
    const proof=this.db.domainConnection().prepare("SELECT * FROM schedule_capability_decisions WHERE id=? AND sequence=?").get(id,row.sequence) as Evidence|undefined;
    let status=row.revoked_at ? "revoked" : "pending";
    let issuedAt:number|null=null, expiresAt:number|null=null;
    if (proof && !row.revoked_at) {
      const decision=JSON.parse(proof.body);
      if (decision.commitment!==commitment || decision.id!==id || decision.sequence!==row.sequence-1 || !this.verifies(proof,row.profile_id))
        status="invalid";
      else if (decision.action==="approve") {
        issuedAt=Number(proof.timestamp); expiresAt=Number(decision.expiresAt);
        status=issuedAt<=Date.now() && Number.isSafeInteger(expiresAt) && expiresAt>Date.now() ? "active" : "expired";
      } else status="revoked";
    }
    const {subject,...display}=terms;
    return {id,owner:row.profile_id,jobId:row.job_id,commitment,sequence:row.sequence,...display,status,issuedAt,expiresAt};
  }
  list(owner:string) {
    const rows=this.db.domainConnection().prepare(`SELECT c.id FROM schedule_capability_requests c JOIN schedule_member_grants g
      ON g.id=c.id WHERE g.profile_id=? AND g.job_id IS NOT NULL ORDER BY g.created_at DESC`).all(owner);
    return rows.map(row=>this.view(String(row.id)));
  }
  decide(owner:string,device:string,body:Buffer,headers:IncomingHttpHeaders) {
    const input=object(JSON.parse(body.toString()));
    fields(input,["id","commitment","sequence","action","expiresAt"]);
    const row=this.row(string(input.id,64));
    if (!row || row.profile_id!==owner || !row.job_id) throw new ConnectionsError("schedule_grant_not_found",404);
    if (input.commitment!==this.commitment(row) || input.sequence!==row.sequence || row.revoked_at)
      throw new ConnectionsError("schedule_grant_changed",409);
    const terms=JSON.parse(row.terms) as Terms;
    if (input.action==="approve") {
      const conn=new ConnectionRepository(this.db.domainConnection()).get(owner,terms.connectionId);
      if (conn?.status!=="connected" || conn.accountId!==terms.subject || conn.account!==terms.account)
        throw new ConnectionsError("schedule_connection_unavailable",409);
      if (!Number.isSafeInteger(input.expiresAt) || Number(input.expiresAt)<=Date.now()) throw new ConnectionsError("invalid_schedule_expiry",400);
    } else if (input.action!=="revoke" || input.expiresAt!==undefined) throw new ConnectionsError("invalid_schedule_decision",400);
    const proof={device,body:body.toString(),signature:String(headers["x-hardy-signature"]),timestamp:String(headers["x-hardy-timestamp"]),nonce:String(headers["x-hardy-nonce"])};
    if (!this.verifies(proof,owner)) throw new ConnectionsError("schedule_owner_signature_required",403);
    const sql=this.db.domainConnection();
    sql.exec("BEGIN IMMEDIATE");
    try {
      const changed=sql.prepare("UPDATE schedule_capability_requests SET sequence=sequence+1 WHERE id=? AND sequence=? AND EXISTS(SELECT 1 FROM schedule_member_grants WHERE id=? AND revoked_at IS NULL)").run(row.id,row.sequence,row.id);
      if (!changed.changes) throw new ConnectionsError("schedule_grant_changed",409);
      sql.prepare("INSERT INTO schedule_capability_decisions VALUES(?,?,?,?,?,?,?)").run(row.id,row.sequence+1,proof.body,proof.timestamp,proof.nonce,proof.signature,device);
      if(input.action==="revoke")sql.prepare("UPDATE schedule_member_grants SET revoked_at=? WHERE id=?").run(new Date().toISOString(),row.id);
      sql.exec("COMMIT");
    } catch(error){sql.exec("ROLLBACK");throw error;}
    return this.view(row.id);
  }
}
