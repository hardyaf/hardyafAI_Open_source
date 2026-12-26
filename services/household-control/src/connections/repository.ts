import type { DatabaseSync } from "node:sqlite";
import type { ConnectionRecord, ConnectionsStore } from "./contracts.ts";

export const connectionMetadataMigration = `
  CREATE TABLE IF NOT EXISTS credential_connections (
    id TEXT PRIMARY KEY,
    owner_profile_id TEXT NOT NULL REFERENCES profiles(id),
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('password','google','google_client')),
    secret_id TEXT NOT NULL,
    account TEXT,
    account_id TEXT,
    origin TEXT,
    preset TEXT,
    scopes_json TEXT NOT NULL,
    pending_credential_digest TEXT,
    status TEXT NOT NULL CHECK(status IN ('connected','disconnected','needs_reauthorization','unknown')),
    client_id TEXT,
    redirect_uri TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS credential_connections_owner
    ON credential_connections(owner_profile_id, updated_at);
  CREATE TABLE IF NOT EXISTS health_account_bindings (
    owner_id TEXT PRIMARY KEY REFERENCES profiles(id),
    connection_id TEXT NOT NULL UNIQUE REFERENCES credential_connections(id) ON DELETE CASCADE,
    identity_digest TEXT NOT NULL UNIQUE,
    health_only INTEGER NOT NULL
  );
  -- A removed grant must never be restored from stale protected configuration.
  CREATE TABLE IF NOT EXISTS health_link_retirements (
    owner_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS retire_legacy_health AFTER DELETE ON health_account_bindings
    BEGIN INSERT OR IGNORE INTO health_link_retirements(owner_id) VALUES(OLD.owner_id); END;
  CREATE TRIGGER IF NOT EXISTS disconnect_health AFTER UPDATE OF status ON credential_connections
    WHEN NEW.status='disconnected'
    BEGIN DELETE FROM health_account_bindings WHERE connection_id=NEW.id; END;
  CREATE TABLE IF NOT EXISTS connection_destinations (
      source_id TEXT NOT NULL, target TEXT NOT NULL, policy TEXT NOT NULL, PRIMARY KEY(source_id,target));
  CREATE TRIGGER IF NOT EXISTS removed_connection_destinations AFTER DELETE ON credential_connections
  BEGIN DELETE FROM connection_destinations WHERE source_id=OLD.id; END;
`;

function fromRow(row: Record<string, unknown>): ConnectionRecord {
  return {
    id: String(row.id), ownerProfileId: String(row.owner_profile_id),
    label: String(row.label), kind: row.kind as ConnectionRecord["kind"],
    secretId: String(row.secret_id), scopes: JSON.parse(String(row.scopes_json)),
    status: row.status as ConnectionRecord["status"],
    ...(row.pending_credential_digest?{pendingCredentialDigest:String(row.pending_credential_digest)}:{}),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    ...(row.account == null ? {} : { account: String(row.account) }),
    ...(row.account_id == null ? {} : { accountId: String(row.account_id) }),
    ...(row.origin == null ? {} : { origin: String(row.origin) }),
    ...(row.preset == null ? {} : { preset: row.preset as ConnectionRecord["preset"] }),
    ...(row.client_id == null ? {} : { clientId: String(row.client_id) }),
    ...(row.redirect_uri == null ? {} : { redirectUri: String(row.redirect_uri) }),
  };
}

/** Metadata in the existing household authority. Secret values remain in Bitwarden. */
export class ConnectionRepository implements ConnectionsStore {
  private readonly database: DatabaseSync;

  constructor(database: DatabaseSync) { this.database = database; }

  healthLink(owner:string) {
    const row=this.database.prepare("SELECT * FROM health_account_bindings WHERE owner_id=?").get(owner);
    return row ? {id:String(row.connection_id), identityDigest:String(row.identity_digest), healthOnly:!!row.health_only} : undefined;
  }

  healthConflict(owner:string,id:string,digest:string) {
    return !!this.database.prepare(`SELECT 1 FROM health_account_bindings
      WHERE (owner_id=? OR connection_id=? OR identity_digest=?)
        AND NOT (owner_id=? AND connection_id=? AND identity_digest=?)`).get(owner,id,digest,owner,id,digest);
  }

  bindHealth(owner:string,id:string,identityDigest:string,healthOnly:boolean) {
    const result=this.database.prepare(`INSERT INTO health_account_bindings(owner_id,connection_id,identity_digest,health_only)
      SELECT owner_profile_id,id,?,? FROM credential_connections WHERE owner_profile_id=? AND id=? AND kind='google' AND status='connected'
      ON CONFLICT(owner_id) DO UPDATE SET health_only=excluded.health_only
      WHERE connection_id=excluded.connection_id AND identity_digest=excluded.identity_digest`).run(identityDigest,Number(healthOnly),owner,id);
    if(result.changes!==1)throw new Error("fitbit_binding_conflict");
  }

  importLegacyHealth(row:ConnectionRecord,digest:string,clientOwners:string[],clientId:string,clientSecretId:string) {
    const db=this.database,owner=row.ownerProfileId;
    db.exec("BEGIN IMMEDIATE");
    try {
      if(this.healthLink(owner))return "already_linked";
      if(db.prepare("SELECT 1 FROM health_link_retirements WHERE owner_id=?").get(owner))return "retired";
      if(!clientOwners.some(id=>this.list(id).some(c=>c.kind==="google_client" && c.status==="connected" &&
          c.clientId===clientId && c.secretId===clientSecretId)))return "google_client_not_configured";
      // A prior consent, revoked row, or partially saved credential needs explicit reconciliation.
      if(db.prepare(`SELECT 1 FROM credential_connections WHERE id=? OR secret_id=? OR
        (kind='google' AND owner_profile_id=? AND (account_id=? OR lower(account)=lower(?)))`)
        .get(row.id,row.secretId,owner,row.accountId!,row.account!))return "connection_exists";
      if(this.healthConflict(owner,row.id,digest))return "fitbit_binding_conflict";
      this.save(row);
      this.bindHealth(owner,row.id,digest,true);
      db.exec("COMMIT");
      return "migrated";
    } finally {
      if(db.isTransaction)db.exec("ROLLBACK");
    }
  }

  sharedWebsiteConnections(): ConnectionRecord[] {
    return this.database.prepare("SELECT * FROM credential_connections WHERE kind='password' AND status='connected' AND EXISTS (SELECT 1 FROM json_each(scopes_json) WHERE value='website:family')").all().map(row=>fromRow(row));
  }

  list(ownerProfileId: string): ConnectionRecord[] {
    return this.database.prepare("SELECT * FROM credential_connections WHERE owner_profile_id=? ORDER BY updated_at DESC,id")
      .all(ownerProfileId).map(row => fromRow(row));
  }

  get(ownerProfileId: string, id: string): ConnectionRecord | undefined {
    const row = this.database.prepare("SELECT * FROM credential_connections WHERE owner_profile_id=? AND id=?")
      .get(ownerProfileId, id);
    return row ? fromRow(row) : undefined;
  }

  removeDisconnected(ownerProfileId: string, id: string): boolean {
    const result = this.database.prepare(`DELETE FROM credential_connections
      WHERE owner_profile_id=? AND id=? AND status='disconnected' AND kind IN ('password','google')`)
      .run(ownerProfileId, id);
    return result.changes === 1;
  }

  save(record: ConnectionRecord): void {
    const result = this.database.prepare(`INSERT INTO credential_connections
      (id,owner_profile_id,label,kind,secret_id,account,account_id,origin,preset,scopes_json,status,client_id,redirect_uri,created_at,updated_at,pending_credential_digest)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET label=excluded.label,secret_id=excluded.secret_id,
        account=excluded.account,account_id=excluded.account_id,origin=excluded.origin,preset=excluded.preset,
        scopes_json=excluded.scopes_json,status=excluded.status,client_id=excluded.client_id,
        redirect_uri=excluded.redirect_uri,updated_at=excluded.updated_at,pending_credential_digest=excluded.pending_credential_digest
      WHERE credential_connections.owner_profile_id=excluded.owner_profile_id AND credential_connections.kind=excluded.kind`)
      .run(record.id, record.ownerProfileId, record.label, record.kind, record.secretId,
        record.account ?? null, record.accountId ?? null, record.origin ?? null, record.preset ?? null,
        JSON.stringify(record.scopes), record.status, record.clientId ?? null, record.redirectUri ?? null,
        record.createdAt, record.updatedAt, record.pendingCredentialDigest??null);
    if (Number(result.changes) !== 1) throw new Error("connection_metadata_conflict");
  }
}
