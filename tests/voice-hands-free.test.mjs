import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/load-ts.mjs";

const { spokenText } = loadTs("lib/voice/spoken.ts");
const confirm = loadTs("lib/assistant/voice-confirm.ts");
const { createSilenceDetector } = loadTs("lib/voice/silence.ts");

test("Spoken text drops links and markup and stops at a sentence end", () => {
  assert.equal(spokenText("Voir **Jrenov** : [fiche](/clients/1) https://x.fr/a ok."), "Voir Jrenov : fiche ok.");
  const long = `${"Première phrase assez longue. ".repeat(10)}Suite qui dépasse largement la limite fixée pour la lecture.`;
  const spoken = spokenText(long, 120);
  assert.ok(spoken.length <= 120); assert.ok(spoken.endsWith("."));
  assert.ok(spokenText("mot ".repeat(100), 50).endsWith("…"));
});

test("Voice confirmation needs an explicit phrase; a bare yes or ok never confirms", () => {
  for (const phrase of ["Je confirme.", "oui je confirme", "Confirme", "vas-y", "C'est bon, lance", "je valide", "Oui, vas-y !"]) assert.equal(confirm.isVoiceConfirmation(phrase), true, phrase);
  for (const phrase of ["oui", "ok", "d'accord", "confirme le rapport de mars pour Jrenov", "je ne confirme pas", "lance l'audit Lighthouse de Jrenov"]) assert.equal(confirm.isVoiceConfirmation(phrase), false, phrase);
  for (const phrase of ["Annule", "non", "laisse tomber", "non merci"]) assert.equal(confirm.isVoiceCancel(phrase), true, phrase);
  assert.equal(confirm.isVoiceCancel("non, plutôt sur 7 jours"), false);
});

function loopHarness(transcripts) {
  const heard = []; const messages = []; let locks = 0; let released = 0;
  const responses = [...transcripts];
  const voice = loadTs("components/assistant/use-voice.ts", {
    react: { useCallback: (value) => value, useState: (value) => [value, (next) => { if (typeof next === "string") messages.push(next); }], useRef: (value) => ({ current: value }), useEffect: () => {} },
    "@/lib/assistant/client-api": { postTranscription: async () => { const text = responses.shift(); return text === undefined ? { ok: false, json: async () => ({ error: "no_speech" }) } : { ok: true, json: async () => ({ text }) }; } },
    "@/lib/voice/silence": { createSilenceDetector }, "@/lib/voice/audio": { MAX_AUDIO_BYTES: 4000000 },
  }, {
    Blob, DOMException, setInterval, clearInterval,
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) }, wakeLock: { request: async () => { locks++; return { release: async () => { released++; } }; } } },
    window: { speechSynthesis: { getVoices: () => [], cancel() {} }, addEventListener() {}, removeEventListener() {} }, document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    AudioContext: class { createAnalyser() { return { fftSize: 0, getFloatTimeDomainData() {} }; } createMediaStreamSource() { return { connect() {} }; } resume() { return Promise.resolve(); } close() { return Promise.resolve(); } },
    MediaRecorder: class {
      static isTypeSupported() { return true; }
      constructor() { this.state = "inactive"; this.mimeType = "audio/webm"; }
      start() { this.state = "recording"; setTimeout(() => this.stop(), 1); }
      stop() { if (this.state !== "recording") return; this.state = "inactive"; this.ondataavailable?.({ data: new Blob([new Uint8Array(2000)]) }); this.onstop?.(); }
    },
    performance,
  });
  const session = voice.useVoice(async (text) => { heard.push(text); return heard.length < 2; });
  return { session, heard, messages, counts: () => ({ locks, released }), MAX: voice.MAX_CONTINUOUS_MISSES };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

test("Continuous conversation survives a silence, keeps the screen awake and releases it at the end", async () => {
  const x = loopHarness(["Première demande", undefined, "Deuxième demande"]);
  x.session.toggleContinuous(); await settle();
  assert.deepEqual(x.heard, ["Première demande", "Deuxième demande"]);
  assert.ok(x.messages.some((message) => message.includes("Je vous écoute toujours")));
  assert.deepEqual(x.counts(), { locks: 1, released: 1 });
});

test("Continuous conversation pauses after too many silences in a row", async () => {
  const x = loopHarness([]);
  x.session.toggleContinuous(); await settle();
  assert.equal(x.heard.length, 0); assert.equal(x.MAX, 3);
  assert.ok(x.messages.some((message) => message.includes("Conversation en pause")), x.messages.join(" / "));
});

test("Natural voice: OpenAI speech with French instructions, off without key or when disabled", async () => {
  const errors = loadTs("lib/providers/errors.ts");
  const tts = loadTs("lib/voice/tts.ts", { "@/lib/providers/errors": errors });
  assert.equal(tts.selectTextToSpeech({}), null);
  assert.equal(tts.selectTextToSpeech({ OPENAI_API_KEY: "k", ASSISTANT_TTS_MODEL: "off" }), null);
  let sent;
  const provider = tts.selectTextToSpeech({ OPENAI_API_KEY: "k" }, async (url, init) => { sent = { url: String(url), body: JSON.parse(init.body), auth: init.headers.Authorization }; return new Response(new Uint8Array(500)); });
  assert.equal(provider.model, "gpt-4o-mini-tts"); assert.equal(provider.voice, "coral");
  const audio = await provider.synthesize("Bonjour");
  assert.equal(audio.byteLength, 500);
  assert.equal(sent.url, "https://api.openai.com/v1/audio/speech");
  assert.equal(sent.body.input, "Bonjour"); assert.equal(sent.body.response_format, "mp3"); assert.match(sent.body.instructions, /français/);
  const failing = tts.createOpenAITextToSpeech("k", "gpt-4o-mini-tts", "coral", async () => new Response(JSON.stringify({ error: { code: "insufficient_quota" } }), { status: 429 }));
  await assert.rejects(failing.synthesize("x"), (error) => error.kind === "rate_limited" && error.code === "insufficient_quota");
});
