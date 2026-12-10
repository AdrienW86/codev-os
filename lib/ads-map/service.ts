import 'server-only';
// Carte des annonces Google (Agent Veille concurrence, étape « competitor_watch »). À chaque passage :
//  1) récupère le relevé déposé au passage précédent (lecture gratuite) et archive la carte ;
//  2) dépose la carte d'un client dû : ses 3 recherches posées depuis 25 points de sa zone (75 tâches, file standard
//     DataForSEO, la moins chère, ≈ 0,09 $). Programmée tous les 28 jours pour les clients reliés à Google Ads, ou à la
//     demande (« Carte des annonces Google ») ; 3 cartes au plus sur 30 jours par client.
// Archivé dans metric_snapshots (provider ads-map). Rien n'est modifié chez le client ; aucune donnée inventée.
import type {SupabaseClient} from '@supabase/supabase-js';
import {writeAudit} from '@/lib/core/audit';
import type {Actor} from '@/lib/core/actor';
import type {LocalTarget} from '@/lib/local-competition/model';
import type {RanksTransport} from '@/lib/integrations/dataforseo-queue';
import {estimateTaskUsd,responseCostUsd} from '@/lib/dataforseo/budget';
import type {DataForSeoMeter} from '@/lib/dataforseo/ledger';
import {readPostResponse,readTaskResult,type ProviderProblem,type RankSerp} from '@/lib/competitor-ranks/model';
import type {WatchSettings} from '@/lib/competitor-watch/model';
import {
 ADS_MAP_MAX_RUNS_30D,ADS_MAP_PENDING,ADS_MAP_PENDING_MAX_HOURS,ADS_MAP_PROVIDER,ADS_MAP_REPORT,ADS_MAP_SIZE,ADS_MAP_SPACING_KM,
 adsMapCenter,adsMapDue,adsMapJobs,adsMapKeywords,buildAdsMap,readAdsMapPending,
} from './model';

const ACTOR:Actor={kind:'system',worker:'ads-map-monthly'};
export const ADS_MAP_FAILURE_ACTION='ads_map.failed';
const TASK_USD=estimateTaskUsd('standard',20);
const day=(date:Date)=>date.toISOString().slice(0,10);

export type AdsMapSummary={posted:number;searches:number;collected:number;waiting:number;failed:number;capped?:boolean;problem?:ProviderProblem|'no_zone'|'no_keyword'|'limit'};
export type AdsMapDeps={db:SupabaseClient;transport:RanksTransport|null;meter?:DataForSeoMeter};
export type AdsMapContext={targets:LocalTarget[];settingsOf:(clientId:string)=>WatchSettings;
 /** Lancement manuel : dépôt immédiat pour ce client, même sans Google Ads relié (plafond de 30 jours respecté). */
 clientId?:string;
};

export async function runAdsMapTick(now:Date,deps:AdsMapDeps,context:AdsMapContext):Promise<AdsMapSummary>{
 const summary:AdsMapSummary={posted:0,searches:0,collected:0,waiting:0,failed:0};
 if(!deps.transport)return summary;
 const since=(days:number)=>new Date(now.getTime()-days*86_400_000).toISOString();
 const [pending,history,failures,ads]=await Promise.all([
  deps.db.from('metric_snapshots').select('id,client_id,data').eq('provider',ADS_MAP_PROVIDER).eq('metric_key',ADS_MAP_PENDING).order('fetched_at',{ascending:true}).limit(20),
  deps.db.from('metric_snapshots').select('client_id,fetched_at').eq('provider',ADS_MAP_PROVIDER).eq('metric_key',ADS_MAP_REPORT).gte('fetched_at',since(30)).order('fetched_at',{ascending:false}).limit(500),
  deps.db.from('audit_logs').select('resource_id,created_at').eq('action',ADS_MAP_FAILURE_ACTION).gte('created_at',since(2)).limit(500),
  deps.db.from('client_connections').select('client_id,status').eq('provider','google_ads').eq('status','connected').limit(500),
 ]);
 if(pending.error||history.error)throw Error('ads map read');
 const targetOf=new Map(context.targets.map(t=>[t.clientId,t]));
 const pendingRows=(pending.data??[]) as {id:string;client_id:string;data:unknown}[];
 // 1) Carte déposée : une par passage (75 lectures au plus).
 for(const row of pendingRows.slice(0,1)){
  const outcome=await collect(deps,row,targetOf.get(row.client_id)??null,now).catch(()=>({kind:'failed' as const,problem:'failed' as ProviderProblem}));
  if(outcome.kind==='waiting')summary.waiting++;
  else if(outcome.kind==='saved')summary.collected++;
  else{summary.failed++;summary.problem??=outcome.problem;await writeAudit(ACTOR,{action:ADS_MAP_FAILURE_ACTION,resource_type:'client',resource_id:row.client_id,metadata:{kind:outcome.problem,stage:'collect'}}).catch(()=>undefined);}
 }
 // 2) Dépôt d'un client dû.
 const lastAt=new Map<string,string>(),runs=new Map<string,number>(),lastFailure=new Map<string,string>();
 for(const row of (history.data??[]) as {client_id:string;fetched_at:string}[]){if(!lastAt.has(row.client_id))lastAt.set(row.client_id,row.fetched_at);runs.set(row.client_id,(runs.get(row.client_id)??0)+1);}
 for(const row of (failures.data??[]) as {resource_id:string|null;created_at:string}[])if(row.resource_id&&(!lastFailure.has(row.resource_id)||lastFailure.get(row.resource_id)!<row.created_at))lastFailure.set(row.resource_id,row.created_at);
 const withAds=new Set(((ads.error?[]:ads.data??[]) as {client_id:string}[]).map(row=>row.client_id));
 const busy=new Set(pendingRows.map(row=>row.client_id));
 if(context.clientId&&busy.has(context.clientId))return summary;
 if(context.clientId&&(runs.get(context.clientId)??0)>=ADS_MAP_MAX_RUNS_30D){summary.problem='limit';return summary;}
 const due=context.targets.filter(t=>!busy.has(t.clientId)&&context.settingsOf(t.clientId).enabled)
  .filter(t=>context.clientId?t.clientId===context.clientId:withAds.has(t.clientId)&&adsMapDue({lastAt:lastAt.get(t.clientId)??null,lastFailureAt:lastFailure.get(t.clientId)??null,runs30d:runs.get(t.clientId)??0},now))
  .sort((a,b)=>(lastAt.get(a.clientId)??'').localeCompare(lastAt.get(b.clientId)??''));
 const [target]=due;
 if(!target)return summary;
 const posted=await post(deps,target,context.settingsOf(target.clientId),now).catch(()=>({ok:false as const,problem:'failed' as const}));
 if(posted.ok&&posted.capped){summary.capped=true;await writeAudit(ACTOR,{action:ADS_MAP_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:'capped',stage:'post'}}).catch(()=>undefined);return summary;}
 if(posted.ok){summary.posted++;summary.searches+=posted.searches;}
 else{summary.failed++;summary.problem??=posted.problem;await writeAudit(ACTOR,{action:ADS_MAP_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:posted.problem,stage:'post'}}).catch(()=>undefined);}
 return summary;
}

async function post(deps:AdsMapDeps,target:LocalTarget,settings:WatchSettings,now:Date):Promise<{ok:true;searches:number;capped?:boolean}|{ok:false;problem:ProviderProblem|'no_zone'|'no_keyword'}>{
 const [grids,queued]=await Promise.all([
  deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider','local-geogrid').order('fetched_at',{ascending:false}).limit(6),
  // Centre choisi pour la prochaine carte Maps (déjà en file) : à jour même si aucune grille n'est encore assemblée.
  deps.db.from('audit_logs').select('metadata').eq('action','local_geogrid.queued').eq('resource_id',target.clientId).order('created_at',{ascending:false}).limit(1),
 ]);
 const rows=(grids.error?[]:grids.data??[]) as {data?:{center?:unknown;keyword?:unknown}}[];
 const latestQueued=((queued.error?[]:queued.data??[]) as {metadata?:{center?:unknown}|null}[])[0]?.metadata?.center;
 // Zone : zone de clientèle d'abord (carte en file ou relevée), sinon fiche, sinon concurrents.
 const center=adsMapCenter([latestQueued,...rows.map(row=>row.data?.center)]);
 if(!center)return {ok:false,problem:'no_zone'};
 const keywords=adsMapKeywords(settings.mapKeywords??[],rows.flatMap(row=>typeof row.data?.keyword==='string'?[row.data.keyword]:[]));
 if(!keywords.length)return {ok:false,problem:'no_keyword'};
 const jobs=adsMapJobs(center,keywords);
 if(deps.meter&&!(await deps.meter.reserve({agent:'competitor-watch',step:'competitor_watch',clientId:target.clientId,estimateUsd:TASK_USD*jobs.length})))return {ok:true,searches:0,capped:true};
 const response=await deps.transport!.postAt(jobs);
 const labels=jobs.map((_,i)=>String(i));
 const read=readPostResponse(response.status,response.body,labels);
 if(!read.ok)return read;
 const cost=responseCostUsd(response.body);
 if(deps.meter)await deps.meter.record({agent:'competitor-watch',step:'competitor_watch',clientId:target.clientId,endpoint:'serp/google/organic/task_post',mode:'standard',tasks:read.tasks.length,costUsd:cost??TASK_USD*read.tasks.length,estimated:cost===null}).catch(()=>undefined);
 const tasks=read.tasks.map(task=>{const job=jobs[Number(task.keyword)];return {id:task.id,k:job.k,p:job.p};});
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:ADS_MAP_PROVIDER,metric_key:ADS_MAP_PENDING,period_start:day(now),period_end:day(now),
  data:{version:1,postedAt:now.toISOString(),center,size:ADS_MAP_SIZE,spacingKm:ADS_MAP_SPACING_KM,keywords,tasks},fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('ads map pending write');
 return {ok:true,searches:tasks.length};
}

type Outcome={kind:'waiting'}|{kind:'saved'}|{kind:'failed';problem:ProviderProblem};

async function collect(deps:AdsMapDeps,row:{id:string;client_id:string;data:unknown},target:LocalTarget|null,now:Date):Promise<Outcome>{
 const batch=readAdsMapPending(row.data);
 const drop=()=>deps.db.from('metric_snapshots').delete().eq('id',row.id);
 if(!batch||!target){await drop();return {kind:'failed',problem:'failed'};}
 const expired=now.getTime()-Date.parse(batch.postedAt)>=ADS_MAP_PENDING_MAX_HOURS*3_600_000;
 const results:{k:number;p:number;serp:RankSerp|null}[]=[];
 let waiting=0,noCredit=0;
 for(let i=0;i<batch.tasks.length;i+=15){
  await Promise.all(batch.tasks.slice(i,i+15).map(async task=>{
   const response=await deps.transport!.get(task.id).catch(()=>null);
   const read=response?readTaskResult(response.status,response.body):{state:'failed' as const,problem:'failed' as ProviderProblem};
   if(read.state==='pending'){waiting++;return;}
   if(read.state==='failed'&&read.problem==='no_credit')noCredit++;
   results.push({k:task.k,p:task.p,serp:read.state==='ready'?read.serp:null});
  }));
  // Encore en file : inutile de tout relire, nouvel essai au passage suivant.
  if(waiting&&!expired)return {kind:'waiting'};
 }
 if(!results.some(r=>r.serp)){await drop();return {kind:'failed',problem:noCredit?'no_credit':'failed'};}
 const report=buildAdsMap({postedAt:batch.postedAt,now,center:batch.center,size:batch.size,spacingKm:batch.spacingKm,keywords:batch.keywords,clientDomain:target.domain,results});
 const postedDay=batch.postedAt.slice(0,10);
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:ADS_MAP_PROVIDER,metric_key:ADS_MAP_REPORT,period_start:postedDay,period_end:postedDay,data:report,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('ads map write');
 await drop();
 await writeAudit(ACTOR,{action:'ads_map.collected',resource_type:'client',resource_id:target.clientId,metadata:{points:report.totals.measured,advertisers:report.advertisers.length,client:report.totals.client}}).catch(()=>undefined);
 return {kind:'saved'};
}
