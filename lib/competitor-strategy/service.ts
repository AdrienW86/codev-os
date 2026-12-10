import 'server-only';
// Agent Stratège concurrence (lot 1), étape « competitor_strategy » portée par l'Agent SEO : dès qu'une nouvelle carte
// Google Maps existe pour un client, son plan d'attaque est recalculé (un client par passage). Les points de la carte
// reçoivent leur commune par l'API Géo de l'État (gratuite, sans clé), mémorisée dans le plan tant que la carte ne
// bouge pas. Aucun coût DataForSEO ni IA ; aucune action externe. Stockage : metric_snapshots (provider
// competitor-strategy, clé weekly), aucune migration.
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {writeAudit} from '@/lib/core/audit';
import type {Actor} from '@/lib/core/actor';
import {getAgentByType} from '@/lib/agents/outputs';
import {COMPETITION_PROVIDER} from '@/lib/local-competition/model';
import {GEOGRID_PROVIDER,geogridKey,geogridKeywords,readGeogrid,type GeogridSnapshot} from '@/lib/local-geogrid/model';
import {STRATEGY_KEY,STRATEGY_PROVIDER,buildStrategy,gridPoints,pointKey,readCommune,readStrategy,strategyDue,type Commune,type StrategyReport} from './model';

const ACTOR:Actor={kind:'system',worker:'competitor-strategy'};
export const STRATEGY_FAILURE_ACTION='competitor_strategy.failed';
const GEO_API='https://geo.api.gouv.fr/communes';
const CONCURRENCY=7;

export type CommuneLookup=(point:{lat:number;lng:number})=>Promise<Commune|null>;
export type CompetitorStrategyDeps={db:SupabaseClient;lookup:CommuneLookup};
export type CompetitorStrategySummary={disabled?:'agent';planned:number;failed:number;lookups:number;targets?:number};

/** Commune d'un point (API Géo) ; null si la réponse est vide (mer, frontière). Lève une erreur si l'API ne répond pas. */
export const geoApiLookup:CommuneLookup=async(point)=>{
 const url=`${GEO_API}?lat=${point.lat.toFixed(5)}&lon=${point.lng.toFixed(5)}&fields=nom,code&format=json`;
 const response=await fetch(url,{signal:AbortSignal.timeout(5000),headers:{accept:'application/json'}});
 if(!response.ok)throw Error(`geo api ${response.status}`);
 return readCommune(await response.json());
};
export function productionCompetitorStrategyDeps():CompetitorStrategyDeps{return {db:getSupabaseServerClient() as unknown as SupabaseClient,lookup:geoApiLookup};}

type Row={client_id:string;metric_key?:string;fetched_at:string;data:unknown};

export async function runCompetitorStrategyTick(now=new Date(),deps:CompetitorStrategyDeps=productionCompetitorStrategyDeps(),options:{clientId?:string}={}):Promise<CompetitorStrategySummary>{
 const summary:CompetitorStrategySummary={planned:0,failed:0,lookups:0};
 const agent=await getAgentByType('seo');
 if(!agent||!agent.enabled||agent.status!=='Actif')return {...summary,disabled:'agent'};
 const since=(days:number)=>new Date(now.getTime()-days*86_400_000).toISOString();
 const scoped=<T,>(query:T)=>options.clientId?(query as unknown as {eq:(c:string,v:string)=>T}).eq('client_id',options.clientId):query;
 const [grids,plans,failures]=await Promise.all([
  scoped(deps.db.from('metric_snapshots').select('client_id,metric_key,fetched_at').eq('provider',GEOGRID_PROVIDER).gte('fetched_at',since(14)).order('fetched_at',{ascending:false}).limit(1000)),
  scoped(deps.db.from('metric_snapshots').select('client_id,fetched_at').eq('provider',STRATEGY_PROVIDER).eq('metric_key',STRATEGY_KEY).gte('fetched_at',since(60)).order('fetched_at',{ascending:false}).limit(500)),
  deps.db.from('audit_logs').select('resource_id,created_at').eq('action',STRATEGY_FAILURE_ACTION).gte('created_at',since(1)).order('created_at',{ascending:false}).limit(200),
 ]);
 if(grids.error||plans.error)throw Error('competitor strategy read');
 const first=(rows:{client_id:string;fetched_at:string}[])=>{const m=new Map<string,string>();for(const r of rows)if(!m.has(r.client_id))m.set(r.client_id,r.fetched_at);return m;};
 const lastGrid=first((grids.data??[]) as Row[]),lastPlan=first((plans.data??[]) as Row[]);
 const lastFailure=new Map<string,string>();
 for(const r of (failures.error?[]:(failures.data??[])) as {resource_id:string|null;created_at:string}[])if(r.resource_id&&!lastFailure.has(r.resource_id))lastFailure.set(r.resource_id,r.created_at);
 const clientId=[...lastGrid.keys()].find(id=>options.clientId?id===options.clientId:strategyDue({lastPlanAt:lastPlan.get(id)??null,lastGridAt:lastGrid.get(id)??null,lastFailureAt:lastFailure.get(id)??null},now));
 if(!clientId)return summary;
 try{
  const report=await planClient(clientId,now,deps,summary);
  summary.planned=1;summary.targets=report.targets.length;
  await writeAudit(ACTOR,{action:'competitor_strategy.planned',resource_type:'client',resource_id:clientId,metadata:{keywords:report.keywords.length,targets:report.targets.length,gaps:report.gaps.map(g=>g.code),lookups:summary.lookups}}).catch(()=>undefined);
 }catch(error){
  summary.failed=1;
  await writeAudit(ACTOR,{action:STRATEGY_FAILURE_ACTION,resource_type:'client',resource_id:clientId,metadata:{kind:error instanceof Error?error.message.slice(0,80):'unknown'}}).catch(()=>undefined);
 }
 return summary;
}

async function planClient(clientId:string,now:Date,deps:CompetitorStrategyDeps,summary:CompetitorStrategySummary):Promise<StrategyReport>{
 const since=new Date(now.getTime()-14*86_400_000).toISOString();
 const [client,grids,previous,competition,settings]=await Promise.all([
  deps.db.from('clients').select('id,name,company_name').eq('id',clientId).maybeSingle(),
  deps.db.from('metric_snapshots').select('metric_key,fetched_at,data').eq('client_id',clientId).eq('provider',GEOGRID_PROVIDER).gte('fetched_at',since).order('fetched_at',{ascending:false}).limit(30),
  deps.db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',STRATEGY_PROVIDER).eq('metric_key',STRATEGY_KEY).order('fetched_at',{ascending:false}).limit(1),
  deps.db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',COMPETITION_PROVIDER).eq('metric_key','dataforseo-maps').order('fetched_at',{ascending:false}).limit(1),
  deps.db.from('client_competitor_watch').select('*').eq('client_id',clientId).maybeSingle(),
 ]);
 if(client.error||!client.data||grids.error)throw Error('read');
 // Recherches choisies à la main : seules leurs cartes comptent (comme l'onglet Local).
 const chosen=settings.error?null:(settings.data as {map_keywords?:unknown}|null)?.map_keywords;
 const manual=new Set(Array.isArray(chosen)?geogridKeywords({activity:'x',company:'',queries:[],manual:chosen.filter((k):k is string=>typeof k==='string')}).map(geogridKey):[]);
 const latest:GeogridSnapshot[]=[];
 const seen=new Set<string>();
 for(const row of (grids.data??[]) as {metric_key:string;data:unknown}[]){
  if(seen.has(row.metric_key)||(manual.size&&!manual.has(row.metric_key)))continue;
  seen.add(row.metric_key);
  const grid=readGeogrid(row.data);if(grid)latest.push(grid);
 }
 if(!latest.length)throw Error('no_grid');
 const memory=readStrategy((previous.data?.[0] as {data?:unknown}|undefined)?.data)?.communes??{};
 const known=new Map<string,Commune|null>(Object.entries(memory));
 const missing=[...new Set(latest.flatMap(grid=>gridPoints(grid).map(pointKey)))].filter(key=>!known.has(key));
 // Communes manquantes : API Géo, 7 à la fois. Un point en échec reste inconnu (secteur) et sera redemandé au prochain plan.
 let failedLookups=0;
 for(let i=0;i<missing.length;i+=CONCURRENCY){
  await Promise.all(missing.slice(i,i+CONCURRENCY).map(async key=>{
   const [lat,lng]=key.split(',').map(Number);
   try{known.set(key,await deps.lookup({lat,lng}));summary.lookups++;}catch{failedLookups++;}
  }));
 }
 if(missing.length&&failedLookups===missing.length&&!Object.keys(memory).length)throw Error('geo_unavailable');
 const competitor=(competition.error?null:(competition.data?.[0] as {data?:unknown}|undefined)?.data) as {client?:{reviews?:unknown;rating?:unknown}|null}|null|undefined;
 const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;
 const report=buildStrategy({
  grids:latest.map(grid=>({grid,communes:gridPoints(grid).map(p=>known.get(pointKey(p))??null)})),
  clientName:client.data.company_name||client.data.name||'',now,
  client:competitor?.client?{reviews:num(competitor.client.reviews),rating:num(competitor.client.rating)}:null,
 });
 // Points en échec : non mémorisés, pour être redemandés au prochain plan.
 for(const key of missing)if(!known.has(key))delete report.communes[key];
 const today=now.toISOString().slice(0,10);
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:clientId,provider:STRATEGY_PROVIDER,metric_key:STRATEGY_KEY,period_start:today,period_end:today,data:report,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('save');
 return report;
}

/** Dernier plan d'un client (lecture seule) ; null si aucun ou illisible. */
export async function latestStrategy(clientId:string,db:SupabaseClient=getSupabaseServerClient() as unknown as SupabaseClient):Promise<{report:StrategyReport;fetchedAt:string}|null>{
 const {data,error}=await db.from('metric_snapshots').select('fetched_at,data').eq('client_id',clientId).eq('provider',STRATEGY_PROVIDER).eq('metric_key',STRATEGY_KEY).order('fetched_at',{ascending:false}).limit(1);
 if(error||!data?.[0])return null;
 const report=readStrategy((data[0] as {data:unknown}).data);
 return report?{report,fetchedAt:(data[0] as {fetched_at:string}).fetched_at}:null;
}
