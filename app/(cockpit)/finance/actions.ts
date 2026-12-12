"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { requireAdminWriter, SimulationWriteBlocked } from "@/lib/core/guards";
import { syncQontoInvoices, qontoErrorLabel } from "@/lib/finance/qonto";
import { QontoBillingError, createQontoDraft, deleteDraft, retryDraft, validateAndSend } from "@/lib/finance/qonto-billing";
import { cents, enumValue, field, financeFrequencies, financeStatuses, financeUnits, financeUUID, isoDay, quantity, textRequired, FinanceInputError } from "@/lib/finance/validation";

const done = (notice: string, client = ""): never => {
  redirect("/finance?notice="+encodeURIComponent(notice)+(client ? "&client="+encodeURIComponent(client):""));
};
const readActor = async () => {
  try { return await requireAdminWriter(); }
  catch (error) { if (error instanceof SimulationWriteBlocked) done("simulation"); throw error; }
};
const errNotice = (error: unknown) => error instanceof FinanceInputError ? error.message : "Enregistrement impossible. Vérifiez la migration et réessayez.";
const cleanName = (text: string) => textRequired(text, "Intitulé");
const validateRef = (min: number | null,max: number | null) => {
  if (max!==null && (min===null || max<min)) throw new FinanceInputError("La borne maximale doit dépasser la borne minimale.");
};
const uuidOrEmpty = (x: string) => {
  if (x && !financeUUID.test(x)) throw new FinanceInputError("Identifiant invalide.");
  return x;
};

export async function saveFinanceCatalog(form: FormData): Promise<void> {
  const actor = await readActor();
  let notice = "prestation-ok";
  try {
    const id = uuidOrEmpty(field(form,"id",40));
    const category_code = textRequired(field(form,"category_code",49),"Famille");
    const name = cleanName(field(form,"name",160));
    const description = field(form,"description",3000);
    const billing_unit = enumValue(field(form,"billing_unit",30),financeUnits,"Unité");
    const billing_frequency = enumValue(field(form,"billing_frequency",20),financeFrequencies,"Fréquence");
    const reference_min_cents = cents(field(form,"reference_min",30));
    const reference_max_cents = cents(field(form,"reference_max",30));
    const default_price_cents = cents(field(form,"default_price",30));
    validateRef(reference_min_cents,reference_max_cents);
    const db = getSupabaseServerClient();
    const common = {category_code,name,description,billing_unit,billing_frequency,reference_min_cents,reference_max_cents,default_price_cents,updated_by:actor.userId};
    if (id) {
      const {data,error}=await db.from("finance_catalog_items").update(common).eq("id",id).select("id").maybeSingle();
      if (error||!data) throw new Error("catalog update");
    } else {
      const code="custom-"+randomUUID().replace(/-/g,"").slice(0,20);
      const {error}=await db.from("finance_catalog_items").insert({...common,code,source:"personnalise"});
      if (error) throw new Error("catalog insert");
    }
    revalidatePath("/finance");
  } catch (error) { console.error("[finance] catalogue : opération refusée"); notice=errNotice(error); }
  done(notice);
}

export async function changeFinanceCatalogArchive(form: FormData): Promise<void> {
  const actor=await readActor();
  let notice="archivage-ok";
  try {
    const id=uuidOrEmpty(field(form,"id",40));
    if (!id) throw new FinanceInputError("Prestation non identifiée.");
    const operation=enumValue(field(form,"operation",20),["archive","restore"] as const,"Opération");
    const db=getSupabaseServerClient();
    const {data,error}=await db.from("finance_catalog_items")
      .update({archived_at:operation==="archive"?new Date().toISOString():null,updated_by:actor.userId})
      .eq("id",id).select("id").maybeSingle();
    if (error||!data) throw new Error("archive");
    revalidatePath("/finance");
  } catch(error){console.error("[finance] archivage refusé");notice=errNotice(error);}
  done(notice);
}

export async function saveFinanceContract(form: FormData): Promise<void> {
  const actor=await readActor();
  let notice="contrat-ok",clientId="";
  try {
    const id=uuidOrEmpty(field(form,"id",40));
    clientId=uuidOrEmpty(field(form,"client_id",40));
    if (!clientId) throw new FinanceInputError("Client obligatoire.");
    const db=getSupabaseServerClient();
    const {data:client,error:clientError}=await db.from("clients").select("id").eq("id",clientId).maybeSingle();
    if (clientError||!client) throw new FinanceInputError("Client introuvable.");
    const unit_price_cents = cents(field(form,"unit_price",30),true)!;
    const qty = quantity(field(form,"quantity",30));
    const starts_on = isoDay(field(form,"starts_on",10),true)!;
    const ends_on = isoDay(field(form,"ends_on",10),false);
    if (ends_on && ends_on < starts_on) throw new FinanceInputError("Fin antérieure au début.");
    const billing_frequency = enumValue(field(form,"billing_frequency",20),financeFrequencies,"Fréquence");
    const status = enumValue(field(form,"status",20),financeStatuses,"Statut");
    const reference=field(form,"reference",160)||null;
    const notes=field(form,"notes",3000)||null;
    let catalog_item_id: string|null=null,name="",description="",billing_unit="";
    if (id) {
      // Ne jamais recharger le libellé du catalogue pour un contrat existant : snapshot contractuel immuable par défaut.
      const {data:original,error}=await db.from("finance_client_contracts").select("*").eq("id",id).eq("client_id",clientId).maybeSingle();
      if (error||!original) throw new FinanceInputError("Contrat introuvable pour ce client.");
      catalog_item_id=original.catalog_item_id;
      name=catalog_item_id?original.name:cleanName(field(form,"name",160));
      description=catalog_item_id?original.description:field(form,"description",3000);
      billing_unit=catalog_item_id?original.billing_unit:enumValue(field(form,"billing_unit",30),financeUnits,"Unité");
    } else {
      const requestedCatalog=uuidOrEmpty(field(form,"catalog_item_id",40));
      if (requestedCatalog) {
        const {data:item,error}=await db.from("finance_catalog_items").select("*").eq("id",requestedCatalog).is("archived_at",null).maybeSingle();
        if (error||!item) throw new FinanceInputError("Prestation du catalogue introuvable ou archivée.");
        catalog_item_id=item.id;name=item.name;description=item.description;billing_unit=item.billing_unit;
      } else {
        name=cleanName(field(form,"name",160));
        description=field(form,"description",3000);
        billing_unit=enumValue(field(form,"billing_unit",30),financeUnits,"Unité");
      }
    }
    const values={name,description,billing_unit,billing_frequency,unit_price_cents,quantity:qty,starts_on,ends_on,status,reference,notes,updated_by:actor.userId};
    if (id) {
      const {data,error}=await db.from("finance_client_contracts").update(values).eq("id",id).eq("client_id",clientId).select("id").maybeSingle();
      if (error||!data) throw new Error("contract update");
    } else {
      const {error}=await db.from("finance_client_contracts").insert({...values,client_id:clientId,catalog_item_id});
      if (error) throw new Error("contract insert");
    }
    revalidatePath("/finance");revalidatePath("/clients/"+clientId);
  } catch(error){console.error("[finance] contrat : opération refusée");notice=errNotice(error);}
  done(notice,clientId);
}

// Paiements Qonto (étape 2) : synchro manuelle immédiate (lecture seule côté Qonto) et rapprochement d'un client Qonto.
export async function syncQontoNow(): Promise<void> {
  await readActor();
  let notice="qonto-ok";
  try {
    const result=await syncQontoInvoices(new Date(),{force:true});
    if ("disabled" in result) notice="qonto-non-configure";
    else if ("error" in result && result.error) notice=qontoErrorLabel(result.error)??"Synchro Qonto impossible.";
    revalidatePath("/finance");revalidatePath("/audit");
  } catch { console.error("[finance] synchro Qonto refusée"); notice="Synchro Qonto impossible. Vérifiez la migration finance_qonto_payments."; }
  done(notice);
}

export async function linkQontoClient(form: FormData): Promise<void> {
  const actor=await readActor();
  let notice="qonto-lien-ok";
  try {
    const qontoClientId=textRequired(field(form,"qonto_client_id",100),"Client Qonto",1);
    const choice=field(form,"client_id",40);
    const db=getSupabaseServerClient();
    const {data:link,error}=await db.from("finance_qonto_client_links").select("qonto_client_id,qonto_client_name").eq("qonto_client_id",qontoClientId).maybeSingle();
    if (error||!link) throw new FinanceInputError("Client Qonto inconnu : lancez d'abord une synchro.");
    if (choice==="auto") {
      // Retour au rapprochement automatique : recalculé à la prochaine synchro.
      const r=await db.from("finance_qonto_client_links").update({source:"auto",client_id:null,updated_by:actor.userId}).eq("qonto_client_id",qontoClientId);
      if (r.error) throw new Error("link");
    } else {
      const clientId=choice==="none"?null:uuidOrEmpty(choice);
      if (choice!=="none"&&!clientId) throw new FinanceInputError("Choisissez un client.");
      if (clientId) {
        const {data:client,error:clientError}=await db.from("clients").select("id").eq("id",clientId).maybeSingle();
        if (clientError||!client) throw new FinanceInputError("Client introuvable.");
      }
      const r=await db.from("finance_qonto_client_links").update({source:"manual",client_id:clientId,updated_by:actor.userId}).eq("qonto_client_id",qontoClientId);
      if (r.error) throw new Error("link");
    }
    revalidatePath("/finance");revalidatePath("/audit");
  } catch(error){console.error("[finance] rapprochement Qonto refusé");notice=errNotice(error);}
  done(notice);
}

// Devis et factures Qonto (étape 3) : brouillons créés par CODE-V OS, validés et envoyés d'un clic par l'administrateur.
const billingNotice = (error: unknown) => error instanceof QontoBillingError || error instanceof FinanceInputError ? error.message : "Opération impossible. Vérifiez la migration finance_qonto_documents.";

export async function saveBillingSettings(form: FormData): Promise<void> {
  const actor=await readActor();
  let notice="facturation-reglages-ok";
  try {
    const vatPercent=field(form,"vat_percent",6).replace(",",".");
    if (!/^(0|[1-9]\d?)(\.\d{1,2})?$/.test(vatPercent) || Number(vatPercent)>100) throw new FinanceInputError("Taux de TVA invalide (0 à 100).");
    const vat_rate=String(Math.round(Number(vatPercent)*100)/10000);
    const payment_days=Number(field(form,"payment_days",3)), quote_validity_days=Number(field(form,"quote_validity_days",3));
    if (!Number.isInteger(payment_days)||payment_days<0||payment_days>120) throw new FinanceInputError("Délai de paiement invalide (0 à 120 jours).");
    if (!Number.isInteger(quote_validity_days)||quote_validity_days<1||quote_validity_days>365) throw new FinanceInputError("Validité du devis invalide (1 à 365 jours).");
    const values={ id:1, writes_enabled:field(form,"writes_enabled",5)==="on", monthly_drafts:field(form,"monthly_drafts",5)==="on", vat_rate,
      vat_exemption_reason:field(form,"vat_exemption_reason",300)||null, terms_and_conditions:textRequired(field(form,"terms_and_conditions",3000),"Conditions de paiement",3),
      payment_days, quote_validity_days, updated_by:actor.userId, updated_at:new Date().toISOString() };
    const r=await getSupabaseServerClient().from("finance_qonto_settings").upsert(values);
    if (r.error) throw new Error("settings");
    revalidatePath("/finance");
  } catch(error){console.error("[finance] réglages facturation refusés");notice=billingNotice(error);}
  done(notice);
}

export async function createBillingDraft(form: FormData): Promise<void> {
  const actor=await readActor();
  let notice="facturation-brouillon-ok",clientId="";
  try {
    clientId=uuidOrEmpty(field(form,"client_id",40));
    if (!clientId) throw new FinanceInputError("Client obligatoire.");
    const kind=enumValue(field(form,"kind",10),["quote","invoice"] as const,"Type de document");
    const ids=form.getAll("contract_id").map(String).filter((x)=>financeUUID.test(x)).slice(0,50);
    const lines:{title:string;description:string;quantity:number;unit_price_cents:number}[]=[];
    if (ids.length) {
      const {data,error}=await getSupabaseServerClient().from("finance_client_contracts").select("*").eq("client_id",clientId).in("id",ids);
      if (error) throw new Error("contracts");
      for (const c of data??[]) lines.push({title:c.name,description:c.description,quantity:Number(c.quantity),unit_price_cents:c.unit_price_cents});
    }
    const customTitle=field(form,"line_title",120);
    if (customTitle) lines.push({title:textRequired(customTitle,"Intitulé de ligne"),description:field(form,"line_description",2000),quantity:quantity(field(form,"line_quantity",30)||"1"),unit_price_cents:cents(field(form,"line_price",30),true)!});
    if (!lines.length) throw new FinanceInputError("Cochez au moins une prestation ou saisissez une ligne.");
    const title=field(form,"title",200)||(kind==="quote"?"Devis":"Facture");
    await createQontoDraft({kind,clientId,lines,title,actor:actor.userId});
    revalidatePath("/finance");revalidatePath("/audit");
  } catch(error){console.error("[finance] brouillon Qonto refusé");notice=billingNotice(error);}
  done(notice,clientId);
}

async function billingDocAction(form: FormData, work: (id: string, actor: string) => Promise<unknown>, okNotice: string): Promise<void> {
  const actor=await readActor();
  let notice=okNotice,clientId="";
  try {
    const id=uuidOrEmpty(field(form,"id",40));
    clientId=uuidOrEmpty(field(form,"client_id",40));
    if (!id) throw new FinanceInputError("Document non identifié.");
    await work(id,actor.userId);
    revalidatePath("/finance");revalidatePath("/audit");
  } catch(error){console.error("[finance] action Qonto refusée");notice=billingNotice(error);}
  done(notice,clientId);
}
export async function validateBillingDoc(form: FormData): Promise<void> { await billingDocAction(form,(id)=>validateAndSend(id),"facturation-envoye-ok"); }
export async function deleteBillingDoc(form: FormData): Promise<void> { await billingDocAction(form,(id)=>deleteDraft(id),"facturation-supprime-ok"); }
export async function retryBillingDoc(form: FormData): Promise<void> { await billingDocAction(form,(id,actor)=>retryDraft(id,actor),"facturation-brouillon-ok"); }
