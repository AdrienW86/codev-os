import 'server-only';
// Onglet « Positions Google » de Données et performances : réglage du suivi, derniers relevés de positions (avec
// l'évolution sur 8 relevés) et dernier relevé AI Mode d'un client. Lecture seule ; rien relevé = état vide expliqué.
import {getSupabaseServerClient} from '@/lib/supabase/server';
import {AI_MODE_PROVIDER,RANK_PROVIDER,readAiModeSnapshot,readRankSettings,readRankSnapshot,type AiModeSnapshot,type RankSettings,type RankSnapshot} from './model';
import {RANK_SETTINGS_TABLE} from './service';

export type RankDashboard={installed:boolean;settings:RankSettings;history:RankSnapshot[];aiMode:AiModeSnapshot|null;dataforseo:boolean};
export async function getRankDashboard(clientId:string):Promise<RankDashboard>{
 const db=getSupabaseServerClient();
 const [settings,ranks,aiMode]=await Promise.all([
  db.from(RANK_SETTINGS_TABLE as never).select('enabled,keywords').eq('client_id',clientId).maybeSingle(),
  db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',RANK_PROVIDER).order('fetched_at',{ascending:false}).limit(8),
  db.from('metric_snapshots').select('data').eq('client_id',clientId).eq('provider',AI_MODE_PROVIDER).order('fetched_at',{ascending:false}).limit(1),
 ]);
 if(ranks.error||aiMode.error)throw Error('Positions Google illisibles.');
 const e=settings.error as {code?:string;message?:string}|null;
 const installed=!(e&&(e.code==='42P01'||e.code==='PGRST205'||/could not find the table|does not exist/i.test(e.message??'')));
 if(e&&installed)throw Error('Réglage des positions illisible.');
 return {
  installed,settings:readRankSettings(settings.data),
  history:((ranks.data??[]) as {data:unknown}[]).flatMap(row=>{const s=readRankSnapshot(row.data);return s?[s]:[];}),
  aiMode:readAiModeSnapshot((aiMode.data?.[0] as {data?:unknown}|undefined)?.data),
  dataforseo:Boolean(process.env.DATAFORSEO_LOGIN&&process.env.DATAFORSEO_PASSWORD),
 };
}
