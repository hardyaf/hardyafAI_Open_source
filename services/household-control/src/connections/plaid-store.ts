import type { DatabaseSync } from "node:sqlite";
import type { PlaidEnvironment } from "./plaid-provider.ts";

export type BankAccount = { accountId: string; name: string; mask: string | null; type: string };
export type BankLink = {
  id: string; owner: string; environment: PlaidEnvironment; itemId: string; secretId: string;
  label: string; accounts: BankAccount[]; status: "connected" | "needs_reauthorization" | "disconnected";
  cursor: string; syncedAt: string | null; syncStatus: string | null;
};
export type BankTransaction = {
  transactionId: string; accountId: string; date: string; name: string; merchant: string | null;
  amount: number; currency: string | null; pending: boolean;
};

export class PlaidStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec("CREATE TABLE IF NOT EXISTS plaid_apps (owner TEXT NOT NULL REFERENCES profiles(id), environment TEXT NOT NULL, secret_id TEXT NOT NULL, PRIMARY KEY(owner,environment));");
    db.exec("CREATE TABLE IF NOT EXISTS plaid_links (id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES profiles(id), environment TEXT NOT NULL, item_id TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(environment,item_id));");
    db.exec("CREATE INDEX IF NOT EXISTS plaid_links_owner ON plaid_links(owner,environment);");
    db.exec("CREATE TABLE IF NOT EXISTS plaid_transactions (link_id TEXT NOT NULL REFERENCES plaid_links(id), transaction_id TEXT NOT NULL, account_id TEXT NOT NULL, posted_date TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(link_id,transaction_id));");
    db.exec("CREATE INDEX IF NOT EXISTS plaid_transactions_date ON plaid_transactions(link_id,account_id,posted_date,transaction_id);");
  }
  config(owner: string, environment: PlaidEnvironment) {
    return this.db.prepare("SELECT secret_id FROM plaid_apps WHERE owner=? AND environment=?")
      .get(owner, environment)?.secret_id as string | undefined;
  }
  saveConfig(owner: string, environment: PlaidEnvironment, secretId: string) {
    this.db.prepare("INSERT INTO plaid_apps VALUES (?,?,?) ON CONFLICT(owner,environment) DO UPDATE SET secret_id=excluded.secret_id")
      .run(owner, environment, secretId);
  }
  applicationInUse(owner: string, environment: PlaidEnvironment, shared: boolean) {
    return !!this.db.prepare(`SELECT 1 FROM plaid_links l WHERE l.environment=? AND json_extract(l.value,'$.status')!='disconnected'
      AND (l.owner=? OR (? AND NOT EXISTS (SELECT 1 FROM plaid_apps a WHERE a.owner=l.owner AND a.environment=l.environment))) LIMIT 1`)
      .get(environment, owner, shared ? 1 : 0);
  }
  links(owner: string, environment: PlaidEnvironment): BankLink[] {
    return this.db.prepare("SELECT value FROM plaid_links WHERE owner=? AND environment=? ORDER BY id")
      .all(owner, environment).map(row => JSON.parse(String(row.value)));
  }
  link(owner: string, id: string): BankLink | undefined {
    const row = this.db.prepare("SELECT value FROM plaid_links WHERE owner=? AND id=?").get(owner, id);
    return row ? JSON.parse(String(row.value)) : undefined;
  }
  saveLink(link: BankLink) {
    const result = this.db.prepare("INSERT INTO plaid_links VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value WHERE owner=excluded.owner AND environment=excluded.environment AND item_id=excluded.item_id")
      .run(link.id, link.owner, link.environment, link.itemId, JSON.stringify(link));
    if (Number(result.changes) !== 1) throw new Error("plaid_link_identity_conflict");
  }
  applyChanges(link: BankLink, changes: Map<string, BankTransaction | null>) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.saveLink(link);
      const save = this.db.prepare("INSERT INTO plaid_transactions VALUES (?,?,?,?,?) ON CONFLICT(link_id,transaction_id) DO UPDATE SET account_id=excluded.account_id, posted_date=excluded.posted_date, value=excluded.value");
      const remove = this.db.prepare("DELETE FROM plaid_transactions WHERE link_id=? AND transaction_id=?");
      for (const [id, transaction] of changes) {
        if (transaction) save.run(link.id, id, transaction.accountId, transaction.date, JSON.stringify(transaction));
        else remove.run(link.id, id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  transactions(link: BankLink, accountId: string, from: string, to: string, offset: number, limit: number): BankTransaction[] {
    return this.db.prepare("SELECT value FROM plaid_transactions WHERE link_id=? AND account_id=? AND posted_date BETWEEN ? AND ? ORDER BY posted_date DESC, transaction_id LIMIT ? OFFSET ?")
      .all(link.id, accountId, from, to, limit, offset).map(row => JSON.parse(String(row.value)));
  }
}

export const bankLinkView = (link: BankLink) => ({
  id: link.id, label: link.label, status: link.status, accounts: link.accounts,
  syncedAt: link.syncedAt, syncStatus: link.syncStatus,
});
