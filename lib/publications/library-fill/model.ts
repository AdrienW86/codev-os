// Photo de la photothèque pour les brouillons restés sans photo (2026-12-28). Modèle pur et testable.
// Une préparation de l'Agent Rédacteur qui n'a trouvé aucune photo laisse des brouillons sans média : Google, Facebook
// et Instagram exigent une photo, donc rien n'est soumis à validation et le créneau passe. Dès qu'une photo libre arrive
// dans la photothèque du client, elle est rattachée au brouillon, qui passe « À valider » (validation automatique ensuite
// selon les réglages du client). Aucune IA, jamais une photo générée.
import type {AgentMediaCandidate} from '../agent-v2/contract';

export const MAX_FILLS_PER_TICK=4;
// Créneau trop proche : la validation automatique (12 h avant par défaut) ou l'envoi n'auraient plus le temps.
export const MIN_LEAD_MS=2*3600_000;
// Au-delà de l'horizon de préparation (31 jours) : la préparation suivante s'en charge.
export const MAX_AHEAD_MS=45*86400_000;

export type FillDraftRow={id:string;client_id:string;project_id:string|null;status:string;archived_at:string|null;creation_origin:string|null;current_revision_id:string|null;scheduled_for:string|null};
export type FillCandidate={publicationId:string;clientId:string;projectId:string;revisionId:string;scheduledFor:string};

/** Brouillons de l'agent, non archivés, liés à un créneau à venir (ni trop proche ni trop lointain), le plus proche d'abord. */
export function fillCandidates(rows:readonly FillDraftRow[],now:Date):FillCandidate[]{
 const t=now.getTime();
 return rows.flatMap(r=>{
  if(r.status!=='draft'||r.archived_at||r.creation_origin!=='agent'||!r.project_id||!r.current_revision_id||!r.scheduled_for)return [];
  const at=Date.parse(r.scheduled_for);
  if(!Number.isFinite(at)||at-t<MIN_LEAD_MS||at-t>MAX_AHEAD_MS)return [];
  return [{publicationId:r.id,clientId:r.client_id,projectId:r.project_id,revisionId:r.current_revision_id,scheduledFor:r.scheduled_for}];
 }).sort((a,b)=>Date.parse(a.scheduledFor)-Date.parse(b.scheduledFor));
}

const STOP=new Set(['comment','pourquoi','votre','notre','avec','dans','pour','leurs','cette','entre','apres','avant','toute','toutes','tous','professionnel','professionnelle','efficace','perpignan','pyrenees','orientales']);
export function words(text:string):Set<string>{
 return new Set(text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().split(/[^a-z]+/).filter(w=>w.length>=5&&!STOP.has(w)).map(w=>w.slice(0,7)));
}
/**
 * Photo la plus proche du texte (mots communs avec la description et les sujets de l'évaluation) ; à égalité, l'ordre de
 * la photothèque (jamais utilisée d'abord, meilleur score, plus récente). Jamais une photo déjà prise dans ce passage.
 */
export function pickLibraryPhoto(candidates:readonly AgentMediaCandidate[],text:string,taken:ReadonlySet<string>):AgentMediaCandidate|null{
 const wanted=words(text);let best:AgentMediaCandidate|null=null,bestScore=-1;
 for(const c of candidates){
  if(c.source!=='library'||taken.has(c.id))continue;
  const own=words([c.description??'',...(c.categories??[])].join(' '));
  let score=0;for(const w of own)if(wanted.has(w))score++;
  if(score>bestScore){best=c;bestScore=score;}
 }
 return best;
}
