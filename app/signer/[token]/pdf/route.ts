import { readSigningToken } from "@/lib/signatures/model";
import { signerPdf } from "@/lib/signatures/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PDF signé (document + certificat), pour le seul détenteur du lien de signature, une fois la signature enregistrée.
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const id = readSigningToken(token);
  const file = id ? await signerPdf(id).catch(() => null) : null;
  if (!file) return new Response("Document indisponible", { status: 404, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(new Uint8Array(file.pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${file.filename}"`, "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" },
  });
}
