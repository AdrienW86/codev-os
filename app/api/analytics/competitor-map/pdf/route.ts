import { requireAdmin } from "@/lib/require-admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getLocalDashboard } from "@/lib/local-geogrid/dashboard";
import { competitorMapPdfFilename, renderCompetitorMapPdf } from "@/lib/local-geogrid/pdf";
import { RANKS_PROVIDER, RANKS_WEEKLY, readRanksReport } from "@/lib/competitor-ranks/model";
import { ADS_MAP_PROVIDER, ADS_MAP_REPORT, readAdsMap } from "@/lib/ads-map/model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (message: string, status: number) => new Response(message, { status, headers: { "Cache-Control": "no-store" } });

/** Carte des concurrents d'un client en PDF (cartes Google Maps + annonces Google). Téléchargement privé, administrateurs seulement. */
export async function GET(request: Request) {
  await requireAdmin();
  const clientId = new URL(request.url).searchParams.get("client") ?? "";
  if (!UUID.test(clientId)) return fail("Client invalide.", 400);
  const db = getSupabaseServerClient();
  const [client, ranks, adsMap] = await Promise.all([
    db.from("clients").select("name,company_name").eq("id", clientId).maybeSingle(),
    db.from("metric_snapshots").select("data").eq("client_id", clientId).eq("provider", RANKS_PROVIDER).eq("metric_key", RANKS_WEEKLY).order("fetched_at", { ascending: false }).limit(1),
    db.from("metric_snapshots").select("data").eq("client_id", clientId).eq("provider", ADS_MAP_PROVIDER).eq("metric_key", ADS_MAP_REPORT).order("fetched_at", { ascending: false }).limit(1),
  ]);
  const row = client.data as { name?: string | null; company_name?: string | null } | null;
  if (client.error || !row) return fail("Client introuvable.", 404);
  try {
    const local = await getLocalDashboard(clientId);
    const now = new Date(), name = row.company_name || row.name || "Client";
    const pdf = renderCompetitorMapPdf({ clientName: name, generatedAt: now, grids: local.grids, located: local.located, ranks: ranks.error ? null : readRanksReport((ranks.data?.[0] as { data?: unknown } | undefined)?.data), adsMap: adsMap.error ? null : readAdsMap((adsMap.data?.[0] as { data?: unknown } | undefined)?.data) });
    return new Response(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(pdf.byteLength),
        "Content-Disposition": `attachment; filename="${competitorMapPdfFilename(name, now)}"`,
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  } catch {
    return fail("Le PDF de la carte des concurrents est indisponible.", 422);
  }
}
