import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/require-admin";
import { checkSameOrigin, createRateLimiter, readJsonBody } from "@/lib/core/request-guard";
import { selectTextToSpeech } from "@/lib/voice/tts";
import { MAX_SPOKEN_CHARS, spokenText } from "@/lib/voice/spoken";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const limiter = createRateLimiter(40, 60_000);
const headers = { "Cache-Control": "no-store" };
const schema = z.object({ text: z.string().trim().min(1).max(4_000) }).strict();

/**
 * Lecture vocale naturelle d'une réponse du Directeur IA (résumé seulement, jamais les tableaux).
 * Journal : modèle, voix, longueur et durée — jamais la clé ni le texte. Sans fournisseur : 503,
 * le navigateur lit alors avec sa propre voix.
 */
export async function POST(request: Request) {
  const { userId } = await requireAdmin();
  const origin = checkSameOrigin(request.headers, request.url);
  if (!origin.ok) return NextResponse.json({ error: origin.error }, { status: origin.status, headers });
  const provider = selectTextToSpeech();
  if (!provider) return NextResponse.json({ error: "tts_not_configured" }, { status: 503, headers });
  if (!limiter(userId)) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  const body = await readJsonBody(request, 16_384);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status, headers });
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400, headers });
  const text = spokenText(parsed.data.text, MAX_SPOKEN_CHARS);
  if (!text) return NextResponse.json({ error: "empty" }, { status: 422, headers });
  const started = Date.now();
  try {
    const audio = await provider.synthesize(text, request.signal);
    console.info("[voice] Synthèse réussie", { model: provider.model, voice: provider.voice, chars: text.length, ms: Date.now() - started });
    return new NextResponse(audio, { headers: { ...headers, "Content-Type": "audio/mpeg" } });
  } catch (error) {
    const details = error as { kind?: string; status?: number | null; code?: string | null };
    console.error("[voice] Synthèse en échec", { model: provider.model, kind: details?.kind ?? "unexpected", status: details?.status ?? null, code: details?.code ?? null, ms: Date.now() - started });
    return NextResponse.json({ error: "tts_failed" }, { status: 502, headers });
  }
}
