import 'server-only';
// Positions Google (Agent SEO, étape « organic_rank ») pour les clients dont le suivi est activé (client_rank_tracking).
// Un client dû par passage : chaque semaine, ses recherches suivies (10 au plus) sont relevées dans les 20 premiers
// résultats Google (lecture arrêtée dès que son site est trouvé), avec le bloc AI Overview ; une fois par mois, ses
// 3 premières recherches sont posées à Google AI Mode. Chaque lot respecte le plafond DataForSEO du mois.
// Stockage : metric_snapshots (providers organic-rank et ai-mode). Un recul net ouvre un incident et une recommandation.
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {writeAudit} from '@/lib/core/audit';
import type {Actor} from '@/lib/core/actor';
import {clientContextDenied,getAgentByType,openIncident,recordRecommendation,resolveIncident} from '@/lib/agents/outputs';
import {competitionKeyword,competitionTarget,hostOf,type LocalTarget} from '@/lib/local-competition/model';
import {organicRankTransport,type OrganicRankTransport} from '@/lib/integrations/organic-rank';
import {dataForSeoMeter,type DataForSeoMeter} from '@/lib/dataforseo/ledger';
import {estimateTaskUsd,responseCostUsd} from '@/lib/dataforseo/budget';
import {
 AI_MODE_INTERVAL_DAYS,AI_MODE_KEYWORDS,AI_MODE_METRIC,AI_MODE_PROVIDER,RANK_INTERVAL_DAYS,RANK_METRIC,RANK_PROVIDER,
 due,dropFingerprint,invalidField,rankDrops,rankKeywords,readAiMode,readOrganicRank,readRankSettings,readRankSnapshot,
 type AiModeSnapshot,type RankRow,type RankSettings,type RankSnapshot,
} from './model';

const ACTOR:Actor={kind:'system',worker:'organic-rank-weekly'};
export const RANK_FAILURE_ACTION='organic_rank.failed';
export const RANK_SETTINGS_TABLE='client_rank_tracking';
export const RANK_MIGRATION='20261231100000_rank_tracking';
const ORGANIC_TASK_USD=estimateTaskUsd('live',20);
/** Prix AI Mode non publié dans nos sources : réservation prudente ; le coût réel renvoyé est journalisé. */
const AI_MODE_TASK_USD=0.01;
const missingTable=(error:unknown)=>{const e=error as {code?:string;message?:string}|null;return e?.code==='42P01'||e?.code==='PGRST205'||/could not find the table|does not exist/i.test(e?.message??'');};

export type OrganicRankSummary={disabled?:'agent'|'provider'|'not_installed'|'budget';checked:number;failed:number;pending:number;keywords:number;aiMode:number;alerts:number;resolved:number};
export type OrganicRankDeps={db:SupabaseClient;transport:OrganicRankTransport|null;meter?:DataForSeoMeter};
export function productionOrganicRankDeps():OrganicRankDeps{
 const db=getSupabaseServerClient() as unknown as SupabaseClient;
 return {db,transport:organicRankTransport({login:process.env.DATAFORSEO_LOGIN,password:process.env.DATAFORSEO_PASSWORD}),meter:dataForSeoMeter(db)};
}

type ClientRow={id:string;name:string|null;company_name:string|null;activity:string|null;geographic_area:string|null;website:string|null};
/** Client local : recherche principale « métier ville ». Client national (zone « France ») : le métier seul. Site requis. */
function rankTarget(client:ClientRow):RankTarget|null{
 const local=competitionTarget(client);
 if(local)return local.domain?{...local,domain:local.domain,main:competitionKeyword(local)}:null;
 const domain=hostOf(client.website),company=(client.company_name||client.name||'').trim(),activity=(client.activity??'').trim();
 if(!domain||!company||activity.length<3)return null;
 return {clientId:client.id,company:company.slice(0,80),activity:activity.slice(0,60),city:'',domain,main:activity.slice(0,60).toLowerCase()};
}
type RankTarget=LocalTarget&{domain:string;main:string};
type Candidate={target:RankTarget;settings:RankSettings;organic:boolean;aiMode:boolean;lastAt:string};

// options.clientId : lancement manuel pour ce client (suivi activé requis), sans attendre l'échéance des positions.
export async function runOrganicRankTick(now=new Date(),deps:OrganicRankDeps=productionOrganicRankDeps(),options:{clientId?:string}={}):Promise<OrganicRankSummary>{
 const summary:OrganicRankSummary={checked:0,failed:0,pending:0,keywords:0,aiMode:0,alerts:0,resolved:0};
 if(!deps.transport)return {...summary,disabled:'provider'};
 const agent=await getAgentByType('seo');
 if(!agent||!agent.enabled||agent.status!=='Actif')return {...summary,disabled:'agent'};
 const since=(days:number)=>new Date(now.getTime()-days*86_400_000).toISOString();
 const settings=await deps.db.from(RANK_SETTINGS_TABLE).select('client_id,enabled,keywords').eq('enabled',true).limit(500);
 if(settings.error){if(missingTable(settings.error))return {...summary,disabled:'not_installed'};throw Error('rank settings read');}
 const enabled=new Map(((settings.data??[]) as {client_id:string}[]).map(row=>[row.client_id,readRankSettings(row)]));
 if(!enabled.size)return summary;
 const ids=[...enabled.keys()];
 const [clients,history,failures]=await Promise.all([
  deps.db.from('clients').select('id,name,company_name,activity,geographic_area,website').in('id',ids).limit(500),
  deps.db.from('metric_snapshots').select('client_id,provider,fetched_at').in('provider',[RANK_PROVIDER,AI_MODE_PROVIDER]).in('client_id',ids).gte('fetched_at',since(60)).limit(2000),
  deps.db.from('audit_logs').select('resource_id,metadata,created_at').eq('action',RANK_FAILURE_ACTION).gte('created_at',since(2)).order('created_at',{ascending:false}).limit(500),
 ]);
 if(clients.error||history.error)throw Error('organic rank read');
 const latest=new Map<string,string>();
 const keep=(k:string,at:string)=>{if(!latest.has(k)||latest.get(k)!<at)latest.set(k,at);};
 for(const row of (history.data??[]) as {client_id:string;provider:string;fetched_at:string}[])keep(`${row.client_id}|${row.provider}`,row.fetched_at);
 for(const row of (failures.data??[]) as {resource_id:string|null;metadata:unknown;created_at:string}[]){const kind=(row.metadata as {kind?:unknown}|null)?.kind;if(row.resource_id&&typeof kind==='string')keep(`${row.resource_id}|fail:${kind}`,row.created_at);}
 const candidates:Candidate[]=[];
 for(const target of ((clients.data??[]) as ClientRow[]).map(rankTarget)){
  if(!target||(options.clientId&&target.clientId!==options.clientId))continue;
  const k=(p:string)=>latest.get(`${target.clientId}|${p}`)??null;
  const organic=Boolean(options.clientId)||due({lastAt:k(RANK_PROVIDER),lastFailureAt:k('fail:organic'),intervalDays:RANK_INTERVAL_DAYS},now);
  const aiMode=due({lastAt:k(AI_MODE_PROVIDER),lastFailureAt:k('fail:ai_mode'),intervalDays:AI_MODE_INTERVAL_DAYS},now);
  if(organic||aiMode)candidates.push({target,settings:enabled.get(target.clientId)!,organic,aiMode,lastAt:k(RANK_PROVIDER)??''});
 }
 candidates.sort((a,b)=>a.lastAt.localeCompare(b.lastAt));
 summary.pending=Math.max(0,candidates.length-1);
 const next=candidates[0];
 if(!next)return summary;
 const {target}=next;
 const [previousRow,queries]=await Promise.all([
  deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider',RANK_PROVIDER).order('fetched_at',{ascending:false}).limit(1),
  deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider','search-console').eq('metric_key','performance').order('fetched_at',{ascending:false}).limit(1),
 ]);
 const previous=previousRow.error?null:readRankSnapshot(previousRow.data?.[0]?.data);
 const keywords=rankKeywords({settings:next.settings,mainKeyword:target.main,queries:(queries.data?.[0] as {data?:{queries?:unknown}}|undefined)?.data?.queries,company:target.company});
 const today=now.toISOString().slice(0,10);

 if(next.organic){
  if(deps.meter&&!(await deps.meter.reserve({agent:'seo',step:'organic_rank',clientId:target.clientId,estimateUsd:ORGANIC_TASK_USD*keywords.length})))return {...summary,disabled:'budget'};
  const spend={tasks:0,usd:0,estimated:false};
  const bill=(response:{status:number;body:unknown}|null)=>{if(response?.status!==200)return;const cost=responseCostUsd(response.body);spend.tasks++;spend.usd+=cost??ORGANIC_TASK_USD;if(cost===null)spend.estimated=true;};
  const rows:RankRow[]=[];
  for(const keyword of keywords){
   let response=await deps.transport.organic({keyword,stopDomain:target.domain}).catch(()=>null);bill(response);
   // Paramètre d'arrêt refusé : une seule relecture complète, sans lui.
   if(response?.status===200&&invalidField(response.body)){response=await deps.transport.organic({keyword}).catch(()=>null);bill(response);}
   const read=response?.status===200?readOrganicRank(response.body,target.domain):null;
   const before=previous?.rows.find(row=>row.keyword===keyword&&!row.failed)??null;
   rows.push({keyword,rank:read?.rank??null,previous:before?.rank??null,url:read?.url??null,aiOverview:read?.aiOverview??null,failed:!read});
  }
  if(deps.meter&&spend.tasks)await deps.meter.record({agent:'seo',step:'organic_rank',clientId:target.clientId,endpoint:'serp/google/organic/live/advanced',mode:'live',tasks:spend.tasks,costUsd:spend.usd,estimated:spend.estimated});
  summary.keywords=rows.filter(row=>!row.failed).length;
  if(!summary.keywords){summary.failed++;await writeAudit(ACTOR,{action:RANK_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:'organic',keywords:keywords.length}}).catch(()=>undefined);}
  else{
   const snapshot:RankSnapshot={version:1,checkedAt:now.toISOString(),domain:target.domain,rows};
   const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:RANK_PROVIDER,metric_key:RANK_METRIC,period_start:today,period_end:today,data:snapshot,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
   if(saved.error)throw Error('organic rank write');
   summary.checked++;
   await alertDrops(deps.db,agent,target,rows,summary);
  }
 }

 if(next.aiMode&&deps.transport.aiMode){
  const asked=keywords.slice(0,AI_MODE_KEYWORDS);
  if(deps.meter&&!(await deps.meter.reserve({agent:'seo',step:'organic_rank',clientId:target.clientId,estimateUsd:AI_MODE_TASK_USD*asked.length})))return {...summary,disabled:summary.checked?undefined:'budget'};
  const spend={tasks:0,usd:0,estimated:false};
  const rows:AiModeSnapshot['rows']=[];
  for(const keyword of asked){
   const response=await deps.transport.aiMode(keyword).catch(()=>null);
   if(response?.status===200){const cost=responseCostUsd(response.body);spend.tasks++;spend.usd+=cost??AI_MODE_TASK_USD;if(cost===null)spend.estimated=true;}
   const read=response?.status===200?readAiMode(response.body,target.domain):null;
   rows.push({keyword,cited:read?.cited??null,sources:read?.sources??[]});
  }
  if(deps.meter&&spend.tasks)await deps.meter.record({agent:'seo',step:'organic_rank',clientId:target.clientId,endpoint:'serp/google/ai_mode/live/advanced',mode:'live',tasks:spend.tasks,costUsd:spend.usd,estimated:spend.estimated});
  if(rows.every(row=>row.cited===null)){summary.failed++;await writeAudit(ACTOR,{action:RANK_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{kind:'ai_mode',keywords:asked.length}}).catch(()=>undefined);}
  else{
   const snapshot:AiModeSnapshot={version:1,checkedAt:now.toISOString(),rows};
   const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:AI_MODE_PROVIDER,metric_key:AI_MODE_METRIC,period_start:today,period_end:today,data:snapshot,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
   if(saved.error)throw Error('ai mode write');
   summary.aiMode++;
  }
 }
 return summary;
}

// Recul net (sortie du top 10, ou 5 places perdues) : incident + recommandation à valider ; résolu quand la position revient.
async function alertDrops(db:SupabaseClient,agent:NonNullable<Awaited<ReturnType<typeof getAgentByType>>>,target:LocalTarget,rows:RankRow[],summary:OrganicRankSummary){
 const drops=rankDrops(rows);
 const canRecommend=(await clientContextDenied(agent,target.clientId).catch(()=>'illisible'))===null;
 for(const drop of drops){
  const title=`Position Google « ${drop.keyword} » : ${drop.from}ᵉ → ${drop.to===null?'au-delà de 20':`${drop.to}ᵉ`}`.slice(0,200);
  const incident=await openIncident(ACTOR,{clientId:target.clientId,agentId:agent.id,source:'seo',severity:drop.from<=3?'high':'medium',title,fingerprint:dropFingerprint(target.clientId,drop.keyword),details:{keyword:drop.keyword,from:drop.from,to:drop.to,source:'DataForSEO (Agent SEO)'}});
  if(!incident.created)continue;summary.alerts++;
  if(!canRecommend)continue;
  const recommendation=await recordRecommendation(ACTOR,{agentId:agent.id,clientId:target.clientId,title,severity:drop.from<=3?'high':'medium',
   reason:`Le site est passé de la ${drop.from}ᵉ place à ${drop.to===null?'au-delà de la 20ᵉ':`la ${drop.to}ᵉ`} sur Google pour « ${drop.keyword} ». Proposition : vérifier la page qui se positionnait (indexation, contenu modifié, vitesse) et comparer avec les pages passées devant.`,
   payload:{incident_id:incident.id,keyword:drop.keyword,from:drop.from,to:drop.to}});
  await db.from('incidents').update({recommendation_id:recommendation.id}).eq('id',incident.id);
 }
 const dropped=new Set(drops.map(drop=>drop.keyword));
 for(const row of rows)if(!row.failed&&!dropped.has(row.keyword))summary.resolved+=await resolveIncident(ACTOR,dropFingerprint(target.clientId,row.keyword));
}

/** Réglage du suivi pour un client (onglet Positions Google). keywords null = inchangées. */
export async function saveRankTracking(userId:string,clientId:string,input:{enabled:boolean;keywords:string[]|null},db:SupabaseClient=getSupabaseServerClient() as unknown as SupabaseClient):Promise<{ok:boolean;message:string}>{
 const row:Record<string,unknown>={client_id:clientId,enabled:input.enabled,updated_by:userId,updated_at:new Date().toISOString()};
 if(input.keywords)row.keywords=input.keywords;
 const {error}=await db.from(RANK_SETTINGS_TABLE).upsert(row,{onConflict:'client_id'});
 if(error)return {ok:false,message:missingTable(error)?`Suivi des positions non installé : appliquez la migration ${RANK_MIGRATION}.`:'Réglage non enregistré.'};
 return {ok:true,message:input.enabled?'Suivi des positions Google activé : premier relevé au prochain passage (15 min).':'Suivi des positions Google désactivé.'};
}
