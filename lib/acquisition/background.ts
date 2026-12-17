import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { PRESCRIBER_SEGMENTS, segmentForNaf } from "./prescribers";
import { scoreProspect, type SireneCompany } from "./sirene";
import { initialZoneScan, zoneScanDone, zoneScanStep, type ZoneScanOptions, type ZoneScanState } from "./zone-scan";
import { buildOverpassTileQuery, matchOsm, osmTiles, OVERPASS_MIRRORS, parseOverpass, type MatchTarget } from "./osm";
import { DATAFORSEO_MAPS_LIVE_URL, MAPS_DEPTH, MAPS_ENDPOINT, mapsQueryKey, matchMaps, parseMapsResults, planMapsQueries, type MapsQuery, type MapsTarget } from "./maps";
import { dataForSeoMeter } from "@/lib/dataforseo/ledger";
import { estimateTaskUsd, responseCostUsd } from "@/lib/dataforseo/budget";
import { BODACC_MAX_OFFSET, BODACC_PAGE, buildBodaccUrl, parseBodacc } from "./bodacc";
import { BOT_USER_AGENT, checkWebsite } from "./website";
import { safeFetchPage } from "./safe-fetch";

/**
 * Agent Prospection en tâche de fond (planificateur, toutes les 15 min) : une recherche par
 * passage, bornée dans le temps, reprise grâce à un curseur. Phases : balayage Sirene de la
 * zone → OpenStreetMap → BODACC → sites web → terminé. Aucun contact n'est jamais pris.
 */

export type EnrichmentSource = "osm" | "maps" | "bodacc" | "websites";
export const ENRICHMENT_SOURCES: EnrichmentSource[] = ["osm", "maps", "bodacc", "websites"];
export type RunPhase = "sirene_zone" | EnrichmentSource | "done";
export type RunOptions = Partial<ZoneScanOptions> & { sources?: EnrichmentSource[]; sections?: string[]; nafCodes?: string[] };

type RunRow = {
  id: string; workspace_id: string; mode: "prescribers" | "zone"; phase: RunPhase; status: string;
  options: RunOptions; cursor: Record<string, unknown>; progress: Record<string, unknown>;
  lat: number | null; lon: number | null; radius_km: number; departement: string | null;
  found_count: number; inserted_count: number; api_requests: number;
};

const TICK_BUDGET_MS = 50_000;
const SIRENE_DELAY_MS = 160; // ≤ 7 requêtes/s imposées par l'API
/** Attente après un refus temporaire de l'API (doublée à chaque nouveau refus dans le même passage). */
const SIRENE_RETRY_MS = 2_000;
const WEBSITES_PER_TICK = 25;
const BODACC_MONTHS = 12;

function db(): SupabaseClient { return getSupabaseServerClient() as unknown as SupabaseClient; }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Phase suivante selon les sources choisies (ordre fixe). */
export function nextPhase(current: RunPhase, sources: EnrichmentSource[] = ENRICHMENT_SOURCES): RunPhase {
  const order: RunPhase[] = ["sirene_zone", "osm", "maps", "bodacc", "websites", "done"];
  for (const phase of order.slice(order.indexOf(current) + 1)) {
    if (phase === "done" || sources.includes(phase as EnrichmentSource)) return phase;
  }
  return "done";
}

async function fetchJson(url: string, init?: RequestInit, timeoutMs = 15_000): Promise<unknown> {
  const res = await fetch(url, { ...init, headers: { accept: "application/json", ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { temporary: res.status === 429 || res.status >= 500 });
  return res.json();
}

export function zoneProspectRow(workspaceId: string, c: SireneCompany, origin: { lat: number; lon: number }, checkedAt: string) {
  const segment = segmentForNaf(c.naf);
  const { score, distanceKm } = scoreProspect(c, 3, origin);
  return {
    workspace_id: workspaceId, company_name: c.name.slice(0, 180), category: "zone_company", stage: "discovered",
    score, explanation: `Entreprise active de la zone${segment ? ` — ${PRESCRIBER_SEGMENTS[segment.id].label}` : ""} (NAF ${c.naf ?? "inconnu"}).`,
    source_url: c.sourceUrl, source_checked_at: checkedAt, data_source: "sirene",
    siren: c.siren, siret: c.siret && /^\d{14}$/.test(c.siret) ? c.siret : null, naf_code: c.naf, segment: segment?.id ?? null,
    address: c.address, postal_code: c.postalCode, city: c.city, distance_km: distanceKm,
    employee_range: c.employeeRange, is_sole_proprietor: c.isSoleProprietor,
  };
}

async function save(client: SupabaseClient, run: RunRow, patch: Partial<RunRow> & Record<string, unknown>) {
  await client.from("acquisition_discovery_runs").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", run.id);
}

export async function phaseSireneZone(client: SupabaseClient, run: RunRow, until: number) {
  const options: ZoneScanOptions = {
    excludeNonOperating: run.options.excludeNonOperating !== false,
    excludeSoleProprietors: run.options.excludeSoleProprietors === true,
    maxCompanies: Math.min(Math.max(Number(run.options.maxCompanies) || 20_000, 100), 200_000),
  };
  let state = (run.cursor.zone as ZoneScanState | undefined) ?? initialZoneScan({
    lat: run.lat ?? 0, lon: run.lon ?? 0, radiusKm: run.radius_km,
    scope: { sections: Array.isArray(run.options.sections) ? run.options.sections : [], nafCodes: Array.isArray(run.options.nafCodes) ? run.options.nafCodes : [] },
  });
  let inserted = run.inserted_count;
  const origin = { lat: state.lat, lon: state.lon };
  // Chaque page déjà traitée est gardée : un refus temporaire de l'API (429, 5xx) arrête ce passage sans perdre la
  // position atteinte (sinon le balayage repartait du début à chaque passage et ne dépassait jamais les premiers codes).
  let progressed = false;
  let pause = SIRENE_RETRY_MS;
  while (Date.now() < until && !zoneScanDone(state, options)) {
    let step;
    try { step = await zoneScanStep(state, options, (url) => fetchJson(url)); }
    catch (err) {
      const temporary = Boolean((err as { temporary?: boolean }).temporary) || (err as Error).name === "TimeoutError";
      if (temporary && Date.now() + pause < until) { await wait(pause); pause *= 2; continue; }
      if (progressed) break;
      await save(client, run, { cursor: { ...run.cursor, zone: state }, inserted_count: inserted, found_count: state.collected, api_requests: state.requests });
      throw err;
    }
    progressed = true; pause = SIRENE_RETRY_MS;
    state = step.state;
    if (step.companies.length) {
      const checkedAt = new Date().toISOString();
      const { data, error } = await client.from("acquisition_prospects")
        .upsert(step.companies.map((c) => zoneProspectRow(run.workspace_id, c, origin, checkedAt)), { onConflict: "workspace_id,siren", ignoreDuplicates: true })
        .select("id");
      if (error) throw new Error("storage");
      inserted += data?.length ?? 0;
    }
    await wait(SIRENE_DELAY_MS);
  }
  const done = zoneScanDone(state, options);
  await save(client, run, {
    cursor: { ...run.cursor, zone: state }, inserted_count: inserted, found_count: state.collected, api_requests: state.requests,
    progress: { ...run.progress, estimated_total: state.estimatedTotal, truncated: state.truncated, partitions_left: state.queue.length },
    ...(done ? { phase: nextPhase("sirene_zone", run.options.sources), status: "enriching" } : { status: "running" }),
  });
}

async function workspaceTargets(client: SupabaseClient, workspaceId: string): Promise<MapsTarget[]> {
  const targets: MapsTarget[] = [];
  for (let from = 0; from < 200_000; from += 1000) {
    const { data, error } = await client.from("acquisition_prospects").select("id,siren,siret,company_name,postal_code,segment,city")
      .eq("workspace_id", workspaceId).eq("data_source", "sirene").order("id").range(from, from + 999);
    if (error) throw new Error("storage");
    for (const r of (data ?? []) as { id: string; siren: string | null; siret: string | null; company_name: string; postal_code: string | null; segment: string | null; city: string | null }[]) {
      targets.push({ id: r.id, siren: r.siren, siret: r.siret, name: r.company_name, postalCode: r.postal_code, segment: r.segment, city: r.city });
    }
    if (!data || data.length < 1000) break;
  }
  return targets;
}

/** Couples « segment|code postal » déjà cherchés sur Google Maps par les autres balayages de l'espace. */
async function searchedMapsKeys(client: SupabaseClient, workspaceId: string, runId: string): Promise<Set<string>> {
  const { data, error } = await client.from("acquisition_discovery_runs").select("id,progress").eq("workspace_id", workspaceId);
  if (error) throw new Error("storage");
  const keys = new Set<string>();
  for (const row of (data ?? []) as { id: string; progress: Record<string, unknown> | null }[]) {
    if (row.id === runId) continue;
    const list = row.progress?.maps_searched;
    if (Array.isArray(list)) for (const k of list) if (typeof k === "string") keys.add(k);
  }
  return keys;
}

/**
 * OpenStreetMap par carreaux (~4 km) : une requête légère par carreau, rapprochement et écriture aussitôt, position
 * gardée d'un passage à l'autre. Un carreau qui échoue sur deux instances est compté puis sauté (pas de blocage).
 */
export async function phaseOsm(client: SupabaseClient, run: RunRow, until: number) {
  const tiles = osmTiles({ lat: run.lat ?? 0, lon: run.lon ?? 0, radiusKm: run.radius_km });
  let tile = Number(run.cursor.osm_tile ?? 0);
  let places = Number(run.progress.osm_places ?? 0), matched = Number(run.progress.osm_matched ?? 0);
  let failedTiles = Number(run.progress.osm_failed_tiles ?? 0), mirror = Number(run.progress.osm_mirror ?? 0);
  let lastError = run.progress.osm_error as string | undefined;
  let targets: MatchTarget[] | null = null;
  const checkedAt = new Date().toISOString();
  while (tile < tiles.length && until - Date.now() > 15_000) {
    targets ??= await workspaceTargets(client, run.workspace_id);
    let payload: unknown = null, ok = false, attempts = 0;
    while (!ok && attempts < 2 && until - Date.now() > 8_000) {
      const url = OVERPASS_MIRRORS[mirror % OVERPASS_MIRRORS.length];
      attempts++;
      try {
        payload = await fetchJson(url, {
          // Overpass refuse (HTTP 406) les requêtes sans agent identifié : nom de l'outil et objet de la requête.
          method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": BOT_USER_AGENT, accept: "application/json, */*;q=0.8" },
          body: new URLSearchParams({ data: buildOverpassTileQuery(tiles[tile]) }).toString(),
        }, Math.min(30_000, until - Date.now() - 3_000));
        ok = true;
      } catch (err) {
        lastError = (err as Error).message.slice(0, 200);
        mirror = (mirror + 1) % OVERPASS_MIRRORS.length; // instance suivante
      }
    }
    if (!ok) {
      if (attempts < 2) break; // plus assez de temps : même carreau au passage suivant
      failedTiles++; tile++; continue;
    }
    const found = parseOverpass(payload);
    places += found.length;
    for (const [id, p] of matchOsm(targets, found)) {
      await client.from("acquisition_prospects").update({ osm_ref: p.ref, osm_website: p.website, osm_phone: p.phone, osm_checked_at: checkedAt, ...(p.email ? { contact_email: p.email, contact_email_source: `https://www.openstreetmap.org/${p.ref}` } : {}) }).eq("id", id);
      matched++;
    }
    tile++;
  }
  const finished = tile >= tiles.length;
  await save(client, run, {
    cursor: { ...run.cursor, osm_pending: undefined, osm_tile: tile },
    progress: { ...run.progress, osm_places: places, osm_matched: matched, osm_tiles: tiles.length, osm_tiles_done: tile, osm_failed_tiles: failedTiles, osm_mirror: mirror, ...(lastError ? { osm_error: lastError } : {}) },
    ...(finished ? { phase: nextPhase("osm", run.options.sources), status: "enriching" } : {}),
  });
}

/**
 * Google Maps via DataForSEO (Live) : une recherche « métier + code postal » par (segment, code postal) bien fourni,
 * 4 en parallèle, rapprochement et écriture aussitôt. Chaque recherche réserve son coût sur le plafond DataForSEO
 * commun ; plafond atteint ou identifiants absents : on passe à la source suivante.
 */
const MAPS_CONCURRENCY = 4;
export async function phaseMaps(client: SupabaseClient, run: RunRow, until: number, env: Record<string, string | undefined> = process.env) {
  const login = env.DATAFORSEO_LOGIN?.trim(), password = env.DATAFORSEO_PASSWORD?.trim();
  const next = { phase: nextPhase("maps", run.options.sources), status: "enriching" };
  if (!login || !password) { await save(client, run, { ...next, progress: { ...run.progress, maps_error: "DataForSEO non configuré" } }); return; }
  const targets = await workspaceTargets(client, run.workspace_id);
  let queue = run.cursor.maps_queue as MapsQuery[] | undefined;
  const progress = { ...run.progress };
  if (!queue) {
    queue = planMapsQueries(targets, undefined, await searchedMapsKeys(client, run.workspace_id, run.id));
    progress.maps_queries_total = queue.length;
    progress.maps_searched = queue.map(mapsQueryKey);
  }
  let done = Number(progress.maps_queries_done ?? 0), places = Number(progress.maps_places ?? 0), matched = Number(progress.maps_matched ?? 0);
  let failed = Number(progress.maps_failed ?? 0), cost = Number(progress.maps_cost_usd ?? 0), capped = false;
  const meter = dataForSeoMeter(client);
  const estimate = estimateTaskUsd("live", MAPS_DEPTH);
  const auth = `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}`;
  const seen = new Set<string>();
  const checkedAt = new Date().toISOString();
  while (queue.length && until - Date.now() > 30_000) {
    const batch: MapsQuery[] = [];
    for (const q of queue.slice(0, MAPS_CONCURRENCY)) {
      if (!(await meter.reserve({ agent: "prospection", step: "acquisition_discovery", clientId: null, estimateUsd: estimate }))) { capped = true; break; }
      batch.push(q);
    }
    if (!batch.length) break;
    const replies = await Promise.all(batch.map(async (q) => {
      try {
        const body = await fetchJson(DATAFORSEO_MAPS_LIVE_URL, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: auth },
          body: JSON.stringify([{ keyword: q.keyword, location_code: 2250, language_code: "fr", depth: MAPS_DEPTH }]),
        }, 25_000);
        return { q, body, error: null as string | null };
      } catch (err) { return { q, body: null, error: (err as Error).message.slice(0, 200) }; }
    }));
    for (const reply of replies) {
      const task = (reply.body as { tasks?: { status_code?: number; status_message?: string }[] } | null)?.tasks?.[0];
      if (reply.body !== null) {
        const billed = responseCostUsd(reply.body);
        cost += billed ?? estimate;
        await meter.record({ agent: "prospection", step: "acquisition_discovery", clientId: null, endpoint: MAPS_ENDPOINT, mode: "live", tasks: 1, costUsd: billed ?? estimate, estimated: billed === null });
      }
      if (reply.error || task?.status_code !== 20000) {
        failed += 1;
        progress.maps_error = reply.error ?? `DataForSEO ${task?.status_code ?? "?"} ${String(task?.status_message ?? "").slice(0, 120)}`;
        continue;
      }
      const found = parseMapsResults(reply.body);
      places += found.length;
      for (const [id, p] of matchMaps(targets.filter((t) => !seen.has(t.id)), found)) {
        seen.add(id);
        await client.from("acquisition_prospects").update({ places_website: p.website, places_phone: p.phone, google_place_id: p.ref, places_enriched_at: checkedAt }).eq("id", id);
        matched += 1;
      }
    }
    done += batch.length;
    queue = queue.slice(batch.length);
    // Tout échoue (identifiants refusés, crédit épuisé) : inutile de continuer.
    if (failed >= 8 && matched === 0 && places === 0) { capped = true; break; }
  }
  const finished = !queue.length || capped;
  await save(client, run, {
    cursor: { ...run.cursor, maps_queue: finished ? undefined : queue },
    progress: { ...progress, maps_queries_done: done, maps_places: places, maps_matched: matched, maps_failed: failed, maps_cost_usd: Math.round(cost * 10_000) / 10_000, ...(capped ? { maps_stopped: "plafond DataForSEO atteint ou recherches refusées" } : {}) },
    ...(finished ? next : {}),
  });
}

async function phaseBodacc(client: SupabaseClient, run: RunRow, until: number) {
  if (!run.departement) { await save(client, run, { phase: nextPhase("bodacc", run.options.sources) }); return; }
  const since = new Date(Date.now() - BODACC_MONTHS * 30.5 * 86_400_000).toISOString().slice(0, 10);
  let offset = Number(run.cursor.bodacc_offset ?? 0); let matched = Number(run.progress.bodacc_matched ?? 0);
  let finished = false;
  while (Date.now() < until) {
    const { creations, total } = parseBodacc(await fetchJson(buildBodaccUrl({ departement: run.departement, since, offset })));
    if (creations.length) {
      const { data } = await client.from("acquisition_prospects").select("id,siren").eq("workspace_id", run.workspace_id).in("siren", creations.map((c) => c.siren));
      for (const row of (data ?? []) as { id: string; siren: string }[]) {
        const c = creations.find((x) => x.siren === row.siren)!;
        await client.from("acquisition_prospects").update({ bodacc_created_on: c.publishedOn, bodacc_url: c.url }).eq("id", row.id);
        matched += 1;
      }
    }
    offset += BODACC_PAGE;
    if (!creations.length || offset >= total || offset > BODACC_MAX_OFFSET) { finished = true; break; }
  }
  await save(client, run, {
    cursor: { ...run.cursor, bodacc_offset: offset }, progress: { ...run.progress, bodacc_matched: matched },
    ...(finished ? { phase: nextPhase("bodacc", run.options.sources), status: "enriching" } : {}),
  });
}

async function phaseWebsites(client: SupabaseClient, run: RunRow, until: number) {
  let checked = Number(run.progress.websites_checked ?? 0); let emails = Number(run.progress.emails_found ?? 0);
  const { data, error } = await client.from("acquisition_prospects")
    .select("id,siren,website,places_website,osm_website")
    .eq("workspace_id", run.workspace_id).is("website_checked_at", null)
    .or("website.not.is.null,places_website.not.is.null,osm_website.not.is.null")
    .order("score", { ascending: false, nullsFirst: false }).limit(WEBSITES_PER_TICK);
  if (error) throw new Error("storage");
  const rows = (data ?? []) as { id: string; siren: string | null; website: string | null; places_website: string | null; osm_website: string | null }[];
  for (const row of rows) {
    if (Date.now() >= until) break;
    const site = row.website ?? row.places_website ?? row.osm_website!;
    const result = await checkWebsite(site, safeFetchPage).catch(() => ({ status: "unreachable" as const, email: null, emailSourceUrl: null, sirens: [] as string[], pagesRead: 0 }));
    await client.from("acquisition_prospects").update({
      website_checked_at: new Date().toISOString(), website_status: result.status,
      legal_id_confirmed: result.sirens.length ? Boolean(row.siren && result.sirens.includes(row.siren)) : null,
      ...(result.email ? { contact_email: result.email, contact_email_source: result.emailSourceUrl } : {}),
    }).eq("id", row.id);
    checked += 1; if (result.email) emails += 1;
  }
  const finished = rows.length === 0;
  await save(client, run, {
    progress: { ...run.progress, websites_checked: checked, emails_found: emails },
    ...(finished ? { phase: "done", status: "succeeded", finished_at: new Date().toISOString() } : {}),
  });
}

/** Étape du planificateur : avance la plus ancienne recherche active, dans la limite du temps donné. */
export async function runAcquisitionDiscoveryTick(options: { deadline: number }): Promise<{ runs: number; phase?: string; disabled?: true }> {
  const client = db();
  const { data, error } = await client.from("acquisition_discovery_runs")
    .select("id,workspace_id,mode,phase,status,options,cursor,progress,lat,lon,radius_km,departement,found_count,inserted_count,api_requests")
    .in("status", ["queued", "running", "enriching"]).order("updated_at").limit(1);
  if (error) return { runs: 0, disabled: true }; // migration non appliquée
  const run = (data ?? [])[0] as RunRow | undefined;
  if (!run) return { runs: 0 };
  const until = Math.min(options.deadline, Date.now() + TICK_BUDGET_MS);
  const previousFailures = Number(run.progress.failures ?? 0);
  run.progress = { ...run.progress, failures: 0 }; // remis à zéro par toute phase qui aboutit
  try {
    if (run.phase === "sirene_zone") await phaseSireneZone(client, run, until);
    else if (run.phase === "osm") await phaseOsm(client, run, until);
    else if (run.phase === "maps") await phaseMaps(client, run, until);
    else if (run.phase === "bodacc") await phaseBodacc(client, run, until);
    else if (run.phase === "websites") await phaseWebsites(client, run, until);
    else await save(client, run, { status: "succeeded", finished_at: new Date().toISOString() });
  } catch (err) {
    const failures = previousFailures + 1;
    const temporary = Boolean((err as { temporary?: boolean }).temporary) || (err as Error).name === "TimeoutError";
    // Une source indisponible ne bloque pas les autres : après 3 échecs, on passe à la phase suivante.
    if (failures >= 3 && run.phase !== "sirene_zone") {
      await save(client, run, { phase: nextPhase(run.phase, run.options.sources), status: "enriching", progress: { ...run.progress, failures: 0, [`${run.phase}_error`]: (err as Error).message.slice(0, 200) } });
    } else if (failures >= 5) {
      await save(client, run, { status: "failed", error: (err as Error).message.slice(0, 200), finished_at: new Date().toISOString() });
    } else {
      await save(client, run, { progress: { ...run.progress, failures, last_error: temporary ? "temporaire" : (err as Error).message.slice(0, 200) } });
    }
  }
  return { runs: 1, phase: run.phase };
}
