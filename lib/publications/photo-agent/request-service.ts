import 'server-only';
// Import des images livrées par ChatGPT (voir requests.ts). À chaque passage du planificateur :
// 1. une demande « en cours » abandonnée depuis plus de 3 h redevient « à faire » ;
// 2. chaque image livrée est vérifiée dans le Drive (image, 8 Mo au plus, rangée dans le dossier du client ou un de ses
//    sous-dossiers), relue par l'auto-contrôle visuel de Claude, puis rangée EN ATTENTE de validation (/publications/images).
//    Rien n'est attaché aux publications sans la décision de l'administrateur (ou la validation du lot du mois).
// Une image refusée par l'auto-contrôle passe la demande en « échec » avec les défauts constatés : l'Agent Photo en rédige
// une nouvelle (3 propositions au plus par préparation), défauts à corriger inclus.
import {randomUUID} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {writeAudit} from '@/lib/core/audit';
import {withAiScope} from '@/lib/ai/metered';
import {driveImageReader,type DriveImageReader} from '@/lib/integrations/publications-drive-images';
import {clientVisualBrief} from '@/lib/visual-agent/service';
import {GENERATED_BUCKET,publicationsWithTexts,reviewImage} from './service';
import {CHATGPT_IMAGE_MODEL,MAX_IMPORTS_PER_TICK,deliveredFileProblem,isDriveId,isStaleClaim} from './requests';

const REQUESTS='publication_image_requests';
const IMAGES='publication_generated_images';
const db=()=>getSupabaseServerClient() as unknown as SupabaseClient;
const log=(step:string,code?:string)=>console.error('[image-requests]',{step,...(code?{code}:{})});
const missingTable=(error:unknown)=>{const e=error as {code?:string;message?:string}|null;return e?.code==='42P01'||e?.code==='PGRST205'||/could not find the table|does not exist/i.test(e?.message??'');};

export type ImageRequestsSummary={disabled?:'migration'|'credential';released:number;imported:number;refused:number;failed:number};

type DeliveredRow={id:string;client_id:string;run_id:string;publication_ids:string[];brief:string;drive_folder_id:string;generated_file_id:string|null};

export async function runImageRequestsTick(now=new Date(),reader?:DriveImageReader):Promise<ImageRequestsSummary>{
 const summary:ImageRequestsSummary={released:0,imported:0,refused:0,failed:0};
 const claimed=await db().from(REQUESTS).select('id,claimed_at').eq('status','generating').limit(50);
 if(claimed.error){if(missingTable(claimed.error))return {...summary,disabled:'migration'};throw Error('requests read');}
 for(const row of (claimed.data??[]) as {id:string;claimed_at:string|null}[]){
  if(!isStaleClaim(row.claimed_at,now))continue;
  const r=await db().from(REQUESTS).update({status:'pending',claimed_at:null,updated_at:now.toISOString()}).eq('id',row.id).eq('status','generating').select('id');
  if(!r.error&&r.data?.length)summary.released++;
 }
 const delivered=await db().from(REQUESTS).select('id,client_id,run_id,publication_ids,brief,drive_folder_id,generated_file_id').eq('status','delivered')
  .order('priority',{ascending:false}).order('processed_at',{ascending:true}).limit(MAX_IMPORTS_PER_TICK);
 if(delivered.error)throw Error('delivered read');
 const rows=(delivered.data??[]) as DeliveredRow[];
 if(!rows.length)return summary;
 let drive=reader;
 if(!drive){try{drive=driveImageReader();}catch{return {...summary,disabled:'credential'};}}
 for(const row of rows){
  const outcome=await importDelivered(row,drive,now).catch(()=>{log('import','failed');return 'failed' as const;});
  summary[outcome]++;
 }
 return summary;
}

async function fail(id:string,message:string,now:Date){
 const r=await db().from(REQUESTS).update({status:'failed',error_message:message.slice(0,1000),updated_at:now.toISOString()}).eq('id',id).eq('status','delivered');
 if(r.error)log('fail','not_recorded');
}

async function importDelivered(row:DeliveredRow,drive:DriveImageReader,now:Date):Promise<'imported'|'refused'|'failed'>{
 if(!isDriveId(row.generated_file_id)){await fail(row.id,'Livraison sans identifiant de fichier Drive valide.',now);return 'refused';}
 const meta=await drive.meta(row.generated_file_id);
 const grand=new Map<string,string[]>();
 for(const parent of (meta?.parents??[]).filter(p=>p!==row.drive_folder_id).slice(0,3))grand.set(parent,await drive.parents(parent));
 const problem=deliveredFileProblem(meta,row.drive_folder_id,grand);
 if(problem){await fail(row.id,problem,now);return 'refused';}
 const bytes=await drive.download(row.generated_file_id);
 const mime=meta?.mimeType??'image/png';
 const [{variants},briefed]=await Promise.all([publicationsWithTexts(row.publication_ids),clientVisualBrief(row.client_id,'publication-photo').catch(()=>null)]);
 const texts=variants.map(v=>({platform:v.platform,text:v.text_content.slice(0,1500)}));
 // Même auto-contrôle que pour les images générées par l'API ; contrôle impossible : l'administrateur reste le juge.
 const qa=await withAiScope({agent:'publication-photo',clientId:row.client_id},()=>reviewImage(bytes,briefed?.brief??null,texts));
 if(qa&&!qa.pass){
  await fail(row.id,`Image refusée par l’auto-contrôle de Claude (${qa.score}/100) : ${qa.issues.join(' ; ')||'image peu crédible'}`,now);
  return 'refused';
 }
 const id=randomUUID(),ext=mime==='image/jpeg'?'jpg':mime==='image/webp'?'webp':'png',path=`${row.client_id}/${id}.${ext}`;
 const upload=await db().storage.from(GENERATED_BUCKET).upload(path,bytes,{contentType:mime,upsert:false});
 if(upload.error){log('upload','failed');return 'failed';}
 const inserted=await db().from(IMAGES).insert({id,client_id:row.client_id,run_id:row.run_id,publication_ids:row.publication_ids,status:'pending_review',prompt:row.brief.slice(0,4000),storage_path:path,model:CHATGPT_IMAGE_MODEL,estimated_cost_eur:0});
 if(inserted.error){await db().storage.from(GENERATED_BUCKET).remove([path]);log('insert',inserted.error.code);return 'failed';}
 const done=await db().from(REQUESTS).update({status:'imported',imported_image_id:id,imported_at:now.toISOString(),updated_at:now.toISOString()}).eq('id',row.id).eq('status','delivered');
 if(done.error)log('imported','not_recorded');
 await writeAudit({kind:'system',worker:'photo-agent'},{action:'publication_image.imported',resource_type:'publication_agent_v2_run',resource_id:row.run_id,metadata:{client_id:row.client_id,request_id:row.id,image_id:id,quality_score:qa?.score??null}}).catch(()=>undefined);
 return 'imported';
}
