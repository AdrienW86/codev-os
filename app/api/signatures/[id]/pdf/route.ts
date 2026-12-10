import { requireAdmin } from "@/lib/require-admin";
import { adminSignedPdf } from "@/lib/signatures/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Téléchargement administrateur du document signé (PDF scellé avec certificat). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const file = await adminSignedPdf(id).catch(() => null);
  if (!file) return new Response("Document signé introuvable.", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(new Uint8Array(file.pdf), {
    headers: {
      "Content-Type": "application/pdf", "Content-Length": String(file.pdf.byteLength), "Content-Disposition": `attachment; filename="${file.filename}"`,
      "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
