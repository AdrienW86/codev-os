import { readSigningToken } from "@/lib/signatures/model";
import { declineBySigner, openForSigner, signWithCode, submitSignerFields, type PublicRequest } from "@/lib/signatures/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Page publique de signature (sans compte) : le lien signé ne donne accès qu'à son document. GET affiche le document ;
// POST enchaîne les étapes (informations du signataire → code par e-mail → signature, ou refus). Aucun JavaScript :
// formulaires HTML simples, lisibles sur téléphone. Les antivirus de messagerie ouvrent les liens : un GET ne signe rien.
const esc = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const STYLE = "body{font-family:system-ui,-apple-system,sans-serif;max-width:46rem;margin:0 auto;padding:1.25rem;line-height:1.55;color:#1d2533;background:#f6f8fb}"
  + "main{background:#fff;border:1px solid #dfe5ee;border-radius:14px;padding:1.25rem 1.4rem}h1{font-size:1.35rem;margin:.2rem 0 1rem}h2{font-size:1.05rem;margin:1.4rem 0 .4rem;color:#1a52a3}"
  + ".doc{border:1px solid #e4e9f0;border-radius:10px;padding:1rem 1.1rem;max-height:60vh;overflow:auto;background:#fcfdff}.doc p{margin:.45rem 0}.doc h1{font-size:1.2rem}.doc h2{font-size:1rem}"
  + "label{display:block;margin:.7rem 0 .2rem;font-weight:600;font-size:.92rem}input[type=text],input[type=date],input[type=email],select,textarea{width:100%;box-sizing:border-box;font:inherit;padding:.55rem .65rem;border:1px solid #c7d0dc;border-radius:8px}"
  + "button{font:inherit;font-weight:600;padding:.7rem 1.2rem;border-radius:9px;border:0;background:#1a52a3;color:#fff;cursor:pointer;margin-top:1rem}button.secondary{background:#eef2f7;color:#1d2533}"
  + ".note{color:#5b6573;font-size:.88rem}.error{background:#fdecec;color:#9b1c1c;padding:.7rem .9rem;border-radius:8px}.ok{background:#e9f7ef;color:#17663a;padding:.7rem .9rem;border-radius:8px}"
  + ".missing{background:#fff4d6;padding:0 .2rem;border-radius:4px}.check{display:flex;gap:.6rem;align-items:flex-start;font-weight:500}.check input{margin-top:.35rem}details{margin-top:1.4rem}";

function page(title: string, content: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${content}</main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
const invalid = () => page("Lien invalide", "<h1>Lien invalide</h1><p>Ce lien de signature n’est pas valide ou n’est plus actif. Contactez l’expéditeur du document.</p>", 404);

function docHtml(text: string) {
  return text.split("\n").map((line) => {
    const l = line.trim();
    if (!l) return "";
    const inline = esc(l).replace(/\[à compléter : ([^\]]+)\]/g, '<span class="missing">[à compléter : $1]</span>');
    if (l.startsWith("# ")) return `<h1>${inline.slice(2)}</h1>`;
    if (l.startsWith("## ")) return `<h2>${inline.slice(3)}</h2>`;
    if (/^[-•] /.test(l)) return `<p>• ${inline.slice(2)}</p>`;
    return `<p>${inline}</p>`;
  }).join("");
}

const paris = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

function render(token: string, req: PublicRequest, flash?: { error?: string; notice?: string }) {
  const head = `<p class="note">${esc(req.agencyName)} · document à l’attention de ${esc(req.signerName)}</p><h1>${esc(req.title)}</h1>`
    + (flash?.error ? `<p class="error" role="alert">${esc(flash.error)}</p>` : "") + (flash?.notice ? `<p class="ok" role="status">${esc(flash.notice)}</p>` : "");
  const action = `/signer/${esc(token)}`;
  if (req.status === "signed") {
    return page(req.title, `${head}<p class="ok">Document signé le ${req.signedAt ? esc(paris(req.signedAt)) : ""}.</p>`
      + `<p><a href="${action}/pdf">Télécharger le document signé (PDF avec certificat)</a></p><p class="note">Empreinte SHA-256 : ${esc(req.documentSha ?? "")}</p><div class="doc">${docHtml(req.text)}</div>`);
  }
  if (req.status !== "sent" || req.expired) {
    const why = req.status === "declined" ? "Vous avez refusé ce document." : req.status === "cancelled" ? "L’expéditeur a annulé ce document." : "Le délai de signature est dépassé.";
    return page(req.title, `${head}<p>${why} Contactez ${esc(req.agencyName)} si besoin.</p>`, 410);
  }
  const signerFields = req.fields.filter((f) => f.by === "signer");
  const inputs = signerFields.map((f) => {
    const type = f.kind === "date" ? "date" : f.kind === "email" ? "email" : "text";
    if (f.kind === "yesno") return `<label for="f_${esc(f.key)}">${esc(f.label)}</label><select id="f_${esc(f.key)}" name="f_${esc(f.key)}" required><option value="">Choisir…</option><option value="oui"${req.values[f.key] === "oui" ? " selected" : ""}>Oui</option><option value="non"${req.values[f.key] === "non" ? " selected" : ""}>Non</option></select>`;
    return `<label for="f_${esc(f.key)}">${esc(f.label)}</label><input id="f_${esc(f.key)}" name="f_${esc(f.key)}" type="${type}" required maxlength="600" value="${esc(req.values[f.key] ?? "")}"${f.kind === "siret" ? ' inputmode="numeric" placeholder="14 chiffres"' : ""}>`;
  }).join("");
  const step1 = `<form method="post" action="${action}"><input type="hidden" name="step" value="fields">`
    + (signerFields.length ? `<h2>1. Vos informations</h2><p class="note">Elles complètent le document. Vérifiez-les : le texte signé sera exactement celui affiché après validation.</p>${inputs}` : `<h2>1. Recevoir le code de signature</h2>`)
    + `<button type="submit">${req.codePending ? "Recevoir un nouveau code" : signerFields.length ? "Valider et recevoir mon code par e-mail" : "Recevoir mon code par e-mail"}</button></form>`;
  const step2 = req.codePending ? `<form method="post" action="${action}"><input type="hidden" name="step" value="sign"><h2>2. Signer</h2>`
    + `<p class="note">Un code à six chiffres a été envoyé à ${esc(req.signerEmail)}.</p>`
    + `<label for="code">Code reçu par e-mail</label><input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required>`
    + `<label for="name">Vos nom et prénom</label><input id="name" name="name" type="text" required maxlength="120" value="${esc(req.signerName)}">`
    + `<label class="check"><input type="checkbox" name="consent" value="on" required><span>J’ai lu l’intégralité du document ci-dessus et je le signe électroniquement. Je reconnais que cette signature m’engage comme une signature manuscrite.</span></label>`
    + `<button type="submit">Signer le document</button></form>` : "";
  const decline = `<details><summary>Refuser de signer</summary><form method="post" action="${action}"><input type="hidden" name="step" value="decline"><label for="reason">Motif (facultatif)</label><textarea id="reason" name="reason" rows="2" maxlength="500"></textarea><button type="submit" class="secondary">Refuser ce document</button></form></details>`;
  return page(req.title, `${head}<div class="doc">${docHtml(req.text)}</div>${step1}${step2}${decline}`);
}

const metaOf = (request: Request) => ({
  ip: (request.headers.get("x-forwarded-for")?.split(",")[0] ?? request.headers.get("x-real-ip") ?? "").trim().slice(0, 64) || null,
  ua: request.headers.get("user-agent")?.slice(0, 400) ?? null,
});

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const id = readSigningToken(token);
  if (!id) return invalid();
  try {
    const req = await openForSigner(id, metaOf(request));
    return req ? render(token, req) : invalid();
  } catch {
    return page("Indisponible", "<h1>Service momentanément indisponible</h1><p>Réessayez dans quelques minutes.</p>", 503);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const id = readSigningToken(token);
  if (!id) return invalid();
  // Formulaire de cette page seulement (même origine).
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return page("Requête refusée", "<h1>Requête refusée</h1>", 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return invalid(); }
  const get = (key: string) => { const v = form.get(key); return typeof v === "string" ? v : null; };
  const meta = metaOf(request);
  try {
    const step = get("step");
    const result = step === "fields" ? await submitSignerFields(id, get, meta)
      : step === "sign" ? await signWithCode(id, { code: get("code"), name: get("name"), consent: get("consent") === "on" }, meta)
      : step === "decline" ? await declineBySigner(id, get("reason"), meta)
      : null;
    if (!result) return invalid();
    if (!result.request) return invalid();
    return result.ok ? render(token, result.request, { notice: result.notice }) : render(token, result.request, { error: result.error });
  } catch {
    return page("Indisponible", "<h1>Service momentanément indisponible</h1><p>Rien n’a été signé. Réessayez dans quelques minutes.</p>", 503);
  }
}
