import 'server-only';
import {requireAdmin} from '@/lib/require-admin';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {isPublicationUuid} from '../validation';
import {clientMemoryFor} from '@/lib/client-memory/service';
import {photoRecordsOf} from '@/lib/photo-records/service';
import {readRegister} from '@/lib/editorial-register/service';
import {registerBrief,type RegisterEntry} from '@/lib/editorial-register/model';
import {confirmedJobText,type PhotoRecord} from '@/lib/photo-records/model';
import type {AgentMediaCandidate,AgentV2GeneratorInput,OpenOccurrenceCandidate,PreviousPublication} from './contract';
import {libraryCandidates,type LibraryAssessment,type LibraryRow,type LibraryUse} from './library-pool';
import type {PublicationPlatform} from '../types';
import {buildEditorialHistory,proposedPublication,type HistoryPublicationRow,type HistoryVariantRow} from '../editorial-memory';
import {buildEditorialPlan} from '../editorial-plan';
import {photoServices,usesWithDuplicates} from '../editorial-photos';
import {latestStrategy} from '@/lib/competitor-strategy/service';
import {contentTargets} from '@/lib/competitor-strategy/model';

// Agent Publications v2 — context of one preparation (Lot 4.3 P7). Only facts actually stored; an absent value
// stays null/empty (never a fictitious default). Every critical read fails closed. Each table is read once.
// Socle lots 4-5 : les 3 dernières publications (sujets, textes, photo), le profil média du client et sa photothèque
// (photos publiables, réemploi selon le réglage du client) complètent le contexte. Jamais de légende WhatsApp.
// PR #42 : historique éditorial du client (30 idées : sujets, prestations, styles d'accroche et de CTA, photos, dates,
// plateformes) et plan déterministe (rotation des prestations, styles à varier, lieux autorisés), construits à partir
// des mêmes lectures ; les doublons exacts (SHA-256) d'une photo utilisée héritent de ses usages.
export class AgentV2ContextError extends Error{constructor(readonly code:'context_unavailable'|'agent_disabled'){super(code);}}
const descriptions:Record<string,string>={roof:'Surface de toiture visible.',pests:'Insecte ou nuisible visible.',paint:'Surface peinte ou matériel de peinture visible.',
 facade:'Surface de façade visible.',digital:'Élément numérique visible : écran, ordinateur ou interface.'};
type Analysis={scene?:unknown;usable?:unknown};

export async function buildAgentV2Context(projectId:string,occurrences:readonly OpenOccurrenceCandidate[],now=new Date()):Promise<{input:AgentV2GeneratorInput;clientId:string}>{
 await requireAdmin();return loadAgentV2Context(projectId,occurrences,now);
}
// Sans session : planificateur authentifié par CRON_SECRET (socle lot 6) ; les appelants ont vérifié leur accès.
export async function loadAgentV2Context(projectId:string,occurrences:readonly OpenOccurrenceCandidate[],now=new Date()):Promise<{input:AgentV2GeneratorInput;clientId:string}>{
 if(!isPublicationUuid(projectId)||!occurrences.length||occurrences.some(o=>o.projectId!==projectId))throw new AgentV2ContextError('context_unavailable');
 const db=getSupabaseServerClient();
 const project=await db.from('projects').select('id,client_id,name').eq('id',projectId).maybeSingle();
 if(project.error||!project.data)throw new AgentV2ContextError('context_unavailable');
 const clientId=project.data.client_id;
 const [client,config,channels,settings,recent,profile,library,assessed,libraryUses,memory,photoRecords,register,strategy]=await Promise.all([
  db.from('clients').select('name,activity,geographic_area').eq('id',clientId).maybeSingle(),
  db.from('publication_agent_projects').select('enabled,rights_confirmed,verified_services,editorial_rules,drive_folder_id').eq('project_id',projectId).eq('client_id',clientId).maybeSingle(),
  db.from('publication_project_channels').select('platform,enabled,editorial_rules').eq('project_id',projectId).eq('client_id',clientId),
  db.from('publication_client_settings').select('editorial_brief,media_reuse_allowed,media_reuse_after_days').eq('client_id',clientId).maybeSingle(),
  db.from('publications').select('id,subject,current_revision_id,status,archived_at,platform,created_at').eq('client_id',clientId).order('created_at',{ascending:false}).limit(50),
  db.from('client_media_profiles').select('services,priority_topics,communication_guidelines').eq('client_id',clientId).maybeSingle(),
  db.from('whatsapp_assets').select('id,library_status,media_kind,mime_type,size,width,height,purged_at,imported_at,claimed_agent_v2_run_id,sha256').eq('client_id',clientId).eq('media_kind','image').order('imported_at',{ascending:false}).limit(300),
  db.from('whatsapp_asset_assessments').select('asset_id,verdict,confidential,sensitive,manual_verdict,description,topics,quality,quality_issues,business_relevance,publishability').eq('client_id',clientId),
  db.from('whatsapp_asset_uses').select('asset_id,publication_id,used_at').eq('client_id',clientId),
  clientMemoryFor(clientId,'publications'),
  // Fiches photo (lot 2) : facultatives ; illisibles, aucune photo n'est exclue ni confirmée (contexte d'avant).
  photoRecordsOf(clientId).catch(()=>new Map<string,PhotoRecord>()),
  // Registre éditorial (lot 3) : sujets des autres canaux (blog, newsletter, réservations) ; illisible, contexte d'avant.
  readRegister(clientId).catch(()=>[] as RegisterEntry[]),
  // Plan d'attaque (Agent Stratège concurrence) : facultatif ; absent ou illisible, aucune commune ciblée (contexte d'avant).
  latestStrategy(clientId).catch(()=>null)]);
 if(client.error||!client.data||config.error||channels.error||!channels.data||settings.error||recent.error||!recent.data||profile.error||library.error||assessed.error||libraryUses.error)throw new AgentV2ContextError('context_unavailable');
 if(!config.data?.enabled||!config.data.rights_confirmed)throw new AgentV2ContextError('agent_disabled');
 const otherChannels=registerBrief(register.filter(e=>e.channel!=='social'),new Date(),20);
 const strings=(v:unknown)=>Array.isArray(v)?v.filter((s):s is string=>typeof s==='string'&&s.trim()!=='').map(s=>s.trim()):[];
 const services=[...new Set([...strings(config.data.verified_services),...strings(profile.data?.services)])];
 // Les 3 dernières idées (sujets distincts) du CLIENT, tous projets confondus (même photothèque, même audience) :
 // seules les publications réellement proposées comptent — jamais une refusée, ni un brouillon archivé (une
 // publication approuvée puis archivée reste comptée). Leurs publications, textes de la révision courante et photo.
 const proposedRows=(recent.data as HistoryPublicationRow[]).filter(proposedPublication),rows=proposedRows.slice(0,20);
 const lastSubjects=[...new Set(rows.map(p=>p.subject?.trim()).filter((s):s is string=>Boolean(s)))].slice(0,3);
 const lastRows=rows.filter(p=>p.subject&&lastSubjects.includes(p.subject.trim()));
 // Variantes de la révision courante des 30 dernières publications proposées (historique éditorial), lues une fois.
 const historyRows=proposedRows.slice(0,30),revisionIds=historyRows.flatMap(p=>p.current_revision_id?[p.current_revision_id]:[]);
 const [media,uses,variants]=await Promise.all([
  db.from('publication_drive_media').select('id,analysis,claimed_run_id,claimed_agent_v2_run_id,file_hash').eq('client_id',clientId).eq('drive_folder_id',config.data.drive_folder_id).limit(200),
  db.from('publication_media_uses').select('media_id,publication_id').eq('client_id',clientId),
  revisionIds.length?db.from('publication_variants').select('publication_id,revision_id,platform,text_content,metadata').eq('client_id',clientId).in('revision_id',revisionIds):Promise.resolve({data:[],error:null})]);
 if(media.error||!media.data||uses.error||!uses.data||variants.error)throw new AgentV2ContextError('context_unavailable');
 const assetRows=(library.data??[]) as LibraryRow[],libUsesRaw=(libraryUses.data??[]) as LibraryUse[];
 // Mémoire visuelle : une photo du catalogue dont l'empreinte est celle d'une photo déjà publiée de la photothèque
 // (et inversement) est considérée comme utilisée.
 const usedLibraryHashes=new Set(assetRows.filter(r=>r.sha256&&libUsesRaw.some(u=>u.asset_id===r.id)).map(r=>r.sha256 as string));
 const used=new Set([...uses.data.map(u=>u.media_id),...media.data.filter(m=>m.file_hash&&usedLibraryHashes.has(m.file_hash)).map(m=>m.id)]);
 const usedCatalogHashes=new Set(media.data.filter(m=>m.file_hash&&uses.data.some(u=>u.media_id===m.id)).map(m=>m.file_hash as string));
 const catalog:AgentMediaCandidate[]=media.data.flatMap(m=>{const a=(m.analysis??null) as Analysis|null;const scene=typeof a?.scene==='string'?a.scene:null;
  if(!scene||a?.usable!==true||!(scene in descriptions))return [];return [{id:m.id,categories:[scene],description:descriptions[scene],used:used.has(m.id)||(m.claimed_run_id??null)!==null||(m.claimed_agent_v2_run_id??null)!==null,source:'catalog' as const}];});
 const recentIds=new Set(lastRows.map(p=>p.id));
 const assessments=(assessed.data??[]) as LibraryAssessment[],libUses=libUsesRaw;
 // Doublons exacts : les usages d'une photo valent pour ses copies ; une copie d'une photo publiée via le catalogue
 // n'est jamais reproposée (règle « jamais réutilisée » du catalogue).
 const expandedUses=usesWithDuplicates(assetRows,libUses,usedCatalogHashes,assetId=>({asset_id:assetId,publication_id:'',used_at:now.toISOString()}));
 // Photo exclue par un administrateur : jamais proposée ; chantier confirmé : énoncé citable joint à la photo.
 const pool=libraryCandidates(assetRows.filter(r=>photoRecords.get(r.id)?.status!=='excluded'),assessments,expandedUses,
  {allowed:settings.data?.media_reuse_allowed===true,afterDays:Number(settings.data?.media_reuse_after_days??180)},recentIds,now)
  .map(m=>{const job=confirmedJobText(photoRecords.get(m.id)??null);return job?{...m,confirmedJob:job}:m;});
 // Photo de chaque publication récente : description du catalogue ou de l'évaluation (jamais un nom de fichier).
 const describe=(publicationId:string)=>{const c=uses.data.find(u=>u.publication_id===publicationId);if(c)return catalog.find(m=>m.id===c.media_id)?.description??null;
  const l=libUses.find(u=>u.publication_id===publicationId);return l?assessments.find(a=>a.asset_id===l.asset_id)?.description||null:null;};
 const texts=(variants.data??[]) as HistoryVariantRow[];
 const previousPublications:PreviousPublication[]=lastSubjects.map(subject=>{const pubs=lastRows.filter(p=>p.subject?.trim()===subject);
  return {subject,texts:pubs.flatMap(p=>texts.filter(t=>t.publication_id===p.id&&t.revision_id===p.current_revision_id).map(t=>({platform:t.platform,text:t.text_content.slice(0,600)}))),
   media:pubs.map(p=>describe(p.id)).find(Boolean)??null};});
 const enabled=(channels.data as {platform:PublicationPlatform;enabled:boolean;editorial_rules:string|null}[]).filter(c=>c.enabled);
 // Prestations illustrées par chaque photo (d'après sa description, contexte non fiable) : choix et contrôle photo / sujet.
 const candidates=[...catalog,...pool].map(m=>{const s=photoServices(m,services);return s.length?{...m,services:s}:m;});
 const history=buildEditorialHistory({publications:historyRows,variants:texts,libraryUses:libUses,catalogUses:uses.data,services});
 const zone=client.data.geographic_area?.trim()||null,priorityTopics=strings(profile.data?.priority_topics).slice(0,30);
 // Communes à conquérir : vraies communes de la carte Google Maps du client, plan de moins de 21 jours, 3 au plus.
 const localTargets=contentTargets(strategy?.report??null,now).map(t=>({place:t.commune,keyword:t.keyword,status:t.status}));
 const plan=buildEditorialPlan({history,services,media:candidates,priorityTopics,zone,now,clientName:client.data.name,localTargets});
 return {clientId,input:{clientId,client:{name:client.data.name,activity:client.data.activity?.trim()||null,zone},project:{name:project.data.name},services,
  rules:[config.data.editorial_rules,settings.data?.editorial_brief??'',profile.data?.communication_guidelines??''].map(r=>r.trim()).filter(Boolean).join('\n').slice(0,8000),
  channelRules:enabled.flatMap(c=>c.editorial_rules?.trim()?[{platform:c.platform,rules:c.editorial_rules.trim()}]:[]),
  occurrences:[...occurrences],media:candidates,previousSubjects:rows.map(p=>p.subject).filter((s):s is string=>Boolean(s)).slice(0,20),...(localTargets.length?{localTargets}:{}),
  previousPublications,priorityTopics,editorial:{history,plan},
  ...(memory?.facts.length?{confirmedFacts:memory.facts.slice(0,80)}:{}),...(memory?.exclusions.length?{clientExclusions:memory.exclusions.slice(0,30)}:{}),
  ...(otherChannels.length?{editorialRegister:otherChannels}:{})}};
}
