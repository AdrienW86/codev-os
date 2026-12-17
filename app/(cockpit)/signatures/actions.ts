"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdminWriter } from "@/lib/core/guards";
import { archiveTemplate, cancelRequest, saveDraft, saveSignatureSettings, saveTemplate, sendRequest } from "@/lib/signatures/service";

const field = (data: FormData, name: string) => { const v = data.get(name); return typeof v === "string" ? v : ""; };
type Result = { ok: boolean; message: string; id?: string };

function done(result: Result, extra: Record<string, string> = {}, anchor = ""): never {
  revalidatePath("/signatures");
  redirect(`/signatures?${new URLSearchParams({ ...extra, msg: result.message.slice(0, 300), ok: result.ok ? "1" : "0" })}${anchor}`);
}
async function guarded(run: (actor: Awaited<ReturnType<typeof requireAdminWriter>>) => Promise<Result>): Promise<Result> {
  try { return await run(await requireAdminWriter()); }
  catch { return { ok: false, message: "Action impossible (droits, mode simulation ou service indisponible)." }; }
}

export async function saveSignatureSettingsAction(data: FormData) {
  const result = await guarded((actor) => saveSignatureSettings(actor, Object.fromEntries([...data.entries()].filter(([, v]) => typeof v === "string"))));
  done(result, {}, "#reglages");
}
export async function saveTemplateAction(data: FormData) {
  const id = field(data, "id");
  const result = await guarded((actor) => saveTemplate(actor, { id: id || undefined, title: field(data, "title"), description: field(data, "description"), body: field(data, "body") }));
  done(result, result.ok ? {} : id ? { template: id } : {}, "#modeles");
}
export async function archiveTemplateAction(data: FormData) {
  done(await guarded((actor) => archiveTemplate(actor, field(data, "id"))), {}, "#modeles");
}
export async function saveDraftAction(data: FormData) {
  const id = field(data, "id");
  const result = await guarded((actor) => saveDraft(actor, {
    id: id || undefined, templateRef: field(data, "template_ref"), clientId: field(data, "client_id"), title: field(data, "title"),
    signerName: field(data, "signer_name"), signerEmail: field(data, "signer_email"), message: field(data, "message"), form: (key) => data.get(key),
  }));
  const target = result.id ?? id;
  done(result, target ? { edit: target } : { new: field(data, "template_ref"), client: field(data, "client_id") }, "#document");
}
export async function sendRequestAction(data: FormData) {
  const id = field(data, "id");
  const result = await guarded((actor) => sendRequest(actor, id));
  done(result, result.ok ? {} : { edit: id }, result.ok ? "#documents" : "#document");
}
export async function cancelRequestAction(data: FormData) {
  done(await guarded((actor) => cancelRequest(actor, field(data, "id"))), {}, "#documents");
}
