import 'server-only';
// Classement quotidien par mot clé Google Ads (Agent Veille concurrence, étape « competitor_watch »). À chaque passage :
//  1) récupère les relevés déposés (lecture gratuite), archive le classement du jour et envoie l'alerte du jour
//     (cloche et push, catégorie keyword_rank) ;
//  2) dépose le relevé du jour d'un client dû : ses mots clés posés depuis chacune de ses villes cibles (1re page, mobile,
//     file standard DataForSEO, la moins chère : ≈ 0,0006 $ la recherche, 50 recherches au plus).
// Réglages par client : client_competitor_watch.ads_keywords / ads_cities (vides = rien n'est relevé).
// Archivé dans metric_snapshots (provider keyword-ranking). Rien n'est modifié chez le client ; aucune donnée inventée.
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {writeAudit} from '@/lib/core/audit';
import type {Actor} from '@/lib/core/actor';
import type {LocalTarget} from '@/lib/local-competition/model';
import {ranksTransport,type RanksTransport} from '@/lib/integrations/dataforseo-queue';
import {estimateTaskUsd,responseCostUsd} from '@/lib/dataforseo/budget';
import {dataForSeoMeter,type DataForSeoMeter} from '@/lib/dataforseo/ledger';
import {readPostResponse,type ProviderProblem} from '@/lib/competitor-ranks/model';
import {
 KEYWORD_RANKING_DAILY,KEYWORD_RANKING_FAILURE_ACTION,KEYWORD_RANKING_PENDING,KEYWORD_RANKING_PROVIDER,RANKING_DEPTH,RANKING_PENDING_MAX_HOURS,
 buildRankingReport,parisClock,rankingDue,rankingJobs,rankingNoticeKey,readRankingCities,readRankingKeywords,readRankingPending,readRankingReport,readRankingSerp,
 type RankingReport,type RankingSettings,type SerpEntry,
} from './model';

const ACTOR:Actor={kind:'system',worker:'keyword-ranking-daily'};
const TASK_USD=estimateTaskUsd('standard',RANKING_DEPTH);
export const RANKING_SETTINGS_TABLE='client_competitor_watch';

export type KeywordRankingSummary={posted:number;searches:number;collected:number;waiting:number;failed:number;alerts:number;capped?:boolean;problem?:ProviderProblem};
export type KeywordRankingDeps={db:SupabaseClient;transport:RanksTransport|null;meter?:DataForSeoMeter;
 /** Alerte du jour (cloche et push) ; absent = aucune notification (tests). */
 notify?:(clientId:string,report:RankingReport)=>Promise<unknown>;
};

export function productionKeywordRankingDeps(db?:SupabaseClient):KeywordRankingDeps{
 const client=db??getSupabaseServerClient() as unknown as SupabaseClient;
 return {db:client,transport:ranksTransport({login:process.env.DATAFORSEO_LOGIN,password:process.env.DATAFORSEO_PASSWORD}),meter:dataForSeoMeter(client),notify:(clientId,report)=>notifyRanking(client,clientId,report)};
}

const missing=(error:unknown)=>{const e=error as {code?:string;message?:string}|null;return e?.code==='42703'||e?.code==='42P01'||e?.code==='PGRST204'||e?.code==='PGRST205'||/ads_keywords|ads_cities|does not exist/i.test(e?.message??'');};

/** Réglages du classement de tous les clients (colonnes absentes tant que la migration n'est pas appliquée = aucun). */
export async function loadRankingSettings(db:SupabaseClient):Promise<Map<string,RankingSettings&{enabled:boolean}>>{
 const {data,error}=await db.from(RANKING_SETTINGS_TABLE).select('client_id,enabled,ads_keywords,ads_cities').limit(1000);
 if(error){if(missing(error))return new Map();throw Error('keyword ranking settings read');}
 return new Map(((data??[]) as {client_id:string;enabled?:boolean;ads_keywords?:unknown;ads_cities?:unknown}[])
  .map(row=>[row.client_id,{enabled:row.enabled!==false,keywords:readRankingKeywords(row.ads_keywords),cities:readRankingCities(row.ads_cities)}]));
}

export async function runKeywordRankingTick(now:Date,deps:KeywordRankingDeps,context:{targets:LocalTarget[];clientId?:string}):Promise<KeywordRankingSummary>{
 const summary:KeywordRankingSummary={posted:0,searches:0,collected:0,waiting:0,failed:0,alerts:0};
 if(!deps.transport)return summary;
 const [settings,pending,history,failures]=await Promise.all([
  loadRankingSettings(deps.db),
  deps.db.from('metric_snapshots').select('id,client_id,data').eq('provider',KEYWORD_RANKING_PROVIDER).eq('metric_key',KEYWORD_RANKING_PENDING).order('fetched_at',{ascending:true}).limit(20),
  deps.db.from('metric_snapshots').select('client_id,period_start').eq('provider',KEYWORD_RANKING_PROVIDER).eq('metric_key',KEYWORD_RANKING_DAILY).gte('fetched_at',new Date(now.getTime()-3*86_400_000).toISOString()).order('period_start',{ascending:false}).limit(500),
  deps.db.from('audit_logs').select('resource_id,created_at').eq('action',KEYWORD_RANKING_FAILURE_ACTION).gte('created_at',new Date(now.getTime()-86_400_000).toISOString()).limit(500),
 ]);
 if(pending.error||history.error)throw Error('keyword ranking read');
 const targetOf=new Map(context.targets.map(t=>[t.clientId,t]));
 const pendingRows=(pending.data??[]) as {id:string;client_id:string;data:unknown}[];
 // 1) Relevés déposés : trois clients au plus par passage.
 for(const row of pendingRows.slice(0,3)){
  const outcome=await collect(deps,row,targetOf.get(row.client_id)??null,now).catch(()=>({kind:'failed' as const,problem:'failed' as ProviderProblem}));
  if(outcome.kind==='waiting')summary.waiting++;
  else if(outcome.kind==='saved'){summary.collected++;summary.alerts+=outcome.alerts;}
  else{summary.failed++;summary.problem??=outcome.problem;await writeAudit(ACTOR,{action:KEYWORD_RANKING_FAILURE_ACTION,resource_type:'client',resource_id:row.client_id,metadata:{kind:outcome.problem,stage:'collect'}}).catch(()=>undefined);}
 }
 // 2) Dépôt du relevé du jour d'un client dû (un seul par passage).
 const lastDay=new Map<string,string>(),lastFailure=new Map<string,string>();
 for(const row of (history.data??[]) as {client_id:string;period_start:string}[])if(!lastDay.has(row.client_id))lastDay.set(row.client_id,row.period_start);
 for(const row of (failures.error?[]:failures.data??[]) as {resource_id:string|null;created_at:string}[])if(row.resource_id&&(!lastFailure.has(row.resource_id)||lastFailure.get(row.resource_id)!<row.created_at))lastFailure.set(row.resource_id,row.created_at);
 const busy=new Set(pendingRows.map(row=>row.client_id));
 const today=parisClock(now).day;
 const due=context.targets.filter(t=>{
  const s=settings.get(t.clientId);
  if(!s||!s.enabled||!s.keywords.length||!s.cities.length||busy.has(t.clientId))return false;
  if(context.clientId)return t.clientId===context.clientId&&lastDay.get(t.clientId)!==today;
  return rankingDue({lastDay:lastDay.get(t.clientId)??null,lastFailureAt:lastFailure.get(t.clientId)??null},now);
 }).sort((a,b)=>(lastDay.get(a.clientId)??'').localeCompare(lastDay.get(b.clientId)??''));
 const [target]=due;
 if(!target)return summary;
 const posted=await post(deps,target,settings.get(target.clientId)!,now).catch(()=>({ok:false as const,problem:'failed' as ProviderProblem}));
 if(posted.ok&&posted.capped){summary.capped=true;await writeAudit(ACTOR,{action:KEYWORD_RANKING_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:'capped',stage:'post'}}).catch(()=>undefined);return summary;}
 if(posted.ok){summary.posted++;summary.searches+=posted.searches;}
 else{summary.failed++;summary.problem??=posted.problem;await writeAudit(ACTOR,{action:KEYWORD_RANKING_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:posted.problem,stage:'post'}}).catch(()=>undefined);}
 return summary;
}

async function post(deps:KeywordRankingDeps,target:LocalTarget,settings:RankingSettings,now:Date):Promise<{ok:true;searches:number;capped?:boolean}|{ok:false;problem:ProviderProblem}>{
 const jobs=rankingJobs(settings);
 if(!jobs.length)return {ok:false,problem:'failed'};
 if(deps.meter&&!(await deps.meter.reserve({agent:'competitor-watch',step:'competitor_watch',clientId:target.clientId,estimateUsd:TASK_USD*jobs.length})))return {ok:true,searches:0,capped:true};
 const response=await deps.transport!.postAt(jobs,{depth:RANKING_DEPTH,device:'mobile'});
 const read=readPostResponse(response.status,response.body,jobs.map((_,i)=>String(i)));
 if(!read.ok)return read;
 const cost=responseCostUsd(response.body);
 if(deps.meter)await deps.meter.record({agent:'competitor-watch',step:'competitor_watch',clientId:target.clientId,endpoint:'serp/google/organic/task_post',mode:'standard',tasks:read.tasks.length,costUsd:cost??TASK_USD*read.tasks.length,estimated:cost===null}).catch(()=>undefined);
 const tasks=read.tasks.map(task=>{const job=jobs[Number(task.keyword)];return {id:task.id,k:job.k,c:job.c};});
 const day=parisClock(now).day;
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:KEYWORD_RANKING_PROVIDER,metric_key:KEYWORD_RANKING_PENDING,period_start:day,period_end:day,
  data:{version:1,day,postedAt:now.toISOString(),keywords:settings.keywords,cities:settings.cities,tasks},fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('keyword ranking pending write');
 return {ok:true,searches:tasks.length};
}

type Outcome={kind:'waiting'}|{kind:'saved';alerts:number}|{kind:'failed';problem:ProviderProblem};

async function collect(deps:KeywordRankingDeps,row:{id:string;client_id:string;data:unknown},target:LocalTarget|null,now:Date):Promise<Outcome>{
 const batch=readRankingPending(row.data);
 const drop=()=>deps.db.from('metric_snapshots').delete().eq('id',row.id);
 if(!batch||!target){await drop();return {kind:'failed',problem:'failed'};}
 const expired=now.getTime()-Date.parse(batch.postedAt)>=RANKING_PENDING_MAX_HOURS*3_600_000;
 const results:{k:number;c:number;entries:SerpEntry[]|null}[]=[];
 let waiting=0,noCredit=0;
 for(let i=0;i<batch.tasks.length;i+=10){
  await Promise.all(batch.tasks.slice(i,i+10).map(async task=>{
   const response=await deps.transport!.get(task.id).catch(()=>null);
   const read=response?readRankingSerp(response.status,response.body):{state:'failed' as const,noCredit:false};
   if(read.state==='pending'){waiting++;return;}
   if(read.state==='failed'&&read.noCredit)noCredit++;
   results.push({k:task.k,c:task.c,entries:read.state==='ready'?read.entries:null});
  }));
  // Encore en file : nouvel essai au passage suivant (lecture gratuite).
  if(waiting&&!expired)return {kind:'waiting'};
 }
 if(!results.some(r=>r.entries)){await drop();return {kind:'failed',problem:noCredit?'no_credit':'failed'};}
 const previous=await deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider',KEYWORD_RANKING_PROVIDER).eq('metric_key',KEYWORD_RANKING_DAILY).lt('period_start',batch.day).order('period_start',{ascending:false}).limit(1);
 const report=buildRankingReport({pending:batch,now,client:{name:target.company,domain:target.domain},results,previous:previous.error?null:readRankingReport((previous.data?.[0] as {data?:unknown}|undefined)?.data)});
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:KEYWORD_RANKING_PROVIDER,metric_key:KEYWORD_RANKING_DAILY,period_start:batch.day,period_end:batch.day,data:report,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('keyword ranking write');
 await drop();
 if(deps.notify)await deps.notify(target.clientId,report).catch(()=>undefined);
 await writeAudit(ACTOR,{action:'keyword_ranking.collected',resource_type:'client',resource_id:target.clientId,metadata:{searches:report.searches,keywords:report.keywords.length,alerts:report.alerts.length}}).catch(()=>undefined);
 return {kind:'saved',alerts:report.alerts.length};
}

export const rankingHref=(clientId:string)=>`/analytics?source=competition&client=${clientId}`;

/** Alerte du jour : une notification par client et par jour (cloche, liste, push selon les préférences). */
async function notifyRanking(db:SupabaseClient,clientId:string,report:RankingReport){
 await db.from('admin_notifications').upsert({event_key:rankingNoticeKey(report.day,report.alerts.length,clientId),category:'keyword_rank',href:rankingHref(clientId)},{onConflict:'event_key',ignoreDuplicates:true});
}

/** Lancement manuel du relevé du jour pour un client (si pas déjà fait aujourd'hui). */
export async function launchKeywordRanking(clientId:string,targets:LocalTarget[],now=new Date(),deps:KeywordRankingDeps=productionKeywordRankingDeps()){
 return runKeywordRankingTick(now,deps,{targets,clientId});
}
