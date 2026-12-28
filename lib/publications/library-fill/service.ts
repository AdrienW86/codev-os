import 'server-only';
// Photo de la photothèque pour les brouillons restés sans photo (voir model.ts). Passage du planificateur, borné :
// au plus MAX_FILLS_PER_TICK brouillons, au nom de l'administrateur délégué du client (préparation automatique activée),
// seulement si l'agent du projet est actif avec les droits photo confirmés. Même attache que l'Agent Photo : dérivés par
// plateforme dans le stockage privé, nouvelle révision qui les attache, puis soumission « À valider ». Jamais d'approbation.
import {createHash,randomUUID} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {isAuthorizedAdmin} from '@/lib/admin-policy';
import {writeAudit} from '@/lib/core/audit';
import {photoRecordsOf} from '@/lib/photo-records/service';
import {assetOriginal} from '@/lib/whatsapp/originals';
import type {AssetOrigin} from '@/lib/whatsapp/types';
import {IMAGE_BUCKET} from '../editor';
import {adaptImage} from '../media/transform';
import {publicationPlatforms,type PublicationPlatform} from '../types';
import {libraryCandidates,type LibraryAssessment,type LibraryRow,type LibraryUse} from '../agent-v2/library-pool';
import {usesWithDuplicates} from '../editorial-photos';
import {delegatedActor} from '../automation/scheduled';
import {MAX_FILLS_PER_TICK,fillCandidates,pickLibraryPhoto,type FillCandidate,type FillDraftRow} from './model';

const db=()=>getSupabaseServerClient() as unknown as SupabaseClient;
const log=(step:string)=>console.error('[library-fill]',{step});
const isPlatform=(value:unknown):value is PublicationPlatform=>(publicationPlatforms as readonly unknown[]).includes(value);

export type LibraryFillSummary={disabled?:'switch';candidates:number;attached:number;noPhoto:number;skipped:number;failed:number;publications:string[]};
type AssetRow=LibraryRow&{origin:AssetOrigin;drive_file_id:string;drive_folder_id:string;md5:string;drive_missing_at:string|null};
type Pool={assets:Map<string,AssetRow>;candidates:ReturnType<typeof libraryCandidates>};

async function switches(){
 const {data,error}=await db().from('publication_settings').select('emergency_stop,automation_enabled').limit(1).maybeSingle();
 const s=data as {emergency_stop?:boolean;automation_enabled?:boolean}|null;
 return !error&&s&&s.emergency_stop===false&&s.automation_enabled===true;
}

async function draftRows():Promise<FillDraftRow[]>{
 const pubs=await db().from('publications').select('id,client_id,project_id,status,archived_at,creation_origin,current_revision_id,occurrence_id')
  .eq('status','draft').is('archived_at',null).eq('creation_origin','agent').not('occurrence_id','is',null).limit(300);
 if(pubs.error||!pubs.data)throw Error('drafts read');
 const rows=pubs.data as (Omit<FillDraftRow,'scheduled_for'>&{occurrence_id:string})[];
 if(!rows.length)return [];
 const occ=await db().from('publication_channel_occurrences').select('id,scheduled_for').in('id',rows.map(r=>r.occurrence_id));
 if(occ.error||!occ.data)throw Error('occurrences read');
 const at=new Map((occ.data as {id:string;scheduled_for:string}[]).map(o=>[o.id,o.scheduled_for]));
 return rows.map(r=>({...r,scheduled_for:at.get(r.occurrence_id)??null}));
}

async function projectReady(projectId:string,clientId:string):Promise<boolean>{
 const r=await db().from('publication_agent_projects').select('enabled,rights_confirmed').eq('project_id',projectId).eq('client_id',clientId).maybeSingle();
 const c=r.data as {enabled?:boolean;rights_confirmed?:boolean}|null;
 return !r.error&&c?.enabled===true&&c.rights_confirmed===true;
}

// Mêmes règles que les photos proposées à l'Agent Rédacteur : publiables, bon format, réemploi selon le réglage du
// client, jamais une photo exclue par un administrateur ni une photo dont l'original Drive a disparu.
async function libraryPool(clientId:string,now:Date):Promise<Pool>{
 const [assets,assessed,uses,settings,records]=await Promise.all([
  db().from('whatsapp_assets').select('id,library_status,media_kind,mime_type,size,width,height,purged_at,imported_at,claimed_agent_v2_run_id,sha256,origin,drive_file_id,drive_folder_id,md5,drive_missing_at')
   .eq('client_id',clientId).eq('media_kind','image').order('imported_at',{ascending:false}).limit(300),
  db().from('whatsapp_asset_assessments').select('asset_id,verdict,confidential,sensitive,manual_verdict,description,topics,quality,quality_issues,business_relevance,publishability').eq('client_id',clientId),
  db().from('whatsapp_asset_uses').select('asset_id,publication_id,used_at').eq('client_id',clientId),
  db().from('publication_client_settings').select('media_reuse_allowed,media_reuse_after_days').eq('client_id',clientId).maybeSingle(),
  photoRecordsOf(clientId).catch(()=>null)]);
 if(assets.error||!assets.data||assessed.error||uses.error||settings.error||!records)throw Error('library read');
 const rows=(assets.data as AssetRow[]).filter(r=>!r.drive_missing_at&&records.get(r.id)?.status!=='excluded');
 const s=settings.data as {media_reuse_allowed?:boolean;media_reuse_after_days?:number}|null;
 const candidates=libraryCandidates(rows,(assessed.data??[]) as LibraryAssessment[],usesWithDuplicates(rows,(uses.data??[]) as LibraryUse[]),
  {allowed:s?.media_reuse_allowed===true,afterDays:Number(s?.media_reuse_after_days??180)},new Set(),now,300);
 return {assets:new Map(rows.map(r=>[r.id,r])),candidates};
}

type Variant={id:string;platform:string;text_content:string;metadata:unknown};
type Outcome='attached'|'no_photo'|'skipped'|'failed';
async function fillOne(candidate:FillCandidate,actor:string,pool:Pool,taken:Set<string>):Promise<Outcome>{
 const [pub,variants]=await Promise.all([
  db().from('publications').select('id,client_id,project_id,status,archived_at,current_revision_id,target_date,editorial_week,slot,subject').eq('id',candidate.publicationId).maybeSingle(),
  db().from('publication_variants').select('id,platform,text_content,metadata').eq('revision_id',candidate.revisionId)]);
 const p=pub.data as {client_id:string;project_id:string;status:string;archived_at:string|null;current_revision_id:string|null;target_date:string|null;editorial_week:string|null;slot:number|null;subject:string|null}|null;
 if(pub.error||!p||p.status!=='draft'||p.archived_at||p.current_revision_id!==candidate.revisionId||variants.error||!variants.data?.length)return 'skipped';
 const own=(variants.data as Variant[]).filter(v=>isPlatform(v.platform));
 if(own.length!==variants.data.length)return 'skipped';
 // Un brouillon qui porte déjà une photo (même sur un seul canal) est laissé à l'administrateur.
 const links=await db().from('publication_variant_assets').select('variant_id').in('variant_id',own.map(v=>v.id));
 if(links.error||!links.data)return 'failed';
 if(links.data.length)return 'skipped';
 const revision=await db().from('publication_revisions').select('internal_title,angle,source_content').eq('id',candidate.revisionId).maybeSingle();
 const rev=revision.data as {internal_title:string|null;angle:string|null;source_content:string|null}|null;
 if(revision.error||!rev)return 'failed';
 const photo=pickLibraryPhoto(pool.candidates,[p.subject??'',...own.map(v=>v.text_content)].join(' '),taken);
 const asset=photo?pool.assets.get(photo.id):undefined;
 if(!photo||!asset)return 'no_photo';
 taken.add(asset.id);
 let original:Uint8Array;
 try{original=await assetOriginal({origin:asset.origin,drive_file_id:asset.drive_file_id,drive_folder_id:asset.drive_folder_id,md5:asset.md5,media_kind:'image'});}
 catch{log('original');return 'failed';}
 const written:string[]=[],ids=new Map<string,string>();
 const cleanup=async()=>{if(written.length)await db().storage.from(IMAGE_BUCKET).remove(written).catch(()=>undefined);};
 const day=new Date().toISOString().slice(0,10);
 try{
  for(const v of own){
   const d=await adaptImage(original,v.platform as PublicationPlatform),assetId=randomUUID(),path=`${candidate.clientId}/${candidate.publicationId}/${assetId}`;
   const up=await db().storage.from(IMAGE_BUCKET).upload(path,d.bytes,{contentType:d.mime_type,upsert:false});
   if(up.error)throw Error('upload');
   written.push(path);
   const reg=await db().rpc('publication_register_image',{p_publication_id:candidate.publicationId,p_revision_id:candidate.revisionId,p_asset_id:assetId,p_path:path,
    p_hash:createHash('sha256').update(d.bytes).digest('hex'),p_mime:d.mime_type,
    p_provenance:`Photothèque du client (${asset.origin==='drive'?'dossier Drive':asset.origin==='whatsapp_export'?'export WhatsApp':'WhatsApp'}), rattachée automatiquement le ${day} au brouillon resté sans photo.`,p_actor_id:actor});
   if(reg.error)throw Error('register');
   ids.set(v.platform,assetId);
  }
 }catch{await cleanup();log('derivatives');return 'failed';}
 const saved=await db().rpc('publication_save_draft',{p_publication_id:candidate.publicationId,p_expected_revision_id:candidate.revisionId,p_client_id:candidate.clientId,p_project_id:p.project_id,
  p_title:rev.internal_title,p_angle:rev.angle,p_source:rev.source_content,p_target_date:p.target_date,p_week:p.editorial_week,p_slot:p.slot,
  p_variants:own.map(v=>({platform:v.platform,text_content:v.text_content,asset_ids:[ids.get(v.platform)],metadata:v.metadata??{}})),p_actor_id:actor});
 if(saved.error){await cleanup();log('save');return 'failed';}
 const current=await db().from('publications').select('current_revision_id').eq('id',candidate.publicationId).maybeSingle();
 const revisionId=(current.data as {current_revision_id?:string|null}|null)?.current_revision_id;
 if(current.error||!revisionId)return 'failed';
 // Historique d'utilisation de la photothèque (réemploi, mémoire visuelle) puis statut « utilisée », comme l'Agent Rédacteur.
 const used=await db().from('whatsapp_asset_uses').insert(own.map(v=>({asset_id:asset.id,client_id:candidate.clientId,publication_id:candidate.publicationId,platform:v.platform,publication_asset_id:ids.get(v.platform),used_by:actor})));
 if(used.error)log('uses');
 if(asset.library_status==='validated')await db().from('whatsapp_assets').update({library_status:'used',status_changed_at:new Date().toISOString(),status_changed_by:actor}).eq('id',asset.id).eq('client_id',candidate.clientId).eq('library_status','validated');
 const submitted=await db().rpc('publication_submit_manual',{p_publication_id:candidate.publicationId,p_revision_id:revisionId,p_actor_id:actor});
 if(submitted.error){log('submit');return 'failed';}
 await writeAudit({kind:'system',worker:'library-fill'},{action:'publication.library_photo_attached',resource_type:'publication',resource_id:candidate.publicationId,
  metadata:{client_id:candidate.clientId,asset_id:asset.id,revision_id:revisionId,delegated_actor:actor,scheduled_for:candidate.scheduledFor}}).catch(()=>log('audit'));
 return 'attached';
}

/** Passage du planificateur : brouillons de l'agent sans photo → photo libre de la photothèque, puis « À valider ». */
export async function fillDraftsFromLibrary(now=new Date(),options:{budgetMs?:number;isAdmin?:(userId:string)=>boolean}={}):Promise<LibraryFillSummary>{
 const summary:LibraryFillSummary={candidates:0,attached:0,noPhoto:0,skipped:0,failed:0,publications:[]};
 if(!await switches())return {...summary,disabled:'switch'};
 const isAdmin=options.isAdmin??(userId=>isAuthorizedAdmin(userId));
 const stopAt=Date.now()+(options.budgetMs??50_000);
 // Seuls les brouillons sans aucun média comptent ; ceux qui en ont un sont écartés dans fillOne (lecture par brouillon).
 const all=fillCandidates(await draftRows(),now);
 summary.candidates=all.length;
 const actors=new Map<string,string|null>(),ready=new Map<string,boolean>(),pools=new Map<string,Pool|null>(),taken=new Set<string>();
 let tried=0;
 for(const c of all){
  if(tried>=MAX_FILLS_PER_TICK||Date.now()>stopAt)break;
  if(!actors.has(c.clientId))actors.set(c.clientId,await delegatedActor(c.clientId,isAdmin).catch(()=>null));
  const actor=actors.get(c.clientId);
  if(!actor){summary.skipped++;continue;}
  if(!ready.has(c.projectId))ready.set(c.projectId,await projectReady(c.projectId,c.clientId).catch(()=>false));
  if(!ready.get(c.projectId)){summary.skipped++;continue;}
  if(!pools.has(c.clientId))pools.set(c.clientId,await libraryPool(c.clientId,now).catch(()=>{log('pool');return null;}));
  const pool=pools.get(c.clientId);
  if(!pool){summary.failed++;continue;}
  // Photothèque vide pour ce client : inutile de relire ses autres brouillons dans ce passage.
  if(!pool.candidates.some(p=>!taken.has(p.id))){summary.noPhoto++;continue;}
  tried++;
  const outcome=await fillOne(c,actor,pool,taken).catch(()=>'failed' as const);
  if(outcome==='attached'){summary.attached++;summary.publications.push(c.publicationId);}
  else if(outcome==='no_photo')summary.noPhoto++;else summary[outcome]++;
 }
 return summary;
}
