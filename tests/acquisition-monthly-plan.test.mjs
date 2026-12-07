// Prospection e-mail : plan mensuel (paliers), cycle automatique (J20 / 5 jours) et boîte d'envoi façon messagerie.
import test from "node:test";
import assert from "node:assert/strict";
import { load, src, json } from "./helpers/ts-load.mjs";

const plan = load("lib/acquisition/monthly-plan.ts");
const inbox = load("lib/acquisition/inbox.ts");
const FOOTER = load("lib/acquisition/outreach.ts").OPT_OUT_FOOTER;

test("dates : jours ouvrés (week-end, fériés), décalages et fuseau de Paris", () => {
  assert.equal(plan.isBusinessDay("2026-12-07"), true); // lundi
  assert.equal(plan.isBusinessDay("2026-12-05"), false); // samedi
  assert.equal(plan.isBusinessDay("2026-12-25"), false); // Noël
  assert.equal(plan.addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(plan.addBusinessDaysTo("2026-12-04", 5), "2026-12-11");
  assert.equal(plan.daysBetween("2026-12-01", "2026-12-31"), 30);
  assert.equal(plan.plannedIso("2026-12-08", "Europe/Paris"), "2026-12-08T08:00:00.000Z"); // 9 h en hiver
  assert.equal(plan.plannedIso("2027-06-08", "Europe/Paris"), "2027-06-08T07:00:00.000Z"); // 9 h en été
  assert.equal(plan.localDate(new Date("2026-12-03T23:30:00Z"), "Europe/Paris"), "2026-12-04");
});

test("paliers recommandés : 10, 20, 35 puis 50 par jour", () => {
  assert.deepEqual([0, 6, 7, 13, 14, 20, 21, 60].map(plan.tierFor), [10, 10, 20, 20, 35, 35, 50, 50]);
});

test("plan de 30 jours : week-ends vides, paliers respectés, relances déduites du plafond du jour", () => {
  const days = plan.planPeriod({ start: "2026-12-08", workspaceLimit: 0, warmupStart: null, followUp: true });
  assert.equal(days.length, 30);
  for (const d of days) {
    if (!d.business) assert.equal(d.cap, 0);
    assert.ok(d.followUps + d.firstContacts <= d.cap, d.date);
  }
  const first = days[0];
  assert.deepEqual(json(first), { date: "2026-12-08", business: true, cap: 10, followUps: 0, firstContacts: 10 });
  // 5 jours ouvrés plus tard, les relances des 10 premiers contacts occupent le plafond (semaine 2 : 20).
  const d15 = days.find((d) => d.date === "2026-12-15");
  assert.equal(d15.cap, 20); assert.equal(d15.followUps, 10); assert.equal(d15.firstContacts, 10);
  // Sans relance : tout le plafond pour les premiers contacts.
  const noFollow = plan.planPeriod({ start: "2026-12-08", workspaceLimit: 0, warmupStart: null, followUp: false });
  assert.ok(plan.planCapacity(noFollow) > plan.planCapacity(days));
  // Plafond de l'espace prioritaire sur les paliers, plafond absolu 50.
  assert.ok(plan.planPeriod({ start: "2027-03-01", workspaceLimit: 15, warmupStart: "2026-01-01", followUp: false }).every((d) => d.cap <= 15));
  assert.ok(plan.planPeriod({ start: "2027-03-01", workspaceLimit: 500, warmupStart: "2026-01-01", followUp: false }).every((d) => d.cap <= 50));
  // Charge déjà prévue (relances du lot précédent) déduite.
  const loaded = plan.planPeriod({ start: "2027-03-01", workspaceLimit: 0, warmupStart: "2026-01-01", followUp: false, load: { "2027-03-01": 30 } });
  assert.equal(loaded[0].firstContacts, 20);
});

test("répartition : les jours se remplissent dans l'ordre, jamais au-delà de la capacité", () => {
  const days = plan.planPeriod({ start: "2026-12-08", workspaceLimit: 0, warmupStart: null, followUp: true });
  const assigned = plan.assignDays(days, 49);
  assert.equal(assigned.length, 49);
  assert.equal(assigned.filter((d) => d === "2026-12-08").length, 10);
  assert.ok(assigned.every((d) => plan.isBusinessDay(d)));
  assert.equal(plan.assignDays(days, 100000).length, plan.planCapacity(days));
});

test("cycle : premier lot après 5 jours de relecture, lot suivant préparé au 20e jour, enchaîné sans trou", () => {
  assert.equal(plan.cycleDue(null, "2026-12-03"), "first");
  const first = plan.nextWindow("first", null, "2026-12-03");
  assert.deepEqual(json(first), { period_start: "2026-12-08", period_end: "2027-01-06" });
  assert.equal(plan.cycleDue(first, "2026-12-27"), null);
  assert.equal(plan.cycleDue(first, "2026-12-28"), "next");
  const next = plan.nextWindow("next", first, "2026-12-28");
  assert.deepEqual(json(next), { period_start: "2027-01-07", period_end: "2027-02-05" });
  assert.equal(plan.cycleDue(first, "2027-01-10"), "first", "période finie sans lot suivant : on repart");
  // Validation automatique 5 jours après la préparation : avant le début de la période suivante (jour 25 < jour 30).
  assert.equal(plan.autoApproveAt(new Date("2026-12-28T10:00:00Z")), "2027-01-02T10:00:00.000Z");
  assert.ok(plan.PREPARE_AFTER_DAYS + plan.REVIEW_DAYS < plan.PERIOD_DAYS);
});

test("validation en silence : seulement les brouillons personnalisés et propres", () => {
  const body = `Bonjour, je suis couvreur à Lyon et je travaille avec des syndics comme Cabinet Test. Seriez-vous ouvert à un échange de recommandations sur les toitures de vos copropriétés, en toute simplicité et sans démarche commerciale lourde de votre côté ?\n\n${FOOTER}`;
  const ok = { draft_source: "ai", last_error: null, subject: "Toitures de vos copropriétés", body_text: body };
  assert.equal(plan.silentApprovalBlock(ok, "Cabinet Test"), null);
  assert.equal(plan.silentApprovalBlock({ ...ok, draft_source: "ai_pending" }, "Cabinet Test"), "writing");
  assert.equal(plan.silentApprovalBlock({ ...ok, draft_source: "template", last_error: "writer_not_personal" }, "Cabinet Test"), "generic");
  assert.equal(plan.silentApprovalBlock({ ...ok, body_text: body.replace(FOOTER, "") }, "Cabinet Test"), "quality", "mention d'opposition absente");
  assert.equal(plan.silentApprovalBlock({ ...ok, body_text: body + " Offre gratuit urgent !" }, "Cabinet Test"), "quality");
});

test("boîte d'envoi : dossiers et statuts (en attente, planifié, envoyé, réponse, écarté)", () => {
  const body = `Bonjour Cabinet Test, échange de recommandations sur vos toitures ? Je suis couvreur à Lyon et travaille avec des syndics de copropriété du secteur depuis plusieurs années déjà.\n\n${FOOTER}`;
  const base = { id: "x", workspace_id: "w", prospect_id: "p", recipient_email: "a@b.fr", subject: "Vos toitures", body_text: body, created_at: "2026-12-01", draft_source: "ai" };
  const f = (m) => [inbox.folderOf({ ...base, ...m }, "Cabinet Test"), inbox.statusOf({ ...base, ...m }, "Cabinet Test").label];
  assert.deepEqual(f({ state: "draft" }), ["review", "En attente"]);
  assert.deepEqual(f({ state: "draft", draft_source: "template", last_error: "writer_quality" }), ["fix", "Texte générique à corriger"]);
  assert.deepEqual(f({ state: "approved", scheduled_for: "2026-12-08T08:00:00Z" }), ["scheduled", "Planifié"]);
  assert.deepEqual(f({ state: "approved", step: 2 }), ["scheduled", "Relance planifiée"]);
  assert.deepEqual(f({ state: "sent", sent_at: "2026-12-08T08:00:00Z" }), ["sent", "Envoyé"]);
  assert.deepEqual(f({ state: "sent", replied_at: "2026-12-09", reply_kind: "reply" }), ["replies", "Réponse reçue"]);
  assert.deepEqual(f({ state: "sent", replied_at: "2026-12-09", reply_kind: "stop" }), ["replies", "Désinscription"]);
  assert.deepEqual(f({ state: "cancelled", cancelled_reason: "excluded" }), ["discarded", "Exclu par vous"]);
  assert.deepEqual(f({ state: "failed" }), ["discarded", "Échec"]);
});

test("garde-fous : le cycle n'envoie rien lui-même, verrous d'envoi intacts, migration additive", () => {
  const service = src("lib/acquisition/plan-service.ts");
  assert.doesNotMatch(service, /sendSmtpEmail|sendEmail\(/);
  assert.match(service, /silentApprovalBlock\(/);
  assert.match(service, /approveDrafts\(SYSTEM/);
  assert.match(service, /\.eq\("autopilot_enabled", true\)/);
  const send = src("lib/acquisition/send-service.ts");
  for (const needle of ["runSendPlanCycle(now)", "blocked.has(email)", "addressCheckFresh(", "reputationVerdict(", "dailyCap(", "inSendWindow(now", "unsubscribeHeaders("]) assert.ok(send.includes(needle), needle);
  // Le jour prévu par le plan est conservé à la validation.
  assert.match(send, /\.or\(`scheduled_for\.is\.null,scheduled_for\.lt\.\$\{now\}`\)/);
  const sql = src("supabase/migrations/20261240000000_acquisition_monthly_plan.sql");
  assert.match(sql, /create table if not exists public\.acquisition_send_batches/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /autopilot_enabled boolean not null default false/);
  assert.doesNotMatch(sql, /\b(drop table|delete from|truncate)\b/i);
});
