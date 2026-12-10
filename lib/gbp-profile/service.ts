import "server-only";
// Agent Fiche Google (étape « gbp_profile ») : chaque semaine, une fiche par passage, lecture de la fiche Google Business
// Profile du client (Business Information API v1, connexion Google déjà accordée, lecture seule) et géocodage de son
// adresse par la Géoplateforme de l'IGN (gratuit, sans clé). Relevé dans metric_snapshots (provider « gbp-profile »,
// aucune migration) ; chaque écart moyen ou fort ouvre un incident dédoublonné, résolu dès qu'une lecture le voit corrigé.
// Ne modifie jamais la fiche. Sans IA.
import { writeAudit } from "@/lib/core/audit";
import type { Actor } from "@/lib/core/actor";
import { clientContextDenied, getAgentByType, openIncident, recordRecommendation, resolveIncident } from "@/lib/agents/outputs";
import { safeGet } from "@/lib/providers/safe-http";
import { clientGbpLocations } from "@/lib/publications/gbp-client-locations";
import { isCredentialReference } from "@/lib/publications/connections/vault";
import { productionLocalSeoDeps, type LocalSeoDeps } from "@/lib/local-seo/service";
import { LOCATION_RE } from "@/lib/local-seo/model";
import {
  PROFILE_CODES, PROFILE_READ_MASK, evaluateProfile, geocodeQuery, profileDue, profileFingerprint, profileOpensIncident, readGeocode, readProfile,
  type Profile,
} from "./model";

export const PROFILE_PROVIDER = "gbp-profile";
const ACTOR: Actor = { kind: "system", worker: "gbp-profile-weekly" };
const FAILURE_ACTION = "gbp_profile.read_failed";

export type GbpProfileSummary = { disabled?: "google" | "vault"; checked: number; failed: number; pending: number; alerts: number; resolved: number };

export async function runGbpProfileTick(now = new Date(), deps: LocalSeoDeps = productionLocalSeoDeps(), options: { clientId?: string } = {}): Promise<GbpProfileSummary> {
  const summary: GbpProfileSummary = { checked: 0, failed: 0, pending: 0, alerts: 0, resolved: 0 };
  if (!deps.transport) return { ...summary, disabled: "google" };
  if (!deps.vault) return { ...summary, disabled: "vault" };
  const db = deps.db;
  const since = new Date(now.getTime() - 9 * 86_400_000).toISOString();
  const [locations, last, failures] = await Promise.all([
    clientGbpLocations(db),
    db.from("metric_snapshots").select("client_id,fetched_at").eq("provider", PROFILE_PROVIDER).gte("fetched_at", since).order("fetched_at", { ascending: false }).limit(500),
    db.from("audit_logs").select("resource_id,created_at").eq("action", FAILURE_ACTION).eq("resource_type", "client").gte("created_at", since).order("created_at", { ascending: false }).limit(500),
  ]);
  const lastAt = new Map<string, string>(), lastFailure = new Map<string, string>();
  for (const row of (last.data ?? []) as { client_id: string; fetched_at: string }[]) if (!lastAt.has(row.client_id)) lastAt.set(row.client_id, row.fetched_at);
  for (const row of (failures.data ?? []) as { resource_id: string | null; created_at: string }[]) if (row.resource_id && !lastFailure.has(row.resource_id)) lastFailure.set(row.resource_id, row.created_at);
  const due = locations.filter((l) => LOCATION_RE.test(l.external_account_id) && l.connection_id && (!options.clientId || l.client_id === options.clientId))
    .filter((l) => Boolean(options.clientId) || profileDue({ lastAt: lastAt.get(l.client_id) ?? null, lastFailureAt: lastFailure.get(l.client_id) ?? null }, now))
    .sort((a, b) => (lastAt.get(a.client_id) ?? "").localeCompare(lastAt.get(b.client_id) ?? ""));
  if (!due.length) return summary;
  const [location] = due;
  summary.pending = due.length - 1;

  const profile = await readLocation(location, deps, now).catch(() => null);
  if (!profile) { summary.failed++; await writeAudit(ACTOR, { action: FAILURE_ACTION, resource_type: "client", resource_id: location.client_id, metadata: { location: location.external_account_id } }).catch(() => undefined); return summary; }
  const query = geocodeQuery(profile);
  const geocode = query ? await geocodeAddress(query).catch(() => undefined) : null;
  const { data: client } = await db.from("clients").select("name,phone,website").eq("id", location.client_id).maybeSingle();
  const c = (client ?? {}) as { name?: string; phone?: string | null; website?: string | null };
  const result = evaluateProfile({ profile, geocode, client: { phone: c.phone ?? null, website: c.website ?? null } });
  const today = now.toISOString().slice(0, 10);
  const saved = await db.from("metric_snapshots").upsert({ client_id: location.client_id, provider: PROFILE_PROVIDER, metric_key: "weekly", period_start: today, period_end: today,
    data: { location: location.external_account_id, title: profile.title, score: result.score, pin_km: result.pinKm, findings: result.findings, profile }, fetched_at: now.toISOString() },
  { onConflict: "client_id,provider,metric_key,period_start,period_end" });
  if (saved.error) throw new Error("gbp profile write");
  summary.checked++;

  // Constats portés par le registre de l'Agent SEO (référencement local) ; recommandation si l'agent est rattaché au client.
  const agent = await getAgentByType("seo").catch(() => null);
  const canRecommend = agent?.enabled ? (await clientContextDenied(agent, location.client_id).catch(() => "denied")) === null : false;
  const name = profile.title ?? c.name ?? "Fiche Google";
  const open = new Set<string>();
  for (const finding of result.findings.filter(profileOpensIncident)) {
    const fingerprint = profileFingerprint(location.client_id, finding.code);
    open.add(fingerprint);
    const incident = await openIncident(ACTOR, { clientId: location.client_id, agentId: agent?.id ?? null, source: "seo", severity: finding.severity, title: `Fiche Google ${name.slice(0, 60)} : ${finding.title}`, fingerprint,
      details: { code: finding.code, detail: finding.detail, fix: finding.fix, location: location.external_account_id, source: "Agent Fiche Google" } });
    if (!incident.created) continue;
    summary.alerts++;
    if (!canRecommend || !agent) continue;
    const recommendation = await recordRecommendation(ACTOR, { agentId: agent.id, clientId: location.client_id, title: `Fiche Google : ${finding.title}`, severity: finding.severity,
      reason: `${finding.detail} Correction proposée : ${finding.fix}`, payload: { incident_id: incident.id, code: finding.code, location: location.external_account_id } });
    await db.from("incidents").update({ recommendation_id: recommendation.id }).eq("id", incident.id);
  }
  for (const code of PROFILE_CODES) {
    const fingerprint = profileFingerprint(location.client_id, code);
    // L'épingle n'est vérifiée que si l'adresse a été géocodée et l'épingle lue ; le reste dès que la fiche est lue.
    const verified = code === "pin_far" ? result.pinKm !== null : true;
    if (!open.has(fingerprint) && verified) summary.resolved += await resolveIncident(ACTOR, fingerprint);
  }
  return summary;
}

async function readLocation(location: { connection_id: string | null; external_account_id: string }, deps: LocalSeoDeps, now: Date): Promise<Profile | null> {
  const connection = await deps.db.from("client_connections").select("credential_reference,status").eq("id", location.connection_id!).maybeSingle();
  const c = connection.data as { credential_reference?: unknown; status?: unknown } | null;
  if (connection.error || c?.status !== "active" || !isCredentialReference(c.credential_reference)) return null;
  let credential = await deps.vault!.readCredential(c.credential_reference, "google_business_profile");
  const expires = credential.expiresAt ? Date.parse(credential.expiresAt) : NaN;
  if (!(Number.isFinite(expires) && expires > now.getTime() + 60_000)) { if (!deps.refresh || !credential.refreshToken) return null; credential = await deps.refresh(credential); }
  const response = await deps.transport!.read({ kind: "profile", location: location.external_account_id, params: [["readMask", PROFILE_READ_MASK]], token: credential.accessToken });
  return response.status === 200 ? readProfile(response.body) : null;
}

/** Géoplateforme IGN (successeur de l'API Adresse) : undefined = service injoignable (épingle « non vérifiée »). */
async function geocodeAddress(query: string) {
  const response = await safeGet(`https://data.geopf.fr/geocodage/search?${new URLSearchParams({ q: query, limit: "1", index: "address" })}`, { provider: "geopf", timeoutMs: 10_000, maxBytes: 200_000, accept: "application/json" });
  if (response.status !== 200) return undefined;
  try { return readGeocode(JSON.parse(response.body)); } catch { return undefined; }
}
