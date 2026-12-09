import 'server-only';
// Agent Veille concurrence — suivi hebdomadaire des positions Google et des annonces (porté par l'étape
// « competitor_watch », sous l'Agent SEO du registre). À chaque passage :
//  1) récupère les relevés déposés aux passages précédents (lecture gratuite) et archive le relevé de la semaine ;
//  2) dépose le relevé d'un client dû (20 recherches au plus, file standard DataForSEO, la moins chère).
// Pour les clients reliés à Google Ads, ajoute les Auction Insights du compte (30 jours, lecture seule).
// Archivé dans metric_snapshots (provider competitor-ranks). Crédit DataForSEO épuisé : rien d'inventé, échec audité
// (« no_credit ») et affiché dans Données et performances → Concurrence. Rien n'est modifié chez le client.
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {writeAudit} from '@/lib/core/audit';
import type {Actor} from '@/lib/core/actor';
import {competitionKeyword,COMPETITION_PROVIDER,type LocalTarget} from '@/lib/local-competition/model';
import {SEARCH_CONSOLE_PROVIDER} from '@/lib/integrations/search-console/model';
import {ranksTransport,type RanksTransport} from '@/lib/integrations/dataforseo-queue';
import {readAuctionInsights} from '@/lib/integrations/google-ads/auction-insights';
import {estimateTaskUsd,responseCostUsd} from '@/lib/dataforseo/budget';
import type {DataForSeoMeter} from '@/lib/dataforseo/ledger';
import {alertRankDrops} from './alerts';
import {pickCompetitionPair,trackedCompetitors,type WatchSettings} from '@/lib/competitor-watch/model';
import {
 RANKS_MAX_BATCHES_30D,RANKS_PENDING,RANKS_PENDING_MAX_HOURS,RANKS_PROVIDER,RANKS_WEEKLY,buildRanksReport,rankKeywords,ranksDue,readAuctionRows,readPendingBatch,readPostResponse,readRanksReport,readTaskResult,
 type AuctionInsights,type ProviderProblem,type RankSerp,type RanksReport,
} from './model';

const ACTOR:Actor={kind:'system',worker:'competitor-ranks-weekly'};
export const RANKS_FAILURE_ACTION='competitor_ranks.failed';

export type CompetitorRanksSummary={disabled?:'provider';capped?:boolean;posted:number;searches:number;collected:number;waiting:number;failed:number;problem?:ProviderProblem};
export type CompetitorRanksDeps={db:SupabaseClient;transport:RanksTransport|null;auction:(clientId:string,now:Date)=>Promise<AuctionInsights>;
 /** Plafond mensuel DataForSEO commun et journal des dépenses ; absent = aucun suivi (tests). */
 meter?:DataForSeoMeter;
 /** Alertes de recul net sur le relevé archivé ; absent = aucune alerte (tests). */
 alerts?:(clientId:string,report:RanksReport)=>Promise<unknown>;
};
const TASK_USD=estimateTaskUsd('standard',20);

export function productionCompetitorRanksDeps(db?:SupabaseClient,meter?:DataForSeoMeter):CompetitorRanksDeps{
 const client=db??getSupabaseServerClient() as unknown as SupabaseClient;
 return {db:client,transport:ranksTransport({login:process.env.DATAFORSEO_LOGIN,password:process.env.DATAFORSEO_PASSWORD}),auction:(clientId,now)=>auctionForClient(client,clientId,now),meter,alerts:alertRankDrops};
}

const day=(date:Date)=>date.toISOString().slice(0,10);

/** Auction Insights du compte Google Ads relié au client (30 derniers jours) ; aucun compte relié = « not_linked ». */
export async function auctionForClient(db:SupabaseClient,clientId:string,now:Date):Promise<AuctionInsights>{
 const end=day(new Date(now.getTime()-86_400_000)),start=day(new Date(now.getTime()-30*86_400_000));
 const {data,error}=await db.from('client_connections').select('status,external_account_id,metadata').eq('client_id',clientId).eq('provider','google_ads').maybeSingle();
 const row=data as {status?:string;external_account_id?:string|null;metadata?:{manager_customer_id?:string}|null}|null;
 if(error)return {status:'failed',periodStart:start,periodEnd:end,rows:[]};
 if(!row||row.status!=='connected'||!row.external_account_id)return {status:'not_linked',periodStart:null,periodEnd:null,rows:[]};
 const read=await readAuctionInsights(row.external_account_id.replace(/-/g,''),{start,end},{managerId:row.metadata?.manager_customer_id?.replace(/-/g,'')??null});
 return read.status==='ok'?{status:'ok',periodStart:start,periodEnd:end,rows:readAuctionRows(read.rows)}:{status:read.status,periodStart:start,periodEnd:end,rows:[]};
}

export type RanksContext={
 targets:LocalTarget[];settingsOf:(clientId:string)=>WatchSettings;
 /** Lancement manuel : dépôt immédiat pour ce client (plafond de 30 jours respecté). */
 clientId?:string;
};

export async function runCompetitorRanksTick(now:Date,deps:CompetitorRanksDeps,context:RanksContext):Promise<CompetitorRanksSummary>{
 const summary:CompetitorRanksSummary={posted:0,searches:0,collected:0,waiting:0,failed:0};
 if(!deps.transport)return {...summary,disabled:'provider'};
 const since=(days:number)=>new Date(now.getTime()-days*86_400_000).toISOString();
 const [pending,history,failures,grids]=await Promise.all([
  deps.db.from('metric_snapshots').select('id,client_id,data').eq('provider',RANKS_PROVIDER).eq('metric_key',RANKS_PENDING).order('fetched_at',{ascending:true}).limit(50),
  deps.db.from('metric_snapshots').select('client_id,fetched_at,localized:data->localized').eq('provider',RANKS_PROVIDER).eq('metric_key',RANKS_WEEKLY).gte('fetched_at',since(30)).order('fetched_at',{ascending:false}).limit(1000),
  deps.db.from('audit_logs').select('resource_id,created_at').eq('action',RANKS_FAILURE_ACTION).gte('created_at',since(2)).limit(500),
  // Clients dont la zone est connue (carte Google Maps récente) : leurs recherches partent de cette zone.
  deps.db.from('metric_snapshots').select('client_id').eq('provider','local-geogrid').gte('fetched_at',since(30)).limit(2000),
 ]);
 if(pending.error||history.error)throw Error('competitor ranks read');
 const targetOf=new Map(context.targets.map(t=>[t.clientId,t]));
 const pendingRows=(pending.data??[]) as {id:string;client_id:string;data:unknown}[];
 // 1) Relevés déposés : deux clients au plus par passage.
 for(const row of pendingRows.slice(0,2)){
  const outcome=await collect(deps,row,targetOf.get(row.client_id)??null,context,now).catch(()=>({kind:'failed' as const,problem:'failed' as ProviderProblem}));
  if(outcome.kind==='waiting')summary.waiting++;
  else if(outcome.kind==='saved')summary.collected++;
  else{summary.failed++;summary.problem??=outcome.problem;await writeAudit(ACTOR,{action:RANKS_FAILURE_ACTION,resource_type:'client',resource_id:row.client_id,metadata:{kind:outcome.problem,stage:'collect'}}).catch(()=>undefined);}
 }
 // 2) Dépôt d'un client dû (un seul par passage).
 const lastAt=new Map<string,string>(),batches=new Map<string,number>(),lastFailure=new Map<string,string>(),lastLocalized=new Map<string,boolean|null>();
 for(const row of (history.data??[]) as {client_id:string;fetched_at:string;localized?:unknown}[]){if(!lastAt.has(row.client_id)){lastAt.set(row.client_id,row.fetched_at);lastLocalized.set(row.client_id,typeof row.localized==='boolean'?row.localized:null);}batches.set(row.client_id,(batches.get(row.client_id)??0)+1);}
 // Relevé antérieur à la recherche par zone (champ absent) : refait une fois depuis la zone. Un relevé « France » après
 // refus du point (localized false) n'est pas relancé avant la semaine.
 const zoned=new Set(((grids.error?[]:grids.data??[]) as {client_id:string}[]).map(row=>row.client_id));
 for(const row of (failures.data??[]) as {resource_id:string|null;created_at:string}[])if(row.resource_id&&(!lastFailure.has(row.resource_id)||lastFailure.get(row.resource_id)!<row.created_at))lastFailure.set(row.resource_id,row.created_at);
 const busy=new Set(pendingRows.map(row=>row.client_id));
 const due=context.targets.filter(t=>!busy.has(t.clientId)&&context.settingsOf(t.clientId).enabled&&(!context.clientId||t.clientId===context.clientId))
  .filter(t=>context.clientId?(batches.get(t.clientId)??0)<RANKS_MAX_BATCHES_30D:ranksDue({lastAt:lastAt.get(t.clientId)??null,lastFailureAt:lastFailure.get(t.clientId)??null,batches30d:batches.get(t.clientId)??0,relocate:zoned.has(t.clientId)&&lastAt.has(t.clientId)&&lastLocalized.get(t.clientId)===null},now))
  .sort((a,b)=>(lastAt.get(a.clientId)??'').localeCompare(lastAt.get(b.clientId)??''));
 const [target]=due;
 if(!target)return summary;
 const posted=await post(deps,target,now).catch(()=>({ok:false as const,problem:'failed' as ProviderProblem}));
 // Plafond atteint : rien n'est déposé, nouvel essai dans 24 h (audit = échec « capped », jamais un relevé vide).
 if(posted.ok&&posted.capped){summary.capped=true;await writeAudit(ACTOR,{action:RANKS_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:'capped',stage:'post'}}).catch(()=>undefined);return summary;}
 if(posted.ok){summary.posted++;summary.searches+=posted.searches;}
 else{summary.failed++;summary.problem??=posted.problem;await writeAudit(ACTOR,{action:RANKS_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:posted.problem,stage:'post'}}).catch(()=>undefined);}
 return summary;
}

async function post(deps:CompetitorRanksDeps,target:LocalTarget,now:Date):Promise<{ok:true;searches:number;capped?:boolean}|{ok:false;problem:ProviderProblem}>{
 const [competition,searchConsole,grids]=await Promise.all([
  deps.db.from('metric_snapshots').select('metric_key,fetched_at,data').eq('client_id',target.clientId).eq('provider',COMPETITION_PROVIDER).gte('fetched_at',new Date(now.getTime()-45*86_400_000).toISOString()).order('fetched_at',{ascending:false}).limit(20),
  deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider',SEARCH_CONSOLE_PROVIDER).order('fetched_at',{ascending:false}).limit(1),
  deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider','local-geogrid').order('fetched_at',{ascending:false}).limit(6),
 ]);
 const {latest}=pickCompetitionPair(competition.error?[]:(competition.data??[]) as {metric_key:string;fetched_at:string;data:unknown}[],now);
 const queries=(searchConsole.data?.[0] as {data?:{queries?:unknown}}|undefined)?.data?.queries;
 const gridKeywords=((grids.error?[]:grids.data??[]) as {data?:{keyword?:unknown}}[]).flatMap(row=>typeof row.data?.keyword==='string'?[row.data.keyword]:[]);
 const keywords=rankKeywords({main:latest?.keyword??competitionKeyword(target),extra:gridKeywords,queries,company:target.company});
 if(!keywords.length)return {ok:false,problem:'failed'};
 // Plafond mensuel commun : le relevé doit tenir dans le budget restant, sinon il est reporté (le garde-fou l'audite).
 if(deps.meter&&!(await deps.meter.reserve({agent:'competitor-watch',step:'competitor_watch',clientId:target.clientId,estimateUsd:TASK_USD*keywords.length})))return {ok:true,searches:0,capped:true};
 // Recherches faites depuis la zone du client (centre de sa dernière carte Google Maps : la fiche, sinon le cœur de la
 // concurrence locale) : les annonces ciblées sur sa zone apparaissent. Si DataForSEO refuse ce point, la recherche
 // repart à l'échelle de la France.
 const centers=((grids.error?[]:grids.data??[]) as {data?:{center?:{lat?:unknown;lng?:unknown;origin?:unknown}}}[]).map(row=>row.data?.center).filter(c=>typeof c?.lat==='number'&&typeof c.lng==='number') as {lat:number;lng:number;origin?:unknown}[];
 // Zone de clientèle d'abord (fiche placée loin, voir geogridCenter), puis fiche, puis concurrents.
 const near=centers.find(c=>c.origin==='zone')??centers.find(c=>c.origin==='listing')??centers[0];
 let response=await deps.transport!.post(keywords,near?{lat:near.lat,lng:near.lng}:null);
 let read=readPostResponse(response.status,response.body,keywords);
 let localized=Boolean(near);
 if(near&&!read.ok&&read.problem==='failed'){response=await deps.transport!.post(keywords,null);read=readPostResponse(response.status,response.body,keywords);localized=false;}
 if(!read.ok)return read;
 if(deps.meter)await deps.meter.record({agent:'competitor-watch',step:'competitor_watch',clientId:target.clientId,endpoint:'serp/google/organic/task_post',mode:'standard',tasks:read.tasks.length,costUsd:responseCostUsd(response.body)??TASK_USD*read.tasks.length,estimated:responseCostUsd(response.body)===null}).catch(()=>undefined);
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:RANKS_PROVIDER,metric_key:RANKS_PENDING,period_start:day(now),period_end:day(now),
  data:{version:1,postedAt:now.toISOString(),tasks:read.tasks,rejected:read.rejected,localized},fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('competitor ranks pending write');
 return {ok:true,searches:read.tasks.length};
}

type Outcome={kind:'waiting'}|{kind:'saved'}|{kind:'failed';problem:ProviderProblem};

async function collect(deps:CompetitorRanksDeps,row:{id:string;client_id:string;data:unknown},target:LocalTarget|null,context:RanksContext,now:Date):Promise<Outcome>{
 const batch=readPendingBatch(row.data);
 const drop=()=>deps.db.from('metric_snapshots').delete().eq('id',row.id);
 if(!batch||!target){await drop();return {kind:'failed',problem:'failed'};}
 const results=new Map<string,RankSerp|null>();
 let waiting=0,noCredit=0;
 for(let i=0;i<batch.tasks.length;i+=5){
  await Promise.all(batch.tasks.slice(i,i+5).map(async task=>{
   const response=await deps.transport!.get(task.id).catch(()=>null);
   const read=response?readTaskResult(response.status,response.body):{state:'failed' as const,problem:'failed' as ProviderProblem};
   if(read.state==='pending'){waiting++;return;}
   if(read.state==='failed'&&read.problem==='no_credit')noCredit++;
   results.set(task.keyword,read.state==='ready'?read.serp:null);
  }));
 }
 const expired=now.getTime()-Date.parse(batch.postedAt)>=RANKS_PENDING_MAX_HOURS*3_600_000;
 if(waiting&&!expired)return {kind:'waiting'};
 const measured=[...results.values()].filter(Boolean).length;
 if(!measured){await drop();return {kind:'failed',problem:noCredit?'no_credit':'failed'};}
 const [previousRows,competition]=await Promise.all([
  deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider',RANKS_PROVIDER).eq('metric_key',RANKS_WEEKLY).order('fetched_at',{ascending:false}).limit(1),
  deps.db.from('metric_snapshots').select('metric_key,fetched_at,data').eq('client_id',target.clientId).eq('provider',COMPETITION_PROVIDER).gte('fetched_at',new Date(now.getTime()-45*86_400_000).toISOString()).order('fetched_at',{ascending:false}).limit(20),
 ]);
 const {latest,roster}=pickCompetitionPair(competition.error?[]:(competition.data??[]) as {metric_key:string;fetched_at:string;data:unknown}[],now);
 const auction=await deps.auction(target.clientId,now).catch(():AuctionInsights=>({status:'failed',periodStart:null,periodEnd:null,rows:[]}));
 const report=buildRanksReport({
  now,postedAt:batch.postedAt,clientDomain:target.domain,competitors:trackedCompetitors(context.settingsOf(target.clientId),latest??roster),
  results:[...batch.tasks.map(task=>({keyword:task.keyword,serp:results.get(task.keyword)??null})),...batch.rejected.map(keyword=>({keyword,serp:null}))],
  previous:previousRows.error?null:readRanksReport((previousRows.data?.[0] as {data?:unknown}|undefined)?.data),auction,localized:batch.localized,
 });
 const postedDay=batch.postedAt.slice(0,10);
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:RANKS_PROVIDER,metric_key:RANKS_WEEKLY,period_start:postedDay,period_end:postedDay,data:report,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('competitor ranks write');
 await drop();
 if(deps.alerts)await deps.alerts(target.clientId,report).catch(()=>undefined);
 await writeAudit(ACTOR,{action:'competitor_ranks.collected',resource_type:'client',resource_id:target.clientId,metadata:{searches:report.searches,measured,auction:auction.status}}).catch(()=>undefined);
 return {kind:'saved'};
}
