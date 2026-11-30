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
import {COMPETITION_PROVIDER,competitionTarget,dataForSeoCodes,findClient,readDataForSeoResults,type LocalTarget} from '@/lib/local-competition/model';
import {GEOGRID_PROVIDER,buildGeogrid,geogridCenter,geogridDue,geogridKey,geogridKeywords,geogridPoints} from './model';

const ACTOR:Actor={kind:'system',worker:'local-geogrid-weekly'};
const FAILURE_ACTION='local_geogrid.collect_failed';
const CONCURRENCY=7;

export type LocalGeogridSummary={disabled?:'agent'|'provider'|'budget';collected:number;failed:number;pending:number;points:number};
/** meter : garde-fou DataForSEO (plafond mensuel + journal des dépenses) ; absent = aucun suivi (tests). */
export type LocalGeogridDeps={db:SupabaseClient;transport:Pick<LocalCompetitionTransport,'dataforseo'>;meter?:DataForSeoMeter};
const MAPS_ENDPOINT='serp/google/maps/live/advanced',MAPS_TASK_USD=estimateTaskUsd('live',20);
export function productionLocalGeogridDeps():LocalGeogridDeps{
 const db=getSupabaseServerClient() as unknown as SupabaseClient;
 return {db,transport:localCompetitionTransport({dataforseoLogin:process.env.DATAFORSEO_LOGIN,dataforseoPassword:process.env.DATAFORSEO_PASSWORD}),meter:dataForSeoMeter(db)};
}

type ClientRow={id:string;name:string|null;company_name:string|null;activity:string|null;geographic_area:string|null;website:string|null};
type Candidate={target:LocalTarget;keyword:string;key:string;center:NonNullable<ReturnType<typeof geogridCenter>>};

// options.clientId : lancement manuel pour ce client seulement, sans attendre l'échéance (coût DataForSEO : confirmé par l'administrateur).
export async function runLocalGeogridTick(now=new Date(),deps:LocalGeogridDeps=productionLocalGeogridDeps(),options:{clientId?:string}={}):Promise<LocalGeogridSummary>{
 const summary:LocalGeogridSummary={collected:0,failed:0,pending:0,points:0};
 if(!deps.transport.dataforseo)return {...summary,disabled:'provider'};
 const agent=await getAgentByType('seo');
 if(!agent||!agent.enabled||agent.status!=='Actif')return {...summary,disabled:'agent'};
 const since=(days:number)=>new Date(now.getTime()-days*86_400_000).toISOString();
 const [clients,competition,queries,history,failures]=await Promise.all([
  deps.db.from('clients').select('id,name,company_name,activity,geographic_area,website').limit(500),
  deps.db.from('metric_snapshots').select('client_id,fetched_at,data').eq('provider',COMPETITION_PROVIDER).eq('metric_key','dataforseo-maps').gte('fetched_at',since(30)).order('fetched_at',{ascending:false}).limit(500),
  deps.db.from('metric_snapshots').select('client_id,fetched_at,queries:data->queries').eq('provider','search-console').eq('metric_key','performance').gte('fetched_at',since(60)).order('fetched_at',{ascending:false}).limit(200),
  deps.db.from('metric_snapshots').select('client_id,metric_key,fetched_at').eq('provider',GEOGRID_PROVIDER).gte('fetched_at',since(30)).limit(2000),
  deps.db.from('audit_logs').select('resource_id,metadata,created_at').eq('action',FAILURE_ACTION).gte('created_at',since(2)).order('created_at',{ascending:false}).limit(500),
 ]);
 if(clients.error||competition.error||history.error)throw Error('local geogrid read');
 const centerBy=new Map<string,ReturnType<typeof geogridCenter>>();
 for(const row of (competition.data??[]) as {client_id:string;data:unknown}[])if(!centerBy.has(row.client_id))centerBy.set(row.client_id,geogridCenter(row.data));
 const queriesBy=new Map<string,{query:string;impressions:number}[]>();
 for(const row of (queries.error?[]:(queries.data??[])) as {client_id:string;queries:unknown}[]){
  if(queriesBy.has(row.client_id))continue;
  queriesBy.set(row.client_id,(Array.isArray(row.queries)?row.queries:[]).flatMap(q=>{const r=q as {key?:unknown;impressions?:unknown};return typeof r?.key==='string'&&typeof r.impressions==='number'?[{query:r.key,impressions:r.impressions}]:[];}).slice(0,200));
 }
 const lastAt=new Map<string,string>(),lastFailure=new Map<string,string>();
 for(const row of (history.data??[]) as {client_id:string;metric_key:string;fetched_at:string}[]){const k=`${row.client_id}|${row.metric_key}`;if(!lastAt.has(k)||lastAt.get(k)!<row.fetched_at)lastAt.set(k,row.fetched_at);}
 // Échec le plus récent par recherche, quel que soit l'ordre de lecture : retenir un échec plus ancien relançait la
 // sonde centrale à chaque passage (toutes les 15 min) au lieu d'une fois par 24 h.
 for(const row of (failures.data??[]) as {resource_id:string|null;metadata:unknown;created_at:string}[]){const key=(row.metadata as {key?:unknown}|null)?.key;if(!row.resource_id||typeof key!=='string')continue;const k=`${row.resource_id}|${key}`;if(!lastFailure.has(k)||lastFailure.get(k)!<row.created_at)lastFailure.set(k,row.created_at);}
 const due:Candidate[]=[];
 for(const target of ((clients.data??[]) as ClientRow[]).map(competitionTarget)){
  const center=target?centerBy.get(target.clientId):null;
  if(!target||!center||(options.clientId&&target.clientId!==options.clientId))continue;
  for(const keyword of geogridKeywords({activity:target.activity,company:target.company,queries:queriesBy.get(target.clientId)??[]})){
   const key=geogridKey(keyword),k=`${target.clientId}|${key}`;
   if(Boolean(options.clientId)||geogridDue({lastAt:lastAt.get(k)??null,lastFailureAt:lastFailure.get(k)??null},now))due.push({target,keyword,key,center});
  }
 }
 summary.pending=Math.max(0,due.length-1);
 const next=due[0];
 if(!next)return summary;
 const points=geogridPoints(next.center);
 // Plafond DataForSEO : la grille entière doit tenir dans le budget restant du mois, sinon rien n'est lancé.
 if(deps.meter&&!(await deps.meter.reserve({agent:'seo',step:'local_geogrid',clientId:next.target.clientId,estimateUsd:MAPS_TASK_USD*points.length})))return {...summary,disabled:'budget'};
 const ranks:(number|null|undefined)[]=new Array(points.length).fill(undefined);
 let codes:(ReturnType<typeof dataForSeoCodes>&{empty:number})|null=null;
 const spend={tasks:0,usd:0,estimated:false};
 const record=async()=>{if(deps.meter&&spend.tasks)await deps.meter.record({agent:'seo',step:'local_geogrid',clientId:next.target.clientId,endpoint:MAPS_ENDPOINT,mode:'live',tasks:spend.tasks,costUsd:spend.usd,estimated:spend.estimated});};
 const probe=async(index:number)=>{
  const response=await deps.transport.dataforseo!({keyword:next.keyword,coordinate:points[index]}).catch(()=>null);
  if(response?.status===200){const cost=responseCostUsd(response.body);spend.tasks++;spend.usd+=cost??MAPS_TASK_USD;if(cost===null)spend.estimated=true;}
  const results=response?.status===200?readDataForSeoResults(response.body):null;
  // Aucune fiche du tout depuis ce point (pas même un concurrent) : on ne sait rien, le point est « non relevé »,
  // jamais « fiche absente ».
  if(results?.length){ranks[index]=findClient(results,next.target)?.rank??null;return true;}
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
 const grid=buildGeogrid({keyword:next.keyword,center:next.center,ranks,now});
 summary.points=points.length-grid.failed.length;
 if(grid.failed.length>points.length/2){summary.failed++;await writeAudit(ACTOR,{action:FAILURE_ACTION,resource_type:'client',resource_id:next.target.clientId,metadata:{key:next.key,failed:grid.failed.length,...(codes??{})}}).catch(()=>undefined);return summary;}
 const today=now.toISOString().slice(0,10);
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:next.target.clientId,provider:GEOGRID_PROVIDER,metric_key:next.key,period_start:today,period_end:today,data:grid,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('local geogrid write');
 summary.collected++;
 return summary;
}
