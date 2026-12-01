import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";
import { createFakeSupabase } from "./helpers/fake-supabase.mjs";

const m = loadTs("lib/publications/gbp-client-locations.ts");
const j = (v) => JSON.parse(JSON.stringify(v));
const acc = (id, client, loc, name) => ({ id, client_id: client, external_account_id: `accounts/1/locations/${loc}`, connection_id: "conn", display_name: name });

test("fiche du client : seule celle du canal choisi, jamais les autres fiches du même compte Google", () => {
  const accounts = [acc("a1", "A", "1", "Autre entreprise"), acc("a2", "A", "2", "Client A"), acc("b1", "B", "1", "Autre entreprise"), acc("b2", "B", "3", "Client B")];
  const channels = [{ client_id: "A", publication_account_id: "a2", enabled: true }, { client_id: "B", publication_account_id: "b2", enabled: true }];
  assert.deepEqual(j(m.pickClientGbpLocations(accounts, channels).map((l) => [l.client_id, l.display_name])), [["A", "Client A"], ["B", "Client B"]]);
});

test("sans canal choisi : une fiche unique est retenue, plusieurs fiches = aucune ; canal désactivé ignoré", () => {
  assert.equal(m.pickClientGbpLocations([acc("a1", "A", "1", "Seule")], []).length, 1);
  assert.equal(m.pickClientGbpLocations([acc("a1", "A", "1", "X"), acc("a2", "A", "2", "Y")], []).length, 0);
  assert.equal(m.pickClientGbpLocations([acc("a1", "A", "1", "X"), acc("a2", "A", "2", "Y")], [{ client_id: "A", publication_account_id: "a1", enabled: false }]).length, 0);
  assert.equal(m.pickClientGbpLocations([acc("a1", "A", "1", "X"), acc("a2", "A", "1", "X")], []).length, 1, "même fiche en double = une fiche");
});

test("lecture en base : comptes actifs du client et canal Google Business Profile", async () => {
  const fake = createFakeSupabase({
    publication_accounts: [
      { ...acc("a1", "A", "1", "Autre"), platform: "google_business_profile", status: "active" },
      { ...acc("a2", "A", "2", "Client A"), platform: "google_business_profile", status: "active" },
      { ...acc("f1", "A", "9", "Page Facebook"), platform: "facebook", status: "active" },
    ],
    publication_project_channels: [{ client_id: "A", publication_account_id: "a2", enabled: true, platform: "google_business_profile" }],
  });
  assert.deepEqual(j((await m.clientGbpLocations(fake.client, "A")).map((l) => l.display_name)), ["Client A"]);
});
