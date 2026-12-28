import { publicBusinessSchema } from "@/lib/site-seo/service";
import { jsonLdScript } from "@/lib/site-seo/model";

// API publique en lecture seule : données structurées (JSON-LD schema.org) de l'entreprise d'un client, à insérer sur
// la page d'accueil de son site. Uniquement des faits relevés (fiche Google, fiche client, pages du site), aucune note.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "X-Content-Type-Options": "nosniff" };

export async function GET(_request: Request, { params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  try {
    const jsonLd = await publicBusinessSchema(clientId);
    if (!jsonLd) return Response.json({ error: "not_found" }, { status: 404, headers: { ...headers, "Cache-Control": "public, s-maxage=60" } });
    return Response.json({ jsonLd, script: jsonLdScript(jsonLd) }, { headers: { ...headers, "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers: { ...headers, "Cache-Control": "no-store" } });
  }
}
export function OPTIONS() { return new Response(null, { status: 204, headers }); }
