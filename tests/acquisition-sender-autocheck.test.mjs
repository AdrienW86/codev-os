// Contrôle automatique des expéditeurs Infomaniak en attente (planificateur) : boîte et DNS revérifiés sans clic,
// au plus une fois par heure, motif d'échec journalisé, jamais d'activation des envois.
import test from "node:test";
import assert from "node:assert/strict";
import { load, src } from "./helpers/ts-load.mjs";

const WS = "6cc3c761-8112-4bad-b4c9-78e1b5ccdbff";
const SENDER = { id: "2e287f49-66c9-473d-946f-c7b9f13caa20", workspace_id: WS, address: "contact@jrenov-pro.fr", provider: "infomaniak", status: "verification_pending",
  daily_limit: 0, sending_domain: "jrenov-pro.fr", from_name: "Jrenov", reply_to: null, legal_name: "Jrenov", legal_address: "Lyon", privacy_url: null,
  provider_domain_id: null, domain_status: "not_started", dns_records: [], domain_checked_at: null, warmup_started_at: null };

// Base en mémoire : select / eq / in / order / limit / maybeSingle / update, assez pour sender-service.
function fakeDb(rows) {
  const updates = [];
  const from = (table) => {
    const filters = [];
    let patch = null;
    const list = () => (rows[table] ?? []).filter((r) => filters.every(([c, op, v]) => op === "eq" ? r[c] === v : v.includes(r[c])));
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (c, v) => { filters.push([c, "eq", v]); return q; },
      in: (c, v) => { filters.push([c, "in", v]); return q; },
      update: (p) => { patch = p; return q; },
      maybeSingle: async () => ({ data: list()[0] ?? null, error: null }),
      then: (resolve) => {
        if (patch) { for (const r of list()) Object.assign(r, patch); updates.push({ table, patch }); return resolve({ data: null, error: null }); }
        return resolve({ data: list(), error: null });
      },
    };
    return q;
  };
  return { db: { from }, updates };
}

function loadService({ rows, smtpOk = true, txt = [["v=spf1 include:spf.infomaniak.ch -all"]], mx = [{ exchange: "mta-gw.infomaniak.ch" }] }) {
  const { db, updates } = fakeDb(rows);
  const audits = [];
  const box = { address: "contact@jrenov-pro.fr", smtp: { host: "mail.infomaniak.com", port: 465 }, imap: { host: "mail.infomaniak.com", port: 993 } };
  const service = load("lib/acquisition/sender-service.ts", {
    "@/lib/supabase/server": { getSupabaseServerClient: () => db },
    "@/lib/core/audit": { writeAudit: async (actor, entry) => { audits.push({ actor, entry }); } },
    "@/lib/providers/resend-domains": {},
    "@/lib/providers/smtp": { verifySmtp: async () => smtpOk ? { ok: true } : { ok: false, kind: "unauthorized" } },
    "./mailbox-sync": { verifyImap: async () => ({ ok: true }) },
    "./mailbox": {
      prospectingTransport: () => "smtp", mailboxForDomain: () => box, mailboxEnvNames: () => null,
      spfAllowsInfomaniak: (records) => records.some((r) => r.includes("spf.infomaniak.ch")), infomaniakDnsRecords: () => [],
    },
    "node:dns": { promises: { resolveTxt: async (name) => name.startsWith("_dmarc.") ? [] : txt, resolveMx: async () => mx } },
  }, { process: { env: {} } });
  return { service, updates, audits };
}

test("expéditeur en attente avec boîte et DNS bons : passe prêt sans clic, envois non activés", async () => {
  const rows = { acquisition_senders: [{ ...SENDER }], acquisition_workspaces: [{ id: WS, client_id: null, sending_enabled: false }] };
  const { service, audits } = loadService({ rows });
  const result = await service.autoCheckPendingSenders(new Date("2026-12-08T12:00:00Z"));
  assert.deepEqual({ ...result }, { checked: 1, ready: 1, failed: 0 });
  assert.equal(rows.acquisition_senders[0].status, "ready");
  assert.equal(rows.acquisition_senders[0].domain_status, "verified");
  assert.equal(rows.acquisition_workspaces[0].sending_enabled, false);
  assert.equal(audits[0].actor.kind, "system");
});

test("connexion refusée : horodatée, motif journalisé, pas de nouveau contrôle avant une heure", async () => {
  const rows = { acquisition_senders: [{ ...SENDER }], acquisition_workspaces: [{ id: WS, client_id: null }] };
  const { service, audits } = loadService({ rows, smtpOk: false });
  const now = new Date("2026-12-08T12:00:00Z");
  assert.deepEqual({ ...(await service.autoCheckPendingSenders(now)) }, { checked: 1, ready: 0, failed: 1 });
  assert.equal(rows.acquisition_senders[0].status, "verification_pending");
  assert.equal(rows.acquisition_senders[0].domain_checked_at, now.toISOString());
  assert.match(audits.at(-1).entry.metadata.reason, /SMTP refusée/);
  assert.equal((await service.autoCheckPendingSenders(new Date("2026-12-08T12:30:00Z"))).checked, 0);
  assert.equal((await service.autoCheckPendingSenders(new Date("2026-12-08T13:00:00Z"))).checked, 1);
});

test("DNS incomplet (SPF absent) : reste en attente avec les enregistrements à créer", async () => {
  const rows = { acquisition_senders: [{ ...SENDER }], acquisition_workspaces: [{ id: WS, client_id: null }] };
  const { service } = loadService({ rows, txt: [] });
  assert.deepEqual({ ...(await service.autoCheckPendingSenders(new Date("2026-12-08T12:00:00Z"))) }, { checked: 1, ready: 0, failed: 1 });
  assert.equal(rows.acquisition_senders[0].domain_status, "pending");
  assert.ok(rows.acquisition_senders[0].domain_checked_at);
});

test("le passage d'envoi lance le contrôle automatique avant la lecture de la boîte", () => {
  const code = src("lib/acquisition/send-service.ts");
  assert.ok(code.indexOf("autoCheckPendingSenders(now)") > 0 && code.indexOf("autoCheckPendingSenders(now)") < code.indexOf("syncProspectingMailbox(now)"));
});
