import "server-only";
// Synthèse vocale (Text-to-Speech) côté serveur : voix naturelle pour le Directeur IA sur smartphone.
// Aucune clé côté navigateur ; sans fournisseur, le navigateur lit avec sa propre voix.
import { ProviderError, errorDetailsFromBody, kindFromStatus } from "@/lib/providers/errors";
import type { FetchLike } from "@/lib/providers/api";

export const DEFAULT_TTS_MODEL = "gpt-4o-mini-tts";
export const DEFAULT_TTS_VOICE = "coral";
const INSTRUCTIONS = "Parle en français de France, d’un ton naturel, posé et chaleureux, comme un collègue qui fait un point rapide. Débit légèrement rapide, sans emphase.";

export interface TextToSpeechProvider {
  readonly id: string;
  readonly model: string;
  readonly voice: string;
  synthesize(text: string, signal?: AbortSignal): Promise<ArrayBuffer>;
}

export function createOpenAITextToSpeech(apiKey: string, model: string, voice: string, fetchImpl: FetchLike = fetch): TextToSpeechProvider {
  return {
    id: "openai", model, voice,
    async synthesize(text, signal) {
      let response: Response;
      try {
        response = await fetchImpl("https://api.openai.com/v1/audio/speech", {
          method: "POST", cache: "no-store", redirect: "error",
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model, voice, input: text, response_format: "mp3", ...(model.startsWith("tts-1") ? {} : { instructions: INSTRUCTIONS }) }),
        });
      } catch (error) {
        const name = (error as { name?: string }).name;
        throw new ProviderError("openai", name === "TimeoutError" || name === "AbortError" ? "timeout" : "unavailable");
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        const details = errorDetailsFromBody(body.slice(0, 8_000));
        throw new ProviderError("openai", kindFromStatus(response.status), response.status, details.code, details);
      }
      const audio = await response.arrayBuffer();
      if (audio.byteLength < 100 || audio.byteLength > 5_000_000) throw new ProviderError("openai", "malformed");
      return audio;
    },
  };
}

export function selectTextToSpeech(env: Record<string, string | undefined> = process.env, fetchImpl?: FetchLike): TextToSpeechProvider | null {
  const key = env.OPENAI_API_KEY?.trim();
  if (!key || env.ASSISTANT_TTS_MODEL?.trim() === "off") return null;
  return createOpenAITextToSpeech(key, env.ASSISTANT_TTS_MODEL?.trim() || DEFAULT_TTS_MODEL, env.ASSISTANT_TTS_VOICE?.trim() || DEFAULT_TTS_VOICE, fetchImpl);
}
