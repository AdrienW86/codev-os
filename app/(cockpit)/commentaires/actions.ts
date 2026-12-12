"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdminWriter } from "@/lib/core/guards";
import { publishCommentReply, redraftComment, saveCommentDraft, saveSocialReplySettings, skipComment } from "@/lib/social-replies/service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const field = (data: FormData, name: string) => { const v = data.get(name); return typeof v === "string" ? v : ""; };

function done(clientId: string, result: { ok: boolean; message: string }, anchor = ""): never {
  revalidatePath("/commentaires");
  redirect(`/commentaires?${new URLSearchParams({ client: clientId, msg: result.message.slice(0, 300), ok: result.ok ? "1" : "0" })}${anchor}`);
}

async function guarded(data: FormData, run: (actor: Awaited<ReturnType<typeof requireAdminWriter>>, clientId: string) => Promise<{ ok: boolean; message: string }>, anchor = ""): Promise<never> {
  const clientId = field(data, "client_id");
  if (!UUID.test(clientId)) redirect("/commentaires");
  let result: { ok: boolean; message: string };
  try { result = await run(await requireAdminWriter(), clientId); }
  catch { result = { ok: false, message: "Action impossible (droits, mode simulation ou service indisponible)." }; }
  done(clientId, result, anchor);
}

export async function publishCommentReplyAction(data: FormData) {
  await guarded(data, (actor, clientId) => publishCommentReply(actor, clientId, field(data, "id"), field(data, "reply").slice(0, 1000)));
}
export async function saveCommentDraftAction(data: FormData) {
  await guarded(data, (actor, clientId) => saveCommentDraft(actor, clientId, field(data, "id"), field(data, "reply").slice(0, 1000)));
}
export async function skipCommentAction(data: FormData) {
  await guarded(data, (actor, clientId) => skipComment(actor, clientId, field(data, "id")));
}
export async function redraftCommentAction(data: FormData) {
  await guarded(data, (actor, clientId) => redraftComment(actor, clientId, field(data, "id")));
}
export async function saveSocialReplySettingsAction(data: FormData) {
  await guarded(data, (actor, clientId) => saveSocialReplySettings(actor, clientId, data), "#reglages");
}
