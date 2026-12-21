import { ScheduleCapabilities, requestTerms, type AccessRequest } from "./capability.ts";
import {createHash} from "node:crypto";
import type {HouseholdDatabase} from "../../database.ts";
import type {NativeDomainContext, NativeJson} from "../native-contracts.ts";
import {NativeDomainError} from "../native-contracts.ts";

type Definition = {key:string; scope:string; message:string; delivery:NativeJson};
function definitionDigest({key,scope,message,delivery}:Definition):string {
  const route=["mode","channel","to","accountId","threadId"].map(field=>delivery[field]??null);
  return createHash("sha256").update(JSON.stringify([key,scope,message,route])).digest("hex");
}

/** A native job references a consent receipt. Knowing its ID cannot mint or transfer it. */
export class ScheduleMemberAccess {
  private readonly database:HouseholdDatabase;
  constructor(database:HouseholdDatabase) { this.database=database; }
  issue(definition:Definition, operation:string, context:NativeDomainContext, request:AccessRequest, jobName:string):string {
    context.assertCurrent();
    const source=context.scheduleProposalSource && this.database.submissions.get(context.scheduleProposalSource);
    if(!source || source.receipt.profileId!==context.profileId)
      throw new NativeDomainError("schedule_proposal_source_required",403);
    const digest=definitionDigest(definition);
    const terms=requestTerms(this.database,context.profileId,request,jobName,definition.message,JSON.stringify(definition.delivery));
    const encoded=JSON.stringify(terms);
    const token=createHash("sha256").update(JSON.stringify([source.receipt.submissionId,operation,digest,encoded])).digest("hex");
    const sql=this.database.domainConnection();
    sql.exec("SAVEPOINT schedule_proposal");
    try {
      sql.prepare(`INSERT INTO schedule_member_grants
        (id,profile_id,device_id,source_id,definition_digest,created_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(id) DO NOTHING`).run(token,context.profileId,source.originDeviceId??"",source.receipt.submissionId,digest,new Date().toISOString());
      sql.prepare("INSERT INTO schedule_capability_requests(id,terms) VALUES(?,?) ON CONFLICT(id) DO NOTHING").run(token,encoded);
      sql.exec("RELEASE schedule_proposal");
    } catch(error){sql.exec("ROLLBACK TO schedule_proposal; RELEASE schedule_proposal");throw error;}
    return token;
  }
  bindJob(token:string,jobId:string):void {
    const changed=this.database.domainConnection().prepare("UPDATE schedule_member_grants SET job_id=? WHERE id=? AND (job_id IS NULL OR job_id=?) AND revoked_at IS NULL").run(jobId,token,jobId);
    if(changed.changes!==1)throw new NativeDomainError("schedule_grant_job_mismatch",403);
  }
  admit(token:string, profileId:string, definition:Definition, jobId:string) {
    // An immediately due job may fire before cron.add returns to its signed caller.
    // The unique native declaration and signed contents can claim the prepared grant once.
    this.database.domainConnection().prepare(`UPDATE schedule_member_grants SET job_id=?
      WHERE id=? AND profile_id=? AND definition_digest=? AND job_id IS NULL AND revoked_at IS NULL`)
      .run(jobId,token,profileId,definitionDigest(definition));
    return this.describe(token,definition,jobId);
  }
  describe(token:string, definition:Definition, jobId:string) {
    const row=this.database.domainConnection().prepare("SELECT profile_id,mailbox_id FROM schedule_member_grants WHERE id=? AND definition_digest=? AND job_id=?").get(token,definitionDigest(definition),jobId);
    if(!row)return {active:false};
    const grantedBy=String(row.profile_id);
    const capability=new ScheduleCapabilities(this.database).view(token);
    return {grantedBy,active:capability?.status==="active",capability,...(capability?.service==="gmail"?{mailbox:capability.connectionId}:{})};
  }
  revoke(token:string, definition:Definition):void {
    this.database.domainConnection().prepare("UPDATE schedule_member_grants SET revoked_at=? WHERE id=? AND definition_digest=? AND revoked_at IS NULL").run(new Date().toISOString(),token,definitionDigest(definition));
  }
}
