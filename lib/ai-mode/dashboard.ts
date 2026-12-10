import 'server-only';
// Onglet « Visibilité IA » de Données et performances : réglage du suivi AI Mode, derniers relevés AI Mode (3 au plus) et
// présence dans AI Overview lue dans le dernier relevé hebdomadaire de positions. Lecture seule.
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {RANKS_PROVIDER,RANKS_WEEKLY,readRanksReport} from '@/lib/competitor-ranks/model';
import {AI_MODE_PROVIDER,readAiModeSettings,readAiModeSnapshot,type AiModeSettings,type AiModeSnapshot} from './model';
import {AI_MODE_SETTINGS_TABLE} from './service';

export type AiOverviewRow={keyword:string;present:boolean;cited:boolean};
export type AiModeDashboard={installed:boolean;settings:AiModeSettings;history:AiModeSnapshot[];overview:{checkedAt:string;rows:AiOverviewRow[]}|null;dataforseo:boolean};
export async function getAiModeDashboard(clientId:string):Promise<AiModeDashboard>{
 const db=getSupabaseServerClient();
 const [settings,aiMode,ranks]=await Promise.all([
  db.from(AI_MODE_SETTINGS_TABLE as never).select('enabled,keywords').eq('client_id',clientId).maybeSingle(),
  db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',AI_MODE_PROVIDER).order('fetched_at',{ascending:false}).limit(3),
  db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',RANKS_PROVIDER).eq('metric_key',RANKS_WEEKLY).order('fetched_at',{ascending:false}).limit(1),
 ]);
 if(aiMode.error||ranks.error)throw Error('Visibilité IA illisible.');
 const e=settings.error as {code?:string;message?:string}|null;
 const installed=!(e&&(e.code==='42P01'||e.code==='PGRST205'||/could not find the table|does not exist/i.test(e.message??'')));
 if(e&&installed)throw Error('Réglage AI Mode illisible.');
 const report=readRanksReport((ranks.data?.[0] as {data?:unknown}|undefined)?.data);
 // AI Overview : seulement les recherches relevées où le bloc a été lu (relevés antérieurs sans ce champ exclus).
 const rows=report?report.keywords.flatMap(row=>row.measured&&row.aiOverview?[{keyword:row.keyword,present:row.aiOverview.present,cited:row.aiOverview.cited}]:[]):[];
 return {
  installed,settings:readAiModeSettings(settings.data),
  history:((aiMode.data??[]) as {data:unknown}[]).flatMap(row=>{const s=readAiModeSnapshot(row.data);return s?[s]:[];}),
  overview:report&&rows.length?{checkedAt:report.checkedAt,rows}:null,
  dataforseo:Boolean(process.env.DATAFORSEO_LOGIN&&process.env.DATAFORSEO_PASSWORD),
 };
}
