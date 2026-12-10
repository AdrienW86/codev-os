// Agent Publications v2 (Lot 4.3 P7). Pure and client-safe types and contract.
// Flow: open occurrences → one editorial idea → one editorial group (2+ platforms) → ONE draft publication per
// occurrence / platform (shared creation logic, atomic batch) → human review. Never publishes, never submits,
// never approves, no cron.
import type {PublicationPlatform} from '../types';
import type {EditorialContext} from '../editorial-plan';

export type OpenOccurrenceCandidate={occurrenceId:string;projectId:string;clientId:string;platform:PublicationPlatform;date:string;time:string;timezone:string;scheduledFor:string};
// Media sent to the generator: internal id, reliable categories and the fixed description of its stored analysis.
// Never a file name, URL, storage path, Drive id, token or credential.
// source : catalogue Drive de l'agent ou photothèque du client (socle lots 4-5) ; les deux passent par les mêmes RPC.
// services (PR #42) : prestations vérifiées que la photo illustre d'après sa description (contexte non fiable, choix seulement).
export type AgentMediaCandidate={id:string;categories:string[];description:string|null;used:boolean;source?:'catalog'|'library';services?:string[];
 /** Fiche photo validée par un administrateur (lot 2) : seul énoncé citable sur le chantier de cette photo. */confirmedJob?:string};
// Une des dernières publications du projet : sujet, textes par plateforme et description de sa photo (anti-répétition).
export type PreviousPublication={subject:string;texts:{platform:PublicationPlatform;text:string}[];media:string|null};
// Everything the generator may receive: only facts actually stored (no fictitious fallback), no secret.
export type AgentV2GeneratorInput={/** Client (routage du modèle, jamais transmis au modèle). */clientId?:string;client:{name:string;activity:string|null;zone:string|null};project:{name:string};services:string[];rules:string;
 channelRules:{platform:PublicationPlatform;rules:string}[];occurrences:OpenOccurrenceCandidate[];media:AgentMediaCandidate[];previousSubjects:string[];
 /** Communes à conquérir (Agent Stratège concurrence) : lieux citables, mesurés sur Google Maps dans la zone du client. */
 localTargets?:{place:string;keyword:string;status:'reachable'|'lost'}[];
 previousPublications?:PreviousPublication[];priorityTopics?:string[];
 // Mémoire client (lot 1 du socle éditorial) : faits confirmés citables, et ce que le client ne veut jamais voir écrit.
 confirmedFacts?:string[];clientExclusions?:string[];
 // Registre éditorial (lot 3) : sujets récents des autres canaux du client (blog, newsletter, réservations en cours).
 editorialRegister?:{date:string;channel:'social'|'blog'|'newsletter';topic:string;status:'used'|'reserved'}[];
 // Intelligence éditoriale (PR #42) : historique du client (30 idées au plus) et plan déterministe (rotation, styles, lieux).
 editorial?:EditorialContext;
 // Relance après un refus du contrôle éditorial : motif du refus précédent, à corriger (jamais un fait).
 retryFeedback?:string;
 // Révision dans la même préparation : brouillon refusé par les contrôles, à corriger plutôt qu'à réécrire (jamais un fait).
 previousDraft?:{subject:string;angle:string;texts:{platform:string;text:string;cta:string|null}[]}};
export type AgentV2GeneratedPublication={occurrenceId:string;platform:PublicationPlatform;text:string;cta:string|null;mediaId:string|null};
export type AgentV2GeneratorOutput={idea:{subject:string;angle:string};publications:AgentV2GeneratedPublication[]};
export type AgentV2Usage={input_tokens:number;output_tokens:number;estimated_cost_eur:number;model:string};
// The provider returns the raw structured output (validated afterwards, fail closed) and its usage.
export interface PublicationsAgentV2Generator{generate(input:AgentV2GeneratorInput):Promise<{output:unknown;usage:AgentV2Usage}>}

// maxCost : plafond d’une exécution (2 € depuis la migration 20261208000000, modèles Claude) ; unknownCost : coût retenu quand le fournisseur ne renvoie aucune mesure.
export const AGENT_V2_LIMITS={subject:300,angle:3000,text:10000,cta:500,maxPublicationsPerIdea:3,maxCost:2,unknownCost:.1} as const;
