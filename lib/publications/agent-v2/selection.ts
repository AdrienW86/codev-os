// Agent Publications v2 — deterministic selection, output validation and anti-invention check (Lot 4.3 P7). Pure.
import {AGENT_V2_LIMITS,type AgentV2GeneratorInput,type AgentV2GeneratorOutput,type OpenOccurrenceCandidate} from './contract';
import type {PublicationPlatform} from '../types';
import {aboutService,textSimilarity as similarity} from '../editorial-text';
import {dropRecurringPhraseSentences,dropRepeatedCtas,dropSentences,historyRefusal,photoRefusal,placeRefusal,type EditorialRefusal} from '../editorial-guards';

const platformOrder:PublicationPlatform[]=['facebook','instagram','google_business_profile','tiktok','snapchat'];
const byTime=(a:OpenOccurrenceCandidate,b:OpenOccurrenceCandidate)=>a.scheduledFor.localeCompare(b.scheduledFor)||platformOrder.indexOf(a.platform)-platformOrder.indexOf(b.platform)||a.occurrenceId.localeCompare(b.occurrenceId);
const day=86400000;

// Only future occurrences (an open occurrence is unlinked and not skipped by construction of the loader).
export function futureOccurrences(candidates:readonly OpenOccurrenceCandidate[],now:Date):OpenOccurrenceCandidate[]{
 return candidates.filter(c=>Date.parse(c.scheduledFor)>=now.getTime()).sort(byTime);
}
// One editorial idea = the earliest open occurrence (anchor) + for every OTHER platform its earliest open occurrence
// within `windowDays` after the anchor. At most one occurrence per platform, deterministic order.
export function selectIdeaBatch(candidates:readonly OpenOccurrenceCandidate[],now:Date,windowDays=7):OpenOccurrenceCandidate[]{
 const future=futureOccurrences(candidates,now);const anchor=future[0];if(!anchor)return [];
 const limit=Date.parse(anchor.scheduledFor)+windowDays*day,batch=[anchor];
 for(const c of future){if(batch.length>=AGENT_V2_LIMITS.maxPublicationsPerIdea)break;
  if(c.projectId===anchor.projectId&&Date.parse(c.scheduledFor)<=limit&&!batch.some(b=>b.platform===c.platform))batch.push(c);}
 return batch.sort((a,b)=>platformOrder.indexOf(a.platform)-platformOrder.indexOf(b.platform));
}

// Claims that must never appear unless the very same wording is present in the stored facts.
// Word boundaries are Unicode-aware (French accents), so « certifié » or « étoiles » are matched as words.
const word=(body:string)=>new RegExp(String.raw`(?<![\p{L}\p{N}])(?:`+body+String.raw`)(?![\p{L}\p{N}])`,'giu');
const CLAIM_PATTERNS:{name:string;pattern:RegExp}[]=[
 {name:'price',pattern:/\d+(?:[.,]\d+)?\s?(?:€|euros?(?![\p{L}]))/giu},{name:'percent',pattern:/\d+(?:[.,]\d+)?\s?%/gu},
 // « remise en état / à neuf / en conformité » est un travail, pas une remise commerciale.
 {name:'promotion',pattern:word('promo(?:tion)?s?|réductions?|remises?(?!\\s+(?:en|à|a)\\s)|soldes?|offre spéciale|gratuit(?:e|s|es)?|offert(?:e|s|es)?')},
 {name:'guarantee',pattern:word('garanti(?:e|es|s)?|décennale|decennale')},
 {name:'certification',pattern:word('certifi(?:é|ée|és|ées|cation|cations)|qualibat|rge|label(?:lisé|lisée|s)?')},
 {name:'experience',pattern:/\d+\s+ans(?![\p{L}])|depuis\s+(?:19|20)\d{2}|expérience de/giu},
 {name:'reviews',pattern:word(String.raw`avis|étoiles?|clients?\s+satisfaits?|note de`)},
 {name:'speed',pattern:/intervention\s+rapide|rapidement|sous\s+\d+\s?h(?![\p{L}])|\d+\s?h\s?\/\s?24|24\s?h(?![\p{L}])|48\s?h(?![\p{L}])|7\s?j\s?\/\s?7|en urgence/giu},
 {name:'counts',pattern:/\d+\s+(?:clients|chantiers|interventions|projets|réalisations)(?![\p{L}])/giu},
 // PR #42 : un chantier ou une intervention présentés comme réalisés (date, lieu, client) exigent un fait confirmé.
 {name:'worksite',pattern:word(String.raw`nous sommes intervenus?|nous avons (?:réalisé|effectué|traité|rénové|réparé|posé|installé|remplacé|terminé|livré)|(?:chantier|intervention|travaux) (?:réalisée?s?|terminée?s?|livrée?s?|effectuée?s?)|hier|la semaine dernière|le mois dernier|récemment|chez (?:m\.|mme|monsieur|madame|un client|une cliente|nos clients|des clients)`)}];
// Prestations reconnues : citer l'une d'elles exige qu'elle figure dans les faits (services vérifiés, profil, règles).
// Liste fermée de termes métier, comparés sans accents ; un terme générique (toiture, gouttière) n'y figure pas.
export const SERVICE_TERMS=['démoussage','faîtage','zinguerie','isolation','charpente','ravalement','étanchéité','hydrofuge','ramonage','désinsectisation',
 'dératisation','désinfection','élagage','terrassement','plomberie','maçonnerie','carrelage','menuiserie','désamiantage'] as const;
const plain=(text:string)=>' '+text.toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ';
const mentions=(text:string,term:string)=>plain(text).includes(' '+plain(term).trim());
// Text fragments reporting a claim absent from the facts (case-insensitive containment).
export function unsupportedClaims(text:string,facts:string):string[]{
 const known=facts.toLocaleLowerCase('fr'),found:string[]=[];
 for(const {name,pattern} of CLAIM_PATTERNS)for(const m of text.matchAll(pattern))if(!known.includes(m[0].toLocaleLowerCase('fr')))found.push(`${name}:${m[0]}`);
 for(const term of SERVICE_TERMS)if(mentions(text,term)&&!mentions(facts,term))found.push(`service:${term}`);
 return found;
}
// All stored facts the texts may quote (anything else is an invention). Les descriptions et thèmes des photos sont
// produits par le modèle de vision à partir de l'image (qui peut contenir du texte : devis, prix, garantie) : ce ne sont
// jamais des faits autorisés, seulement un contexte non fiable pour choisir la photo.
export function factsOf(input:AgentV2GeneratorInput):string{
 return [input.client.name,input.client.activity??'',input.client.zone??'',input.project.name,...input.services,...(input.priorityTopics??[]),...(input.localTargets??[]).map(t=>t.place),input.rules,...input.channelRules.map(c=>c.rules),...(input.confirmedFacts??[])].join('\n');
}
// Faits d'une préparation : ceux du client, plus le chantier confirmé de la SEULE photo choisie (lot 2). Le chantier
// d'une autre photo n'est jamais citable : une commune ou une intervention ne passe pas d'une photo à l'autre.
export function factsWithPhoto(input:AgentV2GeneratorInput,value:Pick<AgentV2GeneratorOutput,'publications'>):string{
 const mediaId=value.publications.find(p=>p.mediaId)?.mediaId??null;
 const job=mediaId?input.media.find(m=>m.id===mediaId)?.confirmedJob:undefined;
 return job?`${factsOf(input)}\n${job}`:factsOf(input);
}

/** Termes métier que ce client ne propose pas (absents de ses faits) : nommés au modèle pour éviter des refus en série. */
export function forbiddenServiceTerms(input:AgentV2GeneratorInput):string[]{
 const facts=factsOf(input);return SERVICE_TERMS.filter(term=>!mentions(facts,term));
}

// --- Socle lots 4-5 : règles natives des plateformes et anti-répétition (pur) ---
// Limites éditoriales, plus strictes que les plafonds techniques des publishers (GBP 1 500, Instagram 2 200).
export const PLATFORM_TEXT_RULES:Record<PublicationPlatform,{maxLength:number;maxHashtags:number}>={facebook:{maxLength:3000,maxHashtags:3},instagram:{maxLength:2200,maxHashtags:8},google_business_profile:{maxLength:1500,maxHashtags:0},tiktok:{maxLength:2000,maxHashtags:5},snapchat:{maxLength:160,maxHashtags:3}};
const hashtags=(text:string)=>text.match(/(?<![\p{L}\p{N}&])#[\p{L}\p{N}_]+/gu)?.length??0;
/**
 * Hashtags au-delà du maximum de la plateforme retirés (les premiers sont gardés, aucun mot du texte n'est touché) :
 * un hashtag de trop ne justifie pas de jeter une publication entière.
 */
export function trimExtraHashtags(platform:PublicationPlatform,text:string):string{
 const max=PLATFORM_TEXT_RULES[platform].maxHashtags,tag=/(?<![\p{L}\p{N}&])#[\p{L}\p{N}_]+/gu;
 if((text.match(tag)?.length??0)<=max)return text;
 let kept=0;
 // Lignes faites uniquement de hashtags : les hashtags en trop sont retirés ; dans une phrase, seul le « # » l'est.
 const lines=text.split('\n').map(line=>{
  const onlyTags=/^[\s]*(#[\p{L}\p{N}_]+[\s]*)+$/u.test(line);
  return line.replace(tag,t=>++kept<=max?t:onlyTags?'':t.slice(1));
 });
 return lines.map(l=>l.replace(/[ \t]{2,}/g,' ').trimEnd()).join('\n').replace(/\n{3,}/g,'\n\n').trim();
}
/**
 * Texte Snapchat trop long (160 caractères) raccourci plutôt que refusé : coupé à la dernière
 * phrase complète qui tient (si elle garde au moins un tiers de la limite), sinon au dernier mot, suivi de « … ».
 * Aucun mot n'est ajouté ni modifié : le texte ne fait que perdre sa fin.
 */
export function fitToPlatform(platform:PublicationPlatform,text:string):string{
 const max=PLATFORM_TEXT_RULES[platform].maxLength,t=text.trim();
 if(t.length<=max)return t;
 const head=t.slice(0,max),sentence=Math.max(...['. ','! ','? ','…','.\n','!\n','?\n'].map(e=>head.lastIndexOf(e)));
 if(sentence>=max/3)return head.slice(0,sentence+1).trim();
 const cut=t.slice(0,max-1),space=cut.search(/\s\S*$/);
 return (space>0?cut.slice(0,space):cut).replace(/[\s,;:–—-]+$/,'')+'…';
}
export function platformRuleViolation(platform:PublicationPlatform,text:string):string|null{
 const rule=PLATFORM_TEXT_RULES[platform];
 if(text.length>rule.maxLength)return 'length';if(hashtags(text)>rule.maxHashtags)return 'hashtags';return null;
}
const normalize=(text:string)=>text.toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/#[\p{L}\p{N}_]+/gu,' ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
// Similarité de Jaccard sur les paires de mots (formulation) : implémentation partagée (editorial-text.ts, PR #42).
export const textSimilarity=similarity;
export const REPETITION_THRESHOLD=.5;
// Déclinaisons d'une même idée : les faits partagés passent, une copie à peine retouchée d'une plateforme à l'autre non.
export const VARIANT_SIMILARITY_THRESHOLD=.8;
const opening=(text:string)=>normalize(text).split(' ').slice(0,6).join(' ');
// Répétition : même sujet qu'une publication récente, formulation trop proche ou même accroche (6 premiers mots).
export function repeatsPrevious(subject:string,texts:readonly string[],input:Pick<AgentV2GeneratorInput,'previousSubjects'|'previousPublications'>&Partial<Pick<AgentV2GeneratorInput,'services'|'media'>>):boolean{
 return repetitionDetail(subject,texts,input)!==null;
}
/**
 * Motif précis d'une répétition (ou null) : il est enregistré avec le refus et renvoyé au modèle pour le nouvel essai.
 * Avant, le refus « repetition » était muet : le nouvel essai ne savait pas quoi corriger et échouait à nouveau.
 */
export function repetitionDetail(subject:string,texts:readonly string[],input:Pick<AgentV2GeneratorInput,'previousSubjects'|'previousPublications'>&Partial<Pick<AgentV2GeneratorInput,'services'|'media'>>):string|null{
 const all=[...input.previousSubjects,...(input.previousPublications??[]).map(p=>p.subject)];
 const same=all.find(s=>normalize(s)===normalize(subject));
 if(same!==undefined)return `sujet déjà utilisé : « ${same.slice(0,80)} » ; choisis un sujet formulé autrement (angle, bénéfice ou question précise), pas le seul nom de la prestation`;
 if(repeatsService(subject,input)){const s=(input.services??[]).find(x=>aboutService(subject,x));
  return `même prestation que les 2 dernières publications${s?` (« ${s.slice(0,60)} »)`:''} ; choisis une autre prestation de services`;}
 for(const p of input.previousPublications??[])for(const old of p.texts)for(const t of texts){
  if(textSimilarity(t,old.text)>=REPETITION_THRESHOLD)return `formulation trop proche de la publication « ${p.subject.slice(0,80)} » ; réécris avec d’autres phrases`;
  if(opening(t).split(' ').length>=6&&opening(t)===opening(old.text))return `même accroche que la publication « ${p.subject.slice(0,80)} » : « ${opening(t).slice(0,60)} » ; commence autrement`;}
 return null;
}

// Prestations du client reconnues dans un texte : editorial-text.ts (mots propres + vocabulaire associé, PR #42).
/**
 * Rotation des prestations : quand les deux dernières idées portent sur la même prestation du client et qu'une autre
 * prestation vérifiée est illustrable par une photo disponible, une nouvelle idée sur cette prestation est une
 * répétition (jamais 3 publications de suite sur la même prestation quand les photos permettent de varier ; PR #42,
 * avant : les 2 à 3 dernières). Les descriptions servent ici uniquement au choix, jamais comme faits.
 */
export function repeatsService(subject:string,input:Pick<AgentV2GeneratorInput,'previousPublications'>&Partial<Pick<AgentV2GeneratorInput,'services'|'media'>>):boolean{
 const previous=(input.previousPublications??[]).slice(0,2),services=input.services??[];
 if(previous.length<2||services.length<2)return false;
 const available=(input.media??[]).filter(m=>!m.used).map(m=>[m.description??'',...m.categories].join(' '));
 return services.some(s=>aboutService(subject,s)&&previous.every(p=>aboutService(p.subject,s))
  &&services.some(o=>o!==s&&!previous.some(p=>aboutService(p.subject,o))&&available.some(d=>aboutService(d,o))));
}

export type OutputCheck={ok:true;value:AgentV2GeneratorOutput}|{ok:false;reason:string;detail?:string};
// Strict validation of a generator output against its input before anything is written (fail closed).
export function validateGeneratorOutput(input:Pick<AgentV2GeneratorInput,'occurrences'|'media'>&Partial<AgentV2GeneratorInput>,output:unknown):OutputCheck{
 if(!output||typeof output!=='object')return {ok:false,reason:'invalid_output'};const o=output as AgentV2GeneratorOutput;
 const subject=typeof o.idea?.subject==='string'?o.idea.subject.trim():'',angle=typeof o.idea?.angle==='string'?o.idea.angle.trim():'';
 if(!subject||subject.length>AGENT_V2_LIMITS.subject||!angle||angle.length>AGENT_V2_LIMITS.angle)return {ok:false,reason:'invalid_idea'};
 if(!Array.isArray(o.publications)||o.publications.length!==input.occurrences.length)return {ok:false,reason:'publication_count'};
 const seen=new Set<string>(),media=new Map(input.media.map(m=>[m.id,m]));
 for(const p of o.publications){const occ=input.occurrences.find(c=>c.occurrenceId===p?.occurrenceId);
  if(occ&&p&&typeof p.text==='string')p.text=occ.platform==='snapchat'?fitToPlatform(occ.platform,trimExtraHashtags(occ.platform,p.text)):trimExtraHashtags(occ.platform,p.text);
  if(!occ||seen.has(occ.occurrenceId))return {ok:false,reason:'unknown_or_duplicate_occurrence'};seen.add(occ.occurrenceId);
  if(p.platform!==occ.platform)return {ok:false,reason:'platform_mismatch'};
  if(typeof p.text!=='string'||!p.text.trim()||p.text.length>AGENT_V2_LIMITS.text)return {ok:false,reason:'invalid_text'};
  if(p.cta!==null&&(typeof p.cta!=='string'||p.cta.length>AGENT_V2_LIMITS.cta))return {ok:false,reason:'invalid_cta'};
  const violation=platformRuleViolation(occ.platform,p.text.trim());
  if(violation)return {ok:false,reason:'platform_rules',detail:violation==='length'?`texte ${occ.platform} trop long : ${p.text.trim().length} caractères, ${PLATFORM_TEXT_RULES[occ.platform].maxLength} au plus ; raccourcis-le`:`trop de hashtags pour ${occ.platform}`};
  if(p.mediaId!==null&&(typeof p.mediaId!=='string'||!media.has(p.mediaId)||media.get(p.mediaId)?.used))return {ok:false,reason:'invalid_media'};}
 if(new Set(o.publications.map(p=>p.mediaId)).size>1)return {ok:false,reason:'invalid_media'};
 const texts=o.publications.map(p=>p.text.trim().toLocaleLowerCase('fr'));if(new Set(texts).size!==texts.length)return {ok:false,reason:'identical_texts'};
 // Un texte natif par plateforme : deux déclinaisons quasi identiques (formulation à 80 % commune) sont refusées.
 if(texts.some((t,i)=>texts.slice(i+1).some(u=>textSimilarity(t,u)>=VARIANT_SIMILARITY_THRESHOLD)))return {ok:false,reason:'similar_texts'};
 const cleaned={idea:{subject,angle},publications:o.publications.map(p=>({...p,text:p.text.trim(),cta:p.cta?.trim()||null}))};
 // Appel à l'action déjà employé ou même style que les dernières publications : retiré (champ facultatif) plutôt que
 // de jeter toute la publication ; le texte, lui, reste soumis à tous les contrôles.
 const withoutCtas=input.editorial?dropRepeatedCtas(cleaned,input.editorial):cleaned;
 // Formulation récurrente : la phrase concernée est retirée (jamais l'accroche) plutôt que de jeter la préparation ;
 // annulé si les déclinaisons deviennent trop proches l'une de l'autre.
 const repaired=input.editorial?dropRecurringPhraseSentences(withoutCtas,input.editorial):withoutCtas;
 const repairedTexts=repaired.publications.map(p=>p.text.toLocaleLowerCase('fr'));
 let value=repairedTexts.some((t,i)=>repairedTexts.slice(i+1).some(u=>t===u||textSimilarity(t,u)>=VARIANT_SIMILARITY_THRESHOLD))?withoutCtas:repaired;
 // Anti-invention: when the full context is known, every claim must already be in the stored facts.
 if(input.client&&input.project){const facts=factsWithPhoto(input as AgentV2GeneratorInput,value);
  // Le motif (termes refusés, sans le texte) est conservé : il dit quoi corriger au lieu d'un refus muet.
  // Phrase portant un terme non confirmé (hors accroche) : retirée plutôt que de jeter la préparation ; un CTA
  // concerné est retiré (facultatif). Le sujet, l'angle et l'accroche restent soumis au refus.
  const claims=(t:string)=>unsupportedClaims(t,facts).length>0;
  const trimmed=dropSentences(value,claims),cleanedClaims={...trimmed,publications:trimmed.publications.map(p=>p.cta&&claims(p.cta)?{...p,cta:null}:p)};
  const trimmedTexts=cleanedClaims.publications.map(p=>p.text.toLocaleLowerCase('fr'));
  if(!trimmedTexts.some((t,i)=>trimmedTexts.slice(i+1).some(u=>t===u||textSimilarity(t,u)>=VARIANT_SIMILARITY_THRESHOLD)))value=cleanedClaims;
  const found=[...new Set([value.idea.subject,value.idea.angle,...value.publications.flatMap(p=>[p.text,p.cta??''])].flatMap(t=>unsupportedClaims(t,facts)).map(c=>c.split(':').slice(1).join(':').trim().toLocaleLowerCase('fr')))];
  if(found.length)return {ok:false,reason:'unsupported_claim',detail:`termes non confirmés : ${found.slice(0,5).map(f=>`« ${f.slice(0,40)} »`).join(', ')}`};}
 if(input.previousSubjects){const detail=repetitionDetail(value.idea.subject,value.publications.map(p=>p.text),input as AgentV2GeneratorInput);if(detail)return {ok:false,reason:'repetition',detail};}
 // PR #42 : lieux autorisés, photo cohérente (jamais un document), répétitions sur tout l'historique chargé.
 const refusal=editorialRefusal(input,value);if(refusal)return {ok:false,...refusal};
 // Sans photo alors que des photos disponibles illustrent des prestations : le sujet a été choisi sans photo. Refus
 // expliqué (nouvel essai guidé vers une prestation illustrée) plutôt qu'un brouillon « photo manquante » évitable.
 if(value.publications.every(p=>p.mediaId===null)){
  const illustrated=[...new Set(input.media.filter(m=>!m.used).flatMap(m=>m.services??[]))];
  if(illustrated.length)return {ok:false,reason:'photo_available',detail:`des photos disponibles illustrent : ${illustrated.slice(0,5).map(s=>`« ${s.slice(0,40)} »`).join(', ')} ; choisis l’une de ces prestations et la photo correspondante`};
 }
 return {ok:true,value};
}

// Gardes de l'intelligence éditoriale (PR #42), dans l'ordre : lieux (quand les faits sont connus), historique, photo.
function editorialRefusal(input:Pick<AgentV2GeneratorInput,'occurrences'|'media'>&Partial<AgentV2GeneratorInput>,value:AgentV2GeneratorOutput):EditorialRefusal|null{
 const all=[value.idea.subject,value.idea.angle,...value.publications.flatMap(p=>[p.text,p.cta??''])];
 if(input.client&&input.project){const place=placeRefusal(all,factsWithPhoto(input as AgentV2GeneratorInput,value));if(place)return place;}
 const repeated=input.editorial?historyRefusal(value,input.editorial):null;if(repeated)return repeated;
 const mediaId=value.publications[0]?.mediaId??null;
 return mediaId?photoRefusal(value.idea.subject,input.media.find(m=>m.id===mediaId),input.services??[]):null;
}
