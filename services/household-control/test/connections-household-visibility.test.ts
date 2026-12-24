import test from "node:test";
import assert from "node:assert/strict";
import { HouseholdDatabase } from "../src/database.ts";
import { ConnectionRepository } from "../src/connections/repository.ts";
import { DestinationCatalog } from "../src/connections/destination-catalog.ts";

const alexMail = {
  id: "connection-alex-mail", ownerProfileId: "alex", label: "Alex Personal", kind: "google" as const,
  secretId: "00000000-0000-0000-0000-000000000001", scopes: ["https://www.googleapis.com/auth/gmail.modify"],
  status: "connected" as const, account: "alex@example.invalid", accountId: "subject-alex",
  preset: "google_account" as const, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
};
const natashaMail = {
  ...alexMail, id: "connection-natasha-mail", ownerProfileId: "natasha", label: "Natasha Personal",
  account: "natasha@example.invalid", accountId: "subject-natasha",
};

function fixture() {
  const database = new HouseholdDatabase(":memory:");
  const repository = new ConnectionRepository(database.domainConnection());
  repository.save(alexMail);
  repository.save(natashaMail);
  const config = { gogBinary: "gog", account: "family@example.invalid", client: "fixture", calendarId: "primary", timezone: "America/New_York" };
  const catalog = new DestinationCatalog(database.domainConnection(), config as any);
  return { database, catalog };
}

test("catalog view shows household connections with per-speaker access while the use path stays owner-scoped", () => {
  const { database, catalog } = fixture();
  try {
    const view = catalog.view("alex", "gmail");
    assert.equal(view.length, 2);
    const alexRow = view.find(row => row.ownerProfileId === "alex");
    const natashaRow = view.find(row => row.ownerProfileId === "natasha");
    assert.ok(alexRow && natashaRow);
    assert.equal(alexRow.access, "write");
    assert.equal(natashaRow.access, "none");
    assert.deepEqual(Object.keys(natashaRow).sort(),["access","account","connectionId","label","ownerProfileId","preset","service","status"]);
    assert.equal(natashaRow.account, "natasha@example.invalid");

    // The use path (default-mailbox resolution, gog account lookup) stays owner-scoped.
    assert.deepEqual(catalog.list("alex", "gmail").map(row => row.ownerProfileId), ["alex"]);

    // Content access remains owner-only: resolve rejects a non-owner read or write of the same connection.
    assert.throws(() => catalog.resolve("alex", "gmail", natashaMail.id, undefined, false), /connection_destination_not_allowed/);
    assert.throws(() => catalog.resolve("alex", "gmail", natashaMail.id, undefined, true), /connection_destination_not_allowed/);
    assert.equal(catalog.resolve("natasha", "gmail", natashaMail.id, undefined, false).ownerProfileId, "natasha");
  } finally { database.close(); }
});

test("household-wide view extends to calendar visibility and leaves empty services empty", () => {
  const { database, catalog } = fixture();
  try {
    // google_account connections serve both mail and calendar; the view marks access per speaker.
    const calendarView = catalog.view("alex", "calendar");
    assert.equal(calendarView.length, 2);
    assert.deepEqual(calendarView.map(row => row.access).sort(), ["none", "write"]);
    assert.deepEqual(catalog.list("alex", "calendar").map(row => row.ownerProfileId), ["alex"]);
    assert.deepEqual(catalog.view("alex", "bank" as any), []);
    assert.deepEqual(catalog.view("natasha", "gmail").map(row => row.access).sort(), ["none", "write"]);
  } finally { database.close(); }
});
