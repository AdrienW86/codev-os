import 'server-only';
// Carte de positions Google Maps (lot 7), portée par l'Agent SEO (étape « local_geogrid ») : une grille par passage
// (49 recherches DataForSEO depuis 49 points autour de la fiche), chaque recherche suivie une fois par semaine,
// 3 recherches au plus par client. Inactive sans DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD. Le centre vient du relevé
// de concurrence locale DataForSEO (coordonnées de la fiche) : sans ce relevé, rien n'est lancé.
// Stockage : metric_snapshots (provider local-geogrid, une clé par recherche), aucune migration.
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {writeAudit} from '@/lib/core/audit';
import type {Actor} from '@/lib/core/actor';
import {getAgentByType} from '@/lib/agents/outputs';
import {localCompetitionTransport,type LocalCompetitionTransport} from '@/lib/integrations/local-competition';
import {dataForSeoMeter,type DataForSeoMeter} from '@/lib/dataforseo/ledger';
import {estimateTaskUsd,responseCostUsd} from '@/lib/dataforseo/budget';
import {COMPETITION_PROVIDER,competitionTarget,dataForSeoCodes,findClient,readDataForSeoResults,readMapsPaid,type LocalTarget} from '@/lib/local-competition/model';
import {GEOGRID_PROVIDER,LISTING_INTERVAL_DAYS,LISTING_KEY,LISTING_PROVIDER,acceptedTasks,buildGeogrid,geogridCenter,geogridDue,geogridEmptyFailure,GEOGRID_EMPTY_RETRY_DAYS,geogridKey,geogridKeywords,geogridPoints,listingQuery,queueBatch,queueDecision,queueTag,readListingLocation,readReadyTasks,type ListingLocation,type PointSerp} from './model';
import type {MapsQueue} from '@/lib/integrations/local-competition';

const ACTOR:Actor={kind:'system',worker:'local-geogrid-weekly'};
const FAILURE_ACTION='local_geogrid.collect_failed';
/** Lot envoyé en file d'attente (mode Standard) : client, recherche, point central, nombre de points. */
const POSTED_ACTION='local_geogrid.queued';
const CONCURRENCY=7;

export type LocalGeogridSummary={disabled?:'agent'|'provider'|'budget';collected:number;failed:number;pending:number;points:number;queued?:number;waiting?:number;located?:number};
/** meter : garde-fou DataForSEO (plafond mensuel + journal des dépenses) ; absent = aucun suivi (tests). */
export type LocalGeogridDeps={db:SupabaseClient;transport:Pick<LocalCompetitionTransport,'dataforseo'|'mapsQueue'>;meter?:DataForSeoMeter};
const MAPS_ENDPOINT='serp/google/maps/live/advanced',MAPS_TASK_USD=estimateTaskUsd('live',20);
const QUEUE_ENDPOINT='serp/google/maps/task_post',QUEUE_TASK_USD=estimateTaskUsd('standard',20);
export function productionLocalGeogridDeps():LocalGeogridDeps{
 const db=getSupabaseServerClient() as unknown as SupabaseClient;
 return {db,transport:localCompetitionTransport({dataforseoLogin:process.env.DATAFORSEO_LOGIN,dataforseoPassword:process.env.DATAFORSEO_PASSWORD}),meter:dataForSeoMeter(db)};
}

type ClientRow={id:string;name:string|null;company_name:string|null;activity:string|null;geographic_area:string|null;website:string|null};
type Candidate={target:LocalTarget;keyword:string;key:string;center:NonNullable<ReturnType<typeof geogridCenter>>};

// options.clientId : lancement manuel pour ce client seulement, sans attendre l'échéance (coût DataForSEO : confirmé par
// l'administrateur), en Live (résultat immédiat). Les passages planifiés passent par la file d'attente Standard quand le
// transport la fournit (3,3 fois moins cher, résultat 5 à 45 min plus tard, assemblé à un passage suivant).
export async function runLocalGeogridTick(now=new Date(),deps:LocalGeogridDeps=productionLocalGeogridDeps(),options:{clientId?:string}={}):Promise<LocalGeogridSummary>{
 const summary:LocalGeogridSummary={collected:0,failed:0,pending:0,points:0};
 if(!deps.transport.dataforseo)return {...summary,disabled:'provider'};
 const agent=await getAgentByType('seo');
 if(!agent||!agent.enabled||agent.status!=='Actif')return {...summary,disabled:'agent'};
 const since=(days:number)=>new Date(now.getTime()-days*86_400_000).toISOString();
 const queue=options.clientId?null:deps.transport.mapsQueue??null;
 const [clients,competition,queries,history,failures,posted,listings,settings,empties]=await Promise.all([
  deps.db.from('clients').select('id,name,company_name,activity,geographic_area,website').limit(500),
  deps.db.from('metric_snapshots').select('client_id,fetched_at,data').eq('provider',COMPETITION_PROVIDER).eq('metric_key','dataforseo-maps').gte('fetched_at',since(30)).order('fetched_at',{ascending:false}).limit(500),
  deps.db.from('metric_snapshots').select('client_id,fetched_at,queries:data->queries').eq('provider','search-console').eq('metric_key','performance').gte('fetched_at',since(60)).order('fetched_at',{ascending:false}).limit(200),
  deps.db.from('metric_snapshots').select('client_id,metric_key,fetched_at,origin:data->center->>origin').eq('provider',GEOGRID_PROVIDER).gte('fetched_at',since(30)).limit(2000),
  deps.db.from('audit_logs').select('resource_id,metadata,created_at').eq('action',FAILURE_ACTION).gte('created_at',since(2)).order('created_at',{ascending:false}).limit(500),
  queue?deps.db.from('audit_logs').select('resource_id,metadata,created_at').eq('action',POSTED_ACTION).gte('created_at',since(2)).order('created_at',{ascending:false}).limit(500):Promise.resolve({data:[],error:null}),
  deps.db.from('metric_snapshots').select('client_id,fetched_at,data').eq('provider',LISTING_PROVIDER).eq('metric_key',LISTING_KEY).gte('fetched_at',since(LISTING_INTERVAL_DAYS)).order('fetched_at',{ascending:false}).limit(500),
  // Réglages facultatifs (table ou colonne absente = choix automatique des recherches).
  deps.db.from('client_competitor_watch').select('*').limit(1000),
  // Recherches sans résultat Google Maps sur 30 jours : lues à part (la fenêtre des échecs ordinaires est de 2 jours).
  deps.db.from('audit_logs').select('resource_id,metadata,created_at').eq('action',FAILURE_ACTION).eq('metadata->>task','40102').gte('created_at',since(GEOGRID_EMPTY_RETRY_DAYS)).order('created_at',{ascending:false}).limit(500),
 ]);
 const manualBy=new Map<string,string[]>();
 for(const row of (settings?.error?[]:(settings?.data??[])) as {client_id:string;map_keywords?:unknown}[])if(Array.isArray(row.map_keywords))manualBy.set(row.client_id,row.map_keywords.filter((k):k is string=>typeof k==='string'));
 if(clients.error||competition.error||history.error)throw Error('local geogrid read');
 const locatedBy=new Map<string,ListingLocation>();
 for(const row of (listings.error?[]:(listings.data??[])) as {client_id:string;data:unknown}[]){const read=readListingLocation(row.data);if(read&&!locatedBy.has(row.client_id))locatedBy.set(row.client_id,read);}
 const latestCompetition=new Map<string,unknown>();
 for(const row of (competition.data??[]) as {client_id:string;data:unknown}[])if(!latestCompetition.has(row.client_id))latestCompetition.set(row.client_id,row.data);
 // Fiche absente du relevé « métier ville » et jamais localisée depuis 30 jours : une recherche sur le nom de
 // l'entreprise (un client par passage) avant de centrer la grille sur les concurrents.
 const allTargets=((clients.data??[]) as ClientRow[]).map(competitionTarget).filter((t):t is LocalTarget=>Boolean(t));
 // Échec du fournisseur sur cette recherche dans les dernières 24 h : pas de nouvel essai avant (pas de tempête de relances).
 const locateFailed=new Set(((failures.data??[]) as {resource_id:string|null;metadata:unknown;created_at:string}[]).filter(row=>(row.metadata as {key?:unknown}|null)?.key===LISTING_KEY&&now.getTime()-Date.parse(row.created_at)<24*3_600_000).map(row=>row.resource_id));
 const toLocate=allTargets.find(t=>latestCompetition.has(t.clientId)&&!locatedBy.has(t.clientId)&&!locateFailed.has(t.clientId)&&geogridCenter(latestCompetition.get(t.clientId))?.origin!=='listing'&&(!options.clientId||t.clientId===options.clientId));
 if(toLocate){
  const located=await locateListing(now,deps,toLocate);
  if(located==='budget')return {...summary,disabled:'budget'};
  if(located){locatedBy.set(toLocate.clientId,located);summary.located=1;}
 }
 const centerBy=new Map<string,ReturnType<typeof geogridCenter>>();
 for(const [clientId,data] of latestCompetition)centerBy.set(clientId,geogridCenter(data,locatedBy.get(clientId)??null));
 const queriesBy=new Map<string,{query:string;impressions:number}[]>();
 for(const row of (queries.error?[]:(queries.data??[])) as {client_id:string;queries:unknown}[]){
  if(queriesBy.has(row.client_id))continue;
  queriesBy.set(row.client_id,(Array.isArray(row.queries)?row.queries:[]).flatMap(q=>{const r=q as {key?:unknown;impressions?:unknown};return typeof r?.key==='string'&&typeof r.impressions==='number'?[{query:r.key,impressions:r.impressions}]:[];}).slice(0,200));
 }
 const lastAt=new Map<string,string>(),lastFailure=new Map<string,string>(),lastOrigin=new Map<string,string|null>();
 for(const row of (history.data??[]) as {client_id:string;metric_key:string;fetched_at:string;origin?:string|null}[]){const k=`${row.client_id}|${row.metric_key}`;if(!lastAt.has(k)||lastAt.get(k)!<row.fetched_at){lastAt.set(k,row.fetched_at);lastOrigin.set(k,row.origin??null);}}
 // Échec le plus récent par recherche, quel que soit l'ordre de lecture : retenir un échec plus ancien relançait la
 // sonde centrale à chaque passage (toutes les 15 min) au lieu d'une fois par 24 h.
 const emptyFailure=new Set<string>();
 for(const row of [...((empties?.error?[]:(empties?.data??[])) as {resource_id:string|null;metadata:unknown;created_at:string}[]),...((failures.data??[]) as {resource_id:string|null;metadata:unknown;created_at:string}[])]){const key=(row.metadata as {key?:unknown}|null)?.key;if(!row.resource_id||typeof key!=='string')continue;const k=`${row.resource_id}|${key}`;if(!lastFailure.has(k)||lastFailure.get(k)!<row.created_at){lastFailure.set(k,row.created_at);if(geogridEmptyFailure(row.metadata))emptyFailure.add(k);else emptyFailure.delete(k);}}
 // Lots en file d'attente encore ouverts : le plus récent par recherche, plus récent que son dernier relevé ou échec.
 const open:Batch[]=[];const seen=new Set<string>();
 for(const row of (posted.error?[]:(posted.data??[])) as {resource_id:string|null;metadata:unknown;created_at:string}[]){
  const batch=readBatch(row.resource_id,row.metadata,row.created_at);if(!batch)continue;
  const k=`${batch.clientId}|${batch.key}`;if(seen.has(k))continue;seen.add(k);
  if((lastAt.get(k)??'')<batch.at&&(lastFailure.get(k)??'')<batch.at)open.push(batch);
 }
 const openKeys=new Set(open.map(b=>`${b.clientId}|${b.key}`));
 const targets=new Map<string,LocalTarget>();
 const due:Candidate[]=[];
 for(const target of ((clients.data??[]) as ClientRow[]).map(competitionTarget)){
  if(target)targets.set(target.clientId,target);
  const center=target?centerBy.get(target.clientId):null;
  if(!target||!center||(options.clientId&&target.clientId!==options.clientId))continue;
  for(const keyword of geogridKeywords({activity:target.activity,company:target.company,queries:queriesBy.get(target.clientId)??[],manual:manualBy.get(target.clientId)})){
   const key=geogridKey(keyword),k=`${target.clientId}|${key}`;
   if(openKeys.has(k))continue;
   // Grille centrée sur les concurrents alors que la fiche est désormais localisée : relevée de nouveau sans attendre la semaine.
   const recentered=(center.origin==='listing'&&lastOrigin.get(k)==='competitors')||(center.origin==='zone'&&lastOrigin.get(k)!=='zone');
   if(Boolean(options.clientId)||geogridDue({lastAt:recentered?null:lastAt.get(k)??null,lastFailureAt:lastFailure.get(k)??null,lastFailureEmpty:emptyFailure.has(k)},now))due.push({target,keyword,key,center});
  }
 }
 summary.pending=Math.max(0,due.length-1);
 if(queue)return runQueued(now,deps,queue,{summary,open,due,targets});
 const next=due[0];
 if(!next)return summary;
 const points=geogridPoints(next.center);
 // Plafond DataForSEO : la grille entière doit tenir dans le budget restant du mois, sinon rien n'est lancé.
 if(deps.meter&&!(await deps.meter.reserve({agent:'seo',step:'local_geogrid',clientId:next.target.clientId,estimateUsd:MAPS_TASK_USD*points.length})))return {...summary,disabled:'budget'};
 const ranks:(number|null|undefined)[]=new Array(points.length).fill(undefined);
 const serps:(PointSerp|undefined)[]=new Array(points.length).fill(undefined);
 let codes:(ReturnType<typeof dataForSeoCodes>&{empty:number})|null=null;
 const spend={tasks:0,usd:0,estimated:false};
 const record=async()=>{if(deps.meter&&spend.tasks)await deps.meter.record({agent:'seo',step:'local_geogrid',clientId:next.target.clientId,endpoint:MAPS_ENDPOINT,mode:'live',tasks:spend.tasks,costUsd:spend.usd,estimated:spend.estimated});};
 const probe=async(index:number)=>{
  const response=await deps.transport.dataforseo!({keyword:next.keyword,coordinate:points[index]}).catch(()=>null);
  if(response?.status===200){const cost=responseCostUsd(response.body);spend.tasks++;spend.usd+=cost??MAPS_TASK_USD;if(cost===null)spend.estimated=true;}
  const results=response?.status===200?readDataForSeoResults(response.body):null;
  // Aucune fiche du tout depuis ce point (pas même un concurrent) : on ne sait rien, le point est « non relevé »,
  // jamais « fiche absente ».
  if(results?.length){ranks[index]=findClient(results,next.target)?.rank??null;serps[index]={listings:results,paid:readMapsPaid(response!.body)};return true;}
  codes??={...dataForSeoCodes(response?.status??null,response?.body),empty:results?1:0};
  return false;
 };
 // Point central d'abord : s'il échoue, la grille n'est pas lancée (48 requêtes épargnées) et les codes sont journalisés.
 const centerIndex=Math.floor(points.length/2);
 if(!(await probe(centerIndex))){
  summary.failed++;
  await record();
  await writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:next.target.clientId,metadata:{key:next.key,failed:points.length,probe:true,...(codes??{})}}).catch(()=>undefined);
  return summary;
 }
 const rest=points.map((_,i)=>i).filter(i=>i!==centerIndex);
 for(let i=0;i<rest.length;i+=CONCURRENCY)await Promise.all(rest.slice(i,i+CONCURRENCY).map(probe));
 await record();
 const grid=buildGeogrid({keyword:next.keyword,center:next.center,ranks,now,serps,isClient:row=>findClient([row],next.target)!==null});
 summary.points=points.length-grid.failed.length;
 if(grid.failed.length>points.length/2){summary.failed++;await writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:next.target.clientId,metadata:{key:next.key,failed:grid.failed.length,...(codes??{})}}).catch(()=>undefined);return summary;}
 const today=now.toISOString().slice(0,10);
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:next.target.clientId,provider:GEOGRID_PROVIDER,metric_key:next.key,period_start:today,period_end:today,data:grid,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('local geogrid write');
 summary.collected++;
 return summary;
}

type Batch={clientId:string;key:string;keyword:string;batch:string;points:number;center:Candidate['center'];at:string};
function readBatch(clientId:string|null,metadata:unknown,at:string):Batch|null{
 const m=(metadata??{}) as Record<string,unknown>,c=(m.center??{}) as Record<string,unknown>;
 if(!clientId||typeof m.key!=='string'||typeof m.keyword!=='string'||typeof m.batch!=='string'||typeof m.points!=='number')return null;
 // « zone » compris : sans elle, le lot d'une grille centrée sur la zone n'était pas reconnu et repartait à chaque passage.
 if(typeof c.lat!=='number'||typeof c.lng!=='number'||(c.origin!=='listing'&&c.origin!=='competitors'&&c.origin!=='zone'))return null;
 return {clientId,key:m.key,keyword:m.keyword,batch:m.batch,points:m.points,center:{lat:c.lat,lng:c.lng,origin:c.origin,...(typeof c.listingKm==='number'?{listingKm:c.listingKm}:{})},at};
}

// Mode Standard : 1) assemble au plus une grille dont les points sont revenus ; 2) envoie la grille suivante (un seul envoi
// de 49 tâches). Lire la liste des tâches prêtes et leurs résultats n'est pas facturé : seul l'envoi l'est.
async function runQueued(now:Date,deps:LocalGeogridDeps,queue:MapsQueue,ctx:{summary:LocalGeogridSummary;open:Batch[];due:Candidate[];targets:Map<string,LocalTarget>}):Promise<LocalGeogridSummary>{
 const {summary}=ctx;summary.queued=0;summary.waiting=0;
 if(ctx.open.length){
  const reply=await queue.ready().catch(()=>null);
  const ready=reply?.status===200?readReadyTasks(reply.body):[];
  let assembled=false;
  for(const batch of ctx.open){
   const mine=new Map<number,string>();
   for(const task of ready)if(task.tag.batch===batch.batch&&task.tag.clientId===batch.clientId&&task.tag.key===batch.key&&task.tag.index<batch.points)mine.set(task.tag.index,task.id);
   const decision=queueDecision({ready:mine.size,total:batch.points,postedAt:batch.at,now});
   const target=ctx.targets.get(batch.clientId);
   if(decision==='wait'||(decision==='assemble'&&assembled)){summary.waiting++;continue;}
   if(decision==='expire'||!target){summary.failed++;await writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:batch.clientId,metadata:{key:batch.key,failed:batch.points,queue:true,expired:decision==='expire'}}).catch(()=>undefined);continue;}
   assembled=true;
   const ranks:(number|null|undefined)[]=new Array(batch.points).fill(undefined);
   const serps:(PointSerp|undefined)[]=new Array(batch.points).fill(undefined);
   let codes:(ReturnType<typeof dataForSeoCodes>&{empty:number})|null=null;
   const entries=[...mine.entries()];
   const read=async([index,id]:[number,string])=>{
    const response=await queue.get(id).catch(()=>null);
    const results=response?.status===200?readDataForSeoResults(response.body):null;
    // Même règle qu'en Live : un point sans aucune fiche est « non relevé », jamais « fiche absente ».
    if(results?.length){ranks[index]=findClient(results,target)?.rank??null;serps[index]={listings:results,paid:readMapsPaid(response!.body)};return;}
    codes??={...dataForSeoCodes(response?.status??null,response?.body),empty:results?1:0};
   };
   for(let i=0;i<entries.length;i+=CONCURRENCY)await Promise.all(entries.slice(i,i+CONCURRENCY).map(read));
   const grid=buildGeogrid({keyword:batch.keyword,center:batch.center,ranks,now,serps,isClient:row=>findClient([row],target)!==null});
   summary.points=batch.points-grid.failed.length;
   if(grid.failed.length>batch.points/2){summary.failed++;await writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:batch.clientId,metadata:{key:batch.key,failed:grid.failed.length,queue:true,...(codes??{})}}).catch(()=>undefined);continue;}
   const today=now.toISOString().slice(0,10);
   const saved=await deps.db.from('metric_snapshots').upsert({client_id:batch.clientId,provider:GEOGRID_PROVIDER,metric_key:batch.key,period_start:today,period_end:today,data:grid,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
   if(saved.error)throw Error('local geogrid write');
   summary.collected++;
  }
 }
 const next=ctx.due[0];
 if(!next)return summary;
 const points=geogridPoints(next.center);
 if(deps.meter&&!(await deps.meter.reserve({agent:'seo',step:'local_geogrid',clientId:next.target.clientId,estimateUsd:QUEUE_TASK_USD*points.length})))return {...summary,disabled:'budget'};
 const batch=queueBatch(now);
 const reply=await queue.post(points.map((coordinate,index)=>({keyword:next.keyword,coordinate,tag:queueTag({clientId:next.target.clientId,key:next.key,index,batch})}))).catch(()=>null);
 const accepted=reply?.status===200?acceptedTasks(reply.body):0;
 if(accepted&&deps.meter){const cost=responseCostUsd(reply!.body);await deps.meter.record({agent:'seo',step:'local_geogrid',clientId:next.target.clientId,endpoint:QUEUE_ENDPOINT,mode:'standard',tasks:accepted,costUsd:cost??QUEUE_TASK_USD*accepted,estimated:cost===null});}
 // Moins de la moitié des points acceptés : la grille ne pourrait pas être assemblée, échec journalisé (nouvel essai dans 24 h).
 if(accepted<=points.length/2){summary.failed++;await writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:next.target.clientId,metadata:{key:next.key,failed:points.length,queue:true,accepted,...dataForSeoCodes(reply?.status??null,reply?.body)}}).catch(()=>undefined);return summary;}
 // Sans cette trace, le lot payé serait renvoyé au passage suivant : à défaut, un échec bloque la recherche 24 h.
 await writeAudit(ACTOR,{action:POSTED_ACTION,resource_type:'client',resource_id:next.target.clientId,metadata:{key:next.key,keyword:next.keyword,batch,points:points.length,accepted,center:{lat:next.center.lat,lng:next.center.lng,origin:next.center.origin,...(next.center.listingKm!==undefined?{listingKm:next.center.listingKm}:{})}}})
  .catch(()=>writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:next.target.clientId,metadata:{key:next.key,failed:points.length,queue:true,untracked:true}}).catch(()=>undefined));
 summary.queued++;
 return summary;
}

/**
 * Recherche Google Maps sur « entreprise ville » (Live, une requête) : coordonnées de la fiche quand elle est retrouvée
 * (même règle de reconnaissance que la grille : site, sinon nom). Gardé même introuvable (l'écran le dit, nouvel essai
 * dans 30 jours) ; un échec du fournisseur n'est pas gardé (nouvel essai au passage suivant). 'budget' = plafond atteint.
 */
async function locateListing(now:Date,deps:LocalGeogridDeps,target:LocalTarget):Promise<ListingLocation|null|'budget'>{
 const query=listingQuery(target);
 if(deps.meter&&!(await deps.meter.reserve({agent:'seo',step:'local_geogrid',clientId:target.clientId,estimateUsd:MAPS_TASK_USD})))return 'budget';
 const response=await deps.transport.dataforseo!({keyword:query}).catch(()=>null);
 if(response?.status===200&&deps.meter){const cost=responseCostUsd(response.body);await deps.meter.record({agent:'seo',step:'local_geogrid',clientId:target.clientId,endpoint:MAPS_ENDPOINT,mode:'live',tasks:1,costUsd:cost??MAPS_TASK_USD,estimated:cost===null}).catch(()=>undefined);}
 const results=response?.status===200?readDataForSeoResults(response.body):null;
 if(!results){await writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{key:LISTING_KEY,failed:1,...dataForSeoCodes(response?.status??null,response?.body)}}).catch(()=>undefined);return null;}
 const own=findClient(results,target);
 const located:ListingLocation={version:1,query,checkedAt:now.toISOString(),found:own&&typeof own.lat==='number'&&typeof own.lng==='number'?{name:own.name,lat:own.lat,lng:own.lng}:null};
 const today=now.toISOString().slice(0,10);
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:LISTING_PROVIDER,metric_key:LISTING_KEY,period_start:today,period_end:today,data:located,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('local geogrid listing write');
 return located;
}
