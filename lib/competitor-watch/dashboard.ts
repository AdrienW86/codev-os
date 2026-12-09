import 'server-only';
// Onglet « Concurrence » de Données et performances : dernier rapport de veille du client, ses réglages et ce qui
// manque pour qu'il tourne. Lecture seule ; rien relevé = état vide expliqué, jamais un rapport inventé.
import type {SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {competitionTarget} from '@/lib/local-competition/model';
import {WATCH_PROVIDER,readSettings,readWatchReport,type WatchReport,type WatchSettings} from './model';
import {WATCH_SETTINGS_TABLE} from './service';
import {RANKS_PENDING,RANKS_PROVIDER,RANKS_WEEKLY,readBalance,readRanksReport,type ProviderProblem,type RanksReport} from '@/lib/competitor-ranks/model';
import {RANKS_FAILURE_ACTION} from '@/lib/competitor-ranks/service';
import {ranksTransport} from '@/lib/integrations/dataforseo-queue';
import {ADS_MAP_PENDING,ADS_MAP_PROVIDER,ADS_MAP_REPORT,readAdsMap,type AdsMapReport} from '@/lib/ads-map/model';
import {ADS_MAP_FAILURE_ACTION} from '@/lib/ads-map/service';

export type CompetitorWatchDashboard={
 report:WatchReport|null;previous:{at:string;findings:number}[];settings:WatchSettings;settingsInstalled:boolean;
 /** Raison pour laquelle le client n'est pas suivi (null = suivi). */
 ineligible:string|null;dataforseo:boolean;
 /** Suivi hebdomadaire des positions Google et annonces (dernier relevé, état du relevé en cours, solde DataForSEO). */
 ranks:{report:RanksReport|null;pendingSince:string|null;lastFailure:{at:string;kind:ProviderProblem|'capped'|'other'}|null;balance:number|null};
 /** Carte des annonces Google (dernière carte, relevé en cours, campagne Google Ads du client sur la semaine relevée la plus récente). */
 adsMap:{report:AdsMapReport|null;pendingSince:string|null;lastFailure:{at:string;kind:string}|null;campaign:{periodStart:string;periodEnd:string;cost:number;clicks:number;impressions:number;conversions:number;campaigns:number}|null};
};
const missingColumn=(error:unknown)=>{const e=error as {code?:string;message?:string}|null;return e?.code==='42703'||e?.code==='PGRST204'||/map_keywords/i.test(e?.message??'');};
const missingTable=(error:unknown)=>{const e=error as {code?:string;message?:string}|null;return e?.code==='42P01'||e?.code==='PGRST205'||/could not find the table|does not exist/i.test(e?.message??'');};

export async function getCompetitorWatchDashboard(clientId:string):Promise<CompetitorWatchDashboard>{
 const db=getSupabaseServerClient() as unknown as SupabaseClient;
 const [client,reports,settings,weekly,pending,failure,balance,adsMap,adsPending,adsFailure,adsWeek]=await Promise.all([
  db.from('clients').select('id,name,company_name,activity,geographic_area,website').eq('id',clientId).maybeSingle(),
  db.from('metric_snapshots').select('fetched_at,data').eq('client_id',clientId).eq('provider',WATCH_PROVIDER).order('fetched_at',{ascending:false}).limit(6),
  db.from(WATCH_SETTINGS_TABLE).select('*').eq('client_id',clientId).maybeSingle(),
  db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',RANKS_PROVIDER).eq('metric_key',RANKS_WEEKLY).order('fetched_at',{ascending:false}).limit(1),
  db.from('metric_snapshots').select('fetched_at').eq('client_id',clientId).eq('provider',RANKS_PROVIDER).eq('metric_key',RANKS_PENDING).limit(1),
  db.from('audit_logs').select('created_at,metadata').eq('action',RANKS_FAILURE_ACTION).eq('resource_id',clientId).order('created_at',{ascending:false}).limit(1),
  dataforseoBalance(),
  db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',ADS_MAP_PROVIDER).eq('metric_key',ADS_MAP_REPORT).order('fetched_at',{ascending:false}).limit(1),
  db.from('metric_snapshots').select('fetched_at').eq('client_id',clientId).eq('provider',ADS_MAP_PROVIDER).eq('metric_key',ADS_MAP_PENDING).limit(1),
  db.from('audit_logs').select('created_at,metadata').eq('action',ADS_MAP_FAILURE_ACTION).eq('resource_id',clientId).order('created_at',{ascending:false}).limit(1),
  db.from('metric_snapshots').select('period_start,period_end,data').eq('client_id',clientId).eq('provider','google-ads').eq('metric_key','weekly_summary').order('period_end',{ascending:false}).limit(1),
 ]);
 if(client.error||reports.error||(settings.error&&!missingTable(settings.error)))throw Error('Veille concurrence illisible.');
 const rows=((reports.data??[]) as {fetched_at:string;data:unknown}[]).flatMap(row=>{const report=readWatchReport(row.data);return report?[{at:row.fetched_at,report}]:[];});
 const target=client.data?competitionTarget(client.data as never):null;
 const parsed=readSettings(settings.error?null:settings.data);
 return {
  report:rows[0]?.report??null,previous:rows.slice(1).map(row=>({at:row.at,findings:row.report.findings.length})),
  settings:parsed,settingsInstalled:!settings.error,
  ineligible:!target?'Le client n’a pas de métier ou de ville renseignés sur sa fiche (un client national n’a pas de concurrence locale).':!parsed.enabled?'Veille désactivée pour ce client.':null,
  dataforseo:Boolean(process.env.DATAFORSEO_LOGIN&&process.env.DATAFORSEO_PASSWORD),
  ranks:{
   report:weekly.error?null:readRanksReport((weekly.data?.[0] as {data?:unknown}|undefined)?.data),
   pendingSince:pending.error?null:((pending.data?.[0] as {fetched_at?:string}|undefined)?.fetched_at??null),
   lastFailure:failureOf(failure.error?null:(failure.data?.[0] as {created_at:string;metadata:unknown}|undefined)??null),
   balance,
  },
  adsMap:{
   report:adsMap.error?null:readAdsMap((adsMap.data?.[0] as {data?:unknown}|undefined)?.data),
   pendingSince:adsPending.error?null:((adsPending.data?.[0] as {fetched_at?:string}|undefined)?.fetched_at??null),
   lastFailure:adsFailure.error||!adsFailure.data?.[0]?null:{at:(adsFailure.data[0] as {created_at:string}).created_at,kind:String(((adsFailure.data[0] as {metadata:unknown}).metadata as {kind?:unknown}|null)?.kind??'other')},
   campaign:adsWeek.error?null:campaignOf(adsWeek.data?.[0] as {period_start:string;period_end:string;data:unknown}|undefined),
  },
 };
}

function campaignOf(row:{period_start:string;period_end:string;data:unknown}|undefined){
 const d=(row?.data??null) as Record<string,unknown>|null;
 const n=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;
 if(!row||!d||n(d.cost)===null||n(d.clicks)===null)return null;
 return {periodStart:row.period_start,periodEnd:row.period_end,cost:n(d.cost)!,clicks:n(d.clicks)!,impressions:n(d.impressions)??0,conversions:n(d.conversions)??0,campaigns:n(d.campaigns)??0};
}

function failureOf(row:{created_at:string;metadata:unknown}|null):{at:string;kind:ProviderProblem|'capped'|'other'}|null{
 if(!row)return null;
 const kind=(row.metadata as {kind?:unknown}|null)?.kind;
 return {at:row.created_at,kind:kind==='no_credit'||kind==='auth'||kind==='failed'||kind==='capped'?kind:'other'};
}

/** Solde DataForSEO (lecture gratuite, 5 s au plus) ; null si non configuré ou illisible. */
async function dataforseoBalance():Promise<number|null>{
 const transport=ranksTransport({login:process.env.DATAFORSEO_LOGIN,password:process.env.DATAFORSEO_PASSWORD});
 if(!transport)return null;
 try{const response=await Promise.race([transport.balance(),new Promise<never>((_,reject)=>setTimeout(()=>reject(Error('timeout')),5_000))]);return readBalance(response.status,response.body);}catch{return null;}
}

/** Enregistre les réglages du client (administrateur). */
export async function saveCompetitorWatchSettings(userId:string,clientId:string,settings:WatchSettings):Promise<{ok:boolean;message:string}>{
 const db=getSupabaseServerClient() as unknown as SupabaseClient;
 const row={client_id:clientId,enabled:settings.enabled,competitors:settings.competitors,updated_by:/^user_[a-zA-Z0-9_-]{1,200}$/.test(userId)?userId:null,updated_at:new Date().toISOString()};
 // Colonne map_keywords absente tant que la migration 20261243000000 n'est pas appliquée : les autres réglages restent enregistrables.
 let {error}=await db.from(WATCH_SETTINGS_TABLE).upsert({...row,map_keywords:settings.mapKeywords},{onConflict:'client_id'});
 if(error&&missingColumn(error)){if(settings.mapKeywords.length)return {ok:false,message:'Recherches de la carte non enregistrées : la mise à jour de la base (map_keywords) n’est pas encore appliquée.'};({error}=await db.from(WATCH_SETTINGS_TABLE).upsert(row,{onConflict:'client_id'}));}
 if(error)return {ok:false,message:missingTable(error)?'Réglages non installés : la migration 20261224300000_competitor_watch doit être appliquée.':'Enregistrement impossible.'};
 return {ok:true,message:'Réglages de la veille enregistrés.'};
}
