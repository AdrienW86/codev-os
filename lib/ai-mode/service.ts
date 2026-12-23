import 'server-only';
// Visibilité dans Google AI Mode, ChatGPT, Gemini et Claude (Agent SEO, étape « ai_mode ») pour les clients dont le
// suivi est activé (client_ai_mode). Un client dû par passage, une fois par mois : ses 3 premières recherches sont posées
// à Google AI Mode et, sous forme de question, aux 3 assistants (DataForSEO LLM Responses, recherche web), dans le
// plafond DataForSEO du mois. Stockage : metric_snapshots (provider ai-mode). Rien n'est modifié chez le client.
// Les positions Google, AI Overview et les alertes de recul viennent du relevé hebdomadaire de la Veille concurrence.
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {writeAudit} from '@/lib/core/audit';
import type {Actor} from '@/lib/core/actor';
import {getAgentByType} from '@/lib/agents/outputs';
import {competitionKeyword,competitionTarget,hostOf} from '@/lib/local-competition/model';
import {RANKS_PROVIDER,RANKS_WEEKLY,readRanksReport} from '@/lib/competitor-ranks/model';
import {aiModeTransport,type AiModeTransport} from '@/lib/integrations/ai-mode';
import {assistantTransport,type AssistantTransport} from '@/lib/integrations/ai-assistants';
import {dataForSeoMeter,type DataForSeoMeter} from '@/lib/dataforseo/ledger';
import {responseCostUsd} from '@/lib/dataforseo/budget';
import {AI_MODE_INTERVAL_DAYS,AI_MODE_METRIC,AI_MODE_PROVIDER,ASSISTANTS,aiModeKeywords,assistantPrompt,due,pickAssistantModel,readAiMode,readAiModeSettings,readAssistant,type AiModeSettings,type AiModeSnapshot,type Assistant,type AssistantRead} from './model';

const ACTOR:Actor={kind:'system',worker:'ai-mode-monthly'};
export const AI_MODE_FAILURE_ACTION='ai_mode.failed';
export const AI_MODE_SETTINGS_TABLE='client_ai_mode';
export const AI_MODE_MIGRATION='20261231100000_ai_mode';
/** Prix AI Mode non publié dans nos sources : réservation prudente ; le coût réel renvoyé est journalisé. */
const AI_MODE_TASK_USD=0.01;
/** Assistant avec recherche web : frais DataForSEO + jetons et recherche web du fournisseur, réservation prudente. */
const ASSISTANT_TASK_USD=0.05;
const missingTable=(error:unknown)=>{const e=error as {code?:string;message?:string}|null;return e?.code==='42P01'||e?.code==='PGRST205'||/could not find the table|does not exist/i.test(e?.message??'');};

export type AiModeSummary={disabled?:'agent'|'provider'|'not_installed'|'budget';checked:number;failed:number;pending:number;cited:number;mentioned?:number};
export type AiModeDeps={db:SupabaseClient;transport:AiModeTransport|null;assistants?:AssistantTransport|null;meter?:DataForSeoMeter};
export function productionAiModeDeps():AiModeDeps{
 const db=getSupabaseServerClient() as unknown as SupabaseClient;
 const keys={login:process.env.DATAFORSEO_LOGIN,password:process.env.DATAFORSEO_PASSWORD};
 return {db,transport:aiModeTransport(keys),assistants:assistantTransport(keys),meter:dataForSeoMeter(db)};
}

type ClientRow={id:string;name:string|null;company_name:string|null;activity:string|null;geographic_area:string|null;website:string|null};
type Target={clientId:string;domain:string;main:string;city:string|null;names:string[]};
/** Client local : recherche principale « métier ville ». Client national (zone « France ») : le métier seul. Site requis. */
function aiModeTarget(client:ClientRow):Target|null{
 const local=competitionTarget(client);
 const names=[...new Set([client.company_name,client.name].map(v=>(v??'').trim()).filter(v=>v.length>=4))];
 if(local)return local.domain?{clientId:client.id,domain:local.domain,main:competitionKeyword(local),city:local.city,names}:null;
 const domain=hostOf(client.website),activity=(client.activity??'').trim();
 if(!domain||activity.length<3)return null;
 return {clientId:client.id,domain,main:activity.slice(0,60).toLowerCase(),city:null,names};
}

// options.clientId : lancement manuel pour ce client (suivi activé requis), sans attendre l'échéance du mois.
export async function runAiModeTick(now=new Date(),deps:AiModeDeps=productionAiModeDeps(),options:{clientId?:string}={}):Promise<AiModeSummary>{
 const summary:AiModeSummary={checked:0,failed:0,pending:0,cited:0};
 if(!deps.transport)return {...summary,disabled:'provider'};
 const agent=await getAgentByType('seo');
 if(!agent||!agent.enabled||agent.status!=='Actif')return {...summary,disabled:'agent'};
 const since=(days:number)=>new Date(now.getTime()-days*86_400_000).toISOString();
 const settings=await deps.db.from(AI_MODE_SETTINGS_TABLE).select('client_id,enabled,keywords').eq('enabled',true).limit(500);
 if(settings.error){if(missingTable(settings.error))return {...summary,disabled:'not_installed'};throw Error('ai mode settings read');}
 const enabled=new Map(((settings.data??[]) as {client_id:string}[]).map(row=>[row.client_id,readAiModeSettings(row)]));
 if(!enabled.size)return summary;
 const ids=[...enabled.keys()];
 const [clients,history,failures]=await Promise.all([
  deps.db.from('clients').select('id,name,company_name,activity,geographic_area,website').in('id',ids).limit(500),
  deps.db.from('metric_snapshots').select('client_id,fetched_at').eq('provider',AI_MODE_PROVIDER).in('client_id',ids).gte('fetched_at',since(60)).limit(2000),
  deps.db.from('audit_logs').select('resource_id,created_at').eq('action',AI_MODE_FAILURE_ACTION).gte('created_at',since(2)).limit(500),
 ]);
 if(clients.error||history.error)throw Error('ai mode read');
 const lastAt=new Map<string,string>(),lastFailure=new Map<string,string>();
 const keep=(map:Map<string,string>,k:string|null,at:string)=>{if(k&&(!map.has(k)||map.get(k)!<at))map.set(k,at);};
 for(const row of (history.data??[]) as {client_id:string;fetched_at:string}[])keep(lastAt,row.client_id,row.fetched_at);
 for(const row of (failures.data??[]) as {resource_id:string|null;created_at:string}[])keep(lastFailure,row.resource_id,row.created_at);
 const candidates=((clients.data??[]) as ClientRow[]).map(aiModeTarget).filter((t):t is Target=>Boolean(t)&&(!options.clientId||t!.clientId===options.clientId))
  .filter(t=>Boolean(options.clientId)||due({lastAt:lastAt.get(t.clientId)??null,lastFailureAt:lastFailure.get(t.clientId)??null,intervalDays:AI_MODE_INTERVAL_DAYS},now))
  .sort((a,b)=>(lastAt.get(a.clientId)??'').localeCompare(lastAt.get(b.clientId)??''));
 summary.pending=Math.max(0,candidates.length-1);
 const [target]=candidates;
 if(!target)return summary;
 const ranks=await deps.db.from('metric_snapshots').select('data').eq('client_id',target.clientId).eq('provider',RANKS_PROVIDER).eq('metric_key',RANKS_WEEKLY).order('fetched_at',{ascending:false}).limit(1);
 const report=ranks.error?null:readRanksReport((ranks.data?.[0] as {data?:unknown}|undefined)?.data);
 const keywords=aiModeKeywords({settings:enabled.get(target.clientId) as AiModeSettings,tracked:report?.keywords.map(row=>row.keyword)??[],main:target.main});
 if(!keywords.length)return summary;
 const engines=deps.assistants?ASSISTANTS.length:0;
 if(deps.meter&&!(await deps.meter.reserve({agent:'seo',step:'ai_mode',clientId:target.clientId,estimateUsd:Math.round((AI_MODE_TASK_USD+ASSISTANT_TASK_USD*engines)*keywords.length*100)/100})))return {...summary,disabled:'budget'};
 const spend={tasks:0,usd:0,estimated:false};
 const rows:AiModeSnapshot['rows']=[];
 // Assistants interrogés en parallèle du relevé AI Mode (réponses avec recherche web : plusieurs dizaines de secondes).
 const assistantsDone=deps.assistants?askAssistants(deps.assistants,deps.meter,target,keywords):Promise.resolve(new Map<string,Partial<Record<Assistant,AssistantRead|null>>>());
 for(const keyword of keywords){
  const response=await deps.transport.ask(keyword).catch(()=>null);
  if(response?.status===200){const cost=responseCostUsd(response.body);spend.tasks++;spend.usd+=cost??AI_MODE_TASK_USD;if(cost===null)spend.estimated=true;}
  const read=response?.status===200?readAiMode(response.body,target.domain):null;
  rows.push({keyword,cited:read?.cited??null,sources:read?.sources??[]});
 }
 if(deps.meter&&spend.tasks)await deps.meter.record({agent:'seo',step:'ai_mode',clientId:target.clientId,endpoint:'serp/google/ai_mode/live/advanced',mode:'live',tasks:spend.tasks,costUsd:spend.usd,estimated:spend.estimated}).catch(()=>undefined);
 const answers=await assistantsDone;
 if(deps.assistants)for(const row of rows)row.assistants=answers.get(row.keyword)??{};
 const assistantReads=rows.flatMap(row=>Object.values(row.assistants??{}));
 if(rows.every(row=>row.cited===null)&&assistantReads.every(read=>!read)){
  summary.failed++;
  await writeAudit(ACTOR,{action:AI_MODE_FAILURE_ACTION,resource_type:'client',resource_id:target.clientId,metadata:{keywords:keywords.length}}).catch(()=>undefined);
  return summary;
 }
 const today=now.toISOString().slice(0,10);
 const snapshot:AiModeSnapshot={version:1,checkedAt:now.toISOString(),domain:target.domain,rows};
 const saved=await deps.db.from('metric_snapshots').upsert({client_id:target.clientId,provider:AI_MODE_PROVIDER,metric_key:AI_MODE_METRIC,period_start:today,period_end:today,data:snapshot,fetched_at:now.toISOString()},{onConflict:'client_id,provider,metric_key,period_start,period_end'});
 if(saved.error)throw Error('ai mode write');
 summary.checked++;summary.cited=rows.filter(row=>row.cited).length;
 summary.mentioned=assistantReads.filter(read=>read?.mentioned||read?.cited).length;
 return summary;
}

/**
 * Chaque recherche posée en question à ChatGPT, Gemini et Claude (recherche web). Modèle choisi une fois par assistant
 * dans la liste DataForSEO (gamme courante, jamais les modèles chers). Assistant indisponible = null pour ses lignes.
 * Dépense réelle journalisée par assistant.
 */
async function askAssistants(transport:AssistantTransport,meter:DataForSeoMeter|undefined,target:Target,keywords:string[]):Promise<Map<string,Partial<Record<Assistant,AssistantRead|null>>>>{
 const out=new Map<string,Partial<Record<Assistant,AssistantRead|null>>>(keywords.map(keyword=>[keyword,{}]));
 await Promise.all(ASSISTANTS.map(async engine=>{
  const model=await transport.models(engine).then(r=>r.status===200?pickAssistantModel(engine,r.body):null).catch(()=>null);
  const spend={tasks:0,usd:0,estimated:false};
  await Promise.all(keywords.map(async keyword=>{
   let read:AssistantRead|null=null;
   if(model){
    const response=await transport.ask({engine,model,prompt:assistantPrompt(keyword),city:target.city}).catch(()=>null);
    if(response?.status===200){const cost=responseCostUsd(response.body);spend.tasks++;spend.usd+=cost??ASSISTANT_TASK_USD;if(cost===null)spend.estimated=true;read=readAssistant(response.body,{domain:target.domain,names:target.names});}
   }
   out.get(keyword)![engine]=read;
  }));
  if(meter&&spend.tasks)await meter.record({agent:'seo',step:'ai_mode',clientId:target.clientId,endpoint:`ai_optimization/${engine}/llm_responses/live`,mode:'live',tasks:spend.tasks,costUsd:spend.usd,estimated:spend.estimated}).catch(()=>undefined);
 }));
 return out;
}

/** Réglage du suivi AI Mode pour un client (onglet Visibilité IA). keywords null = inchangées. */
export async function saveAiModeTracking(userId:string,clientId:string,input:{enabled:boolean;keywords:string[]|null},db:SupabaseClient=getSupabaseServerClient() as unknown as SupabaseClient):Promise<{ok:boolean;message:string}>{
 const row:Record<string,unknown>={client_id:clientId,enabled:input.enabled,updated_by:userId,updated_at:new Date().toISOString()};
 if(input.keywords)row.keywords=input.keywords;
 const {error}=await db.from(AI_MODE_SETTINGS_TABLE).upsert(row,{onConflict:'client_id'});
 if(error)return {ok:false,message:missingTable(error)?`Suivi AI Mode non installé : appliquez la migration ${AI_MODE_MIGRATION}.`:'Réglage non enregistré.'};
 return {ok:true,message:input.enabled?'Suivi AI Mode activé : premier relevé au prochain passage (15 min).':'Suivi AI Mode désactivé.'};
}
