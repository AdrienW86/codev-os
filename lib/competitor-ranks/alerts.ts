import 'server-only';
// Alertes de recul sur le relevé hebdomadaire des positions Google (Veille concurrence, sous l'Agent SEO) : un recul net
// (sortie du top 10, ou 5 places perdues) ouvre un incident et une action proposée à valider ; l'incident est résolu
// quand la position revient. Aucune notification push : l'alerte apparaît dans les incidents et les actions à valider.
import {getSupabaseServerClient} from '@/lib/supabase/server';
import type {Actor} from '@/lib/core/actor';
import {clientContextDenied,getAgentByType,openIncident,recordRecommendation,resolveIncident} from '@/lib/agents/outputs';
import {dropFingerprint,ranksDrops,type RanksReport} from './model';

const ACTOR:Actor={kind:'system',worker:'competitor-ranks-alerts'};
const place=(rank:number|null)=>rank===null?'au-delà de la 20ᵉ':`la ${rank}ᵉ`;

export async function alertRankDrops(clientId:string,report:RanksReport):Promise<{alerts:number;resolved:number}>{
 const out={alerts:0,resolved:0};
 if(!report.clientDomain)return out;
 const agent=await getAgentByType('seo');
 if(!agent||!agent.enabled||agent.status!=='Actif')return out;
 const drops=ranksDrops(report);
 const canRecommend=(await clientContextDenied(agent,clientId).catch(()=>'illisible'))===null;
 for(const drop of drops){
  const severity=drop.from<=3?'high':'medium';
  const title=`Position Google « ${drop.keyword} » : ${drop.from}ᵉ → ${drop.to===null?'au-delà de 20':`${drop.to}ᵉ`}`.slice(0,200);
  const incident=await openIncident(ACTOR,{clientId,agentId:agent.id,source:'seo',severity,title,fingerprint:dropFingerprint(clientId,drop.keyword),details:{keyword:drop.keyword,from:drop.from,to:drop.to,source:'DataForSEO (Veille concurrence)'}});
  if(!incident.created)continue;
  out.alerts++;
  if(!canRecommend)continue;
  const recommendation=await recordRecommendation(ACTOR,{agentId:agent.id,clientId,title,severity,
   reason:`Le site est passé de la ${drop.from}ᵉ place à ${place(drop.to)} sur Google pour « ${drop.keyword} ». Proposition : vérifier la page qui se positionnait (indexation, contenu modifié, vitesse) et la comparer avec les pages passées devant.`,
   payload:{incident_id:incident.id,keyword:drop.keyword,from:drop.from,to:drop.to}});
  await getSupabaseServerClient().from('incidents').update({recommendation_id:recommendation.id}).eq('id',incident.id);
 }
 const dropped=new Set(drops.map(drop=>drop.keyword));
 for(const row of report.keywords)if(row.measured&&row.client&&!dropped.has(row.keyword))out.resolved+=await resolveIncident(ACTOR,dropFingerprint(clientId,row.keyword));
 return out;
}
