import 'server-only';
import {isBufferApiKey,type BufferTransport} from '@/lib/integrations/buffer-api';
import type {PublicationPublisher,PublicationReconciler,PublishInput,PublishResult,ReconcileInput,ReconcileResult} from './publisher';
import type {DeliveryErrorClass} from './model';
import {TIKTOK_DESCRIPTION_MAX,TIKTOK_MAX_PHOTOS,TIKTOK_VIDEO_CAPTION_MAX,tiktokTitle} from './tiktok-publisher';

// Publication via Buffer (contrat P10) : le compte Buffer du client publie sur sa chaîne TikTok avec l'accès officiel de
// Buffer (publication publique), là où l'application TikTok de CODE-V OS, non auditée, ne publie qu'en privé.
// 1. Contrôles avant toute écriture : plateforme, texte, médias (photos JPEG/WebP ou une vidéo MP4), clé présente.
// 2. createPost (écriture, au plus une fois : marqueur d'envoi posé par le moteur), « partager maintenant » : l'heure
//    a déjà été choisie et validée dans CODE-V OS, Buffer ne garde rien en file d'attente. Médias = URL signées du
//    stockage du projet (courte durée), téléchargées par Buffer.
// 3. Lectures bornées du post : sent → publié ; error → refusé ; sinon incertain (jamais renvoyé automatiquement,
//    rapproché ensuite par une lecture des posts récents de la chaîne).
// Réglages TikTok de la validation : la confidentialité est celle de Buffer (publique) ; les commentaires et la
// divulgation commerciale ne sont pas transmis par l'API Buffer.
type Failure={ok:false;errorClass:DeliveryErrorClass;errorCode:string|null;retryAfterSeconds?:number|null}|{ok:false;uncertain:true;errorCode:string|null};
const record=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const fail=(errorClass:DeliveryErrorClass,errorCode:string,retryAfterSeconds:number|null=null):Failure=>({ok:false,errorClass,errorCode,retryAfterSeconds});
const uncertain=(errorCode:string):Failure=>({ok:false,uncertain:true,errorCode});
const POST_ID=/^[A-Za-z0-9_-]{1,100}$/;
export const BUFFER_PLATFORMS=['tiktok'] as const;

// Réponse HTTP / GraphQL d'une LECTURE (aucun effet de bord) ou d'une ÉCRITURE (effet possible si la réponse est perdue).
export function classifyBufferError(status:number,body:unknown,phase:'read'|'write',retryAfterSeconds?:number):Failure{
 const errors=Array.isArray(record(body).errors)?record(body).errors as unknown[]:[];
 const codes=errors.map(e=>String(record(record(e).extensions).code??'')).join(' ');
 if(status===401||/UNAUTHENTICATED/.test(codes))return fail('auth','token_invalid');
 if(status===403||/FORBIDDEN/.test(codes))return fail('auth','permission_missing');
 if(status===429||/RATE_LIMIT/.test(codes))return fail('rate_limit','rate_limited',retryAfterSeconds??null);
 // Requête refusée avant exécution (validation GraphQL) : rien n'a été créé.
 if(status===400||/GRAPHQL_VALIDATION_FAILED|BAD_USER_INPUT|GRAPHQL_PARSE_FAILED/.test(codes))return fail('invalid_payload','invalid_parameter');
 if(phase==='write')return uncertain(status>=500?'provider_5xx':'provider_error');
 return status>=500?fail('provider_unavailable','provider_5xx'):fail('permanent','provider_error');
}
// Refus explicite de createPost (MutationError) : Buffer n'a rien créé ; le type indique la nature du refus.
export function classifyBufferMutationError(typename:unknown):Failure{
 const t=typeof typename==='string'?typename:'';
 if(/Limit/i.test(t))return fail('rate_limit','buffer_limit_reached');
 if(/Unauthori|Forbidden|Permission/i.test(t))return fail('auth','permission_missing');
 if(/NotFound/i.test(t))return fail('auth','channel_not_found');
 return fail('invalid_payload','post_refused');
}
export type BufferPublisherOptions={statusChecks?:number;videoStatusChecks?:number;statusIntervalMs?:number;sleep?:(ms:number)=>Promise<void>};
export function createBufferPublisher(transport:BufferTransport,options:BufferPublisherOptions={}):PublicationPublisher{
 const sleep=options.sleep??transport.wait?.bind(transport)??(async()=>{}),interval=options.statusIntervalMs??5000;
 return {async publish(input:PublishInput):Promise<PublishResult>{
  if(!(BUFFER_PLATFORMS as readonly string[]).includes(input.platform))return fail('permanent','unsupported_platform');
  const apiKey=input.credential?.accessToken;
  if(input.credential?.provider!=='buffer'||!isBufferApiKey(apiKey))return fail('auth','credential_invalid');
  const channelId=input.account.externalAccountId;if(!POST_ID.test(channelId))return fail('auth','account_invalid');
  const text=input.text.trim();
  if(!text)return fail('invalid_payload','empty_post');
  if(!input.media.length)return fail('invalid_payload','media_required');
  const video=input.media.some(m=>m.mimeType==='video/mp4');
  if(input.media.some(m=>!/^https:\/\//.test(m.url)))return fail('invalid_payload','invalid_media');
  let assets:Record<string,unknown>[];let metadata:Record<string,unknown>={};
  if(video){
   if(input.media.length!==1)return fail('invalid_payload','invalid_media');
   if([...text].length>TIKTOK_VIDEO_CAPTION_MAX)return fail('invalid_payload','text_too_long');
   assets=[{video:{url:input.media[0].url}}];
  }else{
   if(input.media.length>TIKTOK_MAX_PHOTOS)return fail('invalid_payload','too_many_media');
   if(input.media.some(m=>!['image/jpeg','image/webp'].includes(m.mimeType)))return fail('invalid_payload','invalid_media');
   if([...text].length>TIKTOK_DESCRIPTION_MAX)return fail('invalid_payload','text_too_long');
   assets=input.media.map(m=>({image:{url:m.url}}));
   const title=tiktokTitle(text);if(title)metadata={tiktok:{title}};
  }
  const variables={input:{channelId,text,assets,schedulingType:'automatic',mode:'shareNow',saveToDraft:false,needsApproval:false,source:'codev-os',...(Object.keys(metadata).length?{metadata}:{})}};
  let r;
  try{r=await transport.request({operation:'createPost',apiKey,variables});}
  catch(error){const kind=error&&typeof error==='object'&&'kind' in error?String((error as {kind:unknown}).kind):'network';
   if(kind==='invalid_operation')return fail('permanent','invalid_request');
   return uncertain(kind==='timeout'?'timeout_after_dispatch':'network_after_dispatch');}
  const body=record(r.body);
  if(r.status!==200||(Array.isArray(body.errors)&&body.errors.length))return classifyBufferError(r.status,r.body,'write',r.retryAfterSeconds);
  const created=record(record(body.data).createPost);
  if(!('post' in created))return 'message' in created||typeof created.__typename==='string'?classifyBufferMutationError(created.__typename):uncertain('remote_id_missing');
  const post=record(created.post),id=post.id;
  if(typeof id!=='string'||!POST_ID.test(id))return uncertain('remote_id_missing');
  const now=statusOf(post);if(now)return now;
  return followStatus(id,apiKey,video?options.videoStatusChecks??18:options.statusChecks??8);
 }};
 function statusOf(post:Record<string,unknown>):PublishResult|null{
  if(post.status==='sent')return {ok:true,remoteId:String(post.id),simulated:false};
  if(post.status==='error')return fail('invalid_payload','post_failed');
  return null;
 }
 async function followStatus(id:string,apiKey:string,count:number):Promise<PublishResult>{
  for(let i=0;i<count;i++){
   await sleep(interval);
   let s;try{s=await transport.request({operation:'post',apiKey,variables:{input:{id}}});}catch{continue;}
   if(s.status!==200)continue;
   const result=statusOf(record(record(record(s.body).data).post));if(result)return result;
  }
  return uncertain('post_processing');
 }
}
// Rapprochement d'une diffusion incertaine : lecture des posts de la chaîne créés depuis l'envoi, même texte.
// sent → publié ; error → absent (Buffer a échoué, rien n'est en ligne) ; en cours → inconnu. Aucun post retrouvé →
// absent (Buffer n'a rien reçu). Lecture seule, jamais d'écriture.
export function createBufferReconciler(transport:BufferTransport):PublicationReconciler{
 return {async reconcile(d:ReconcileInput):Promise<ReconcileResult>{
  const apiKey=d.credential?.accessToken,channelId=d.account?.externalAccountId,organizationId=d.account?.parentExternalId;
  if(d.credential?.provider!=='buffer'||!isBufferApiKey(apiKey)||!channelId||!POST_ID.test(channelId)||!organizationId||!POST_ID.test(organizationId))return {status:'unknown',remoteId:null};
  if(d.remoteId&&POST_ID.test(d.remoteId)){
   try{const r=await transport.request({operation:'post',apiKey,variables:{input:{id:d.remoteId}}});
    const post=record(record(record(r.body).data).post);
    if(r.status===200&&post.status==='sent')return {status:'exists',remoteId:d.remoteId};
    if(r.status===200&&post.status==='error')return {status:'missing',remoteId:null};}
   catch{return {status:'unknown',remoteId:null};}
   return {status:'unknown',remoteId:null};
  }
  const since=d.since&&!Number.isNaN(Date.parse(d.since))?new Date(Date.parse(d.since)-60_000).toISOString():null;
  if(!since||typeof d.text!=='string'||!d.text.trim())return {status:'unknown',remoteId:null};
  let r;
  try{r=await transport.request({operation:'posts',apiKey,variables:{first:50,input:{organizationId,filter:{channelIds:[channelId],createdAt:{start:since}},sort:[{field:'createdAt',direction:'desc'}]}}});}
  catch{return {status:'unknown',remoteId:null};}
  const body=record(r.body);
  if(r.status!==200||(Array.isArray(body.errors)&&body.errors.length))return {status:'unknown',remoteId:null};
  const edges=record(record(body.data).posts).edges;if(!Array.isArray(edges))return {status:'unknown',remoteId:null};
  const target=d.text.trim();
  const posts=edges.map(e=>record(record(e).node)).filter(p=>p.channelId===channelId&&typeof p.text==='string'&&p.text.trim()===target);
  const sent=posts.find(p=>p.status==='sent'&&typeof p.id==='string'&&POST_ID.test(p.id));
  if(sent)return {status:'exists',remoteId:String(sent.id)};
  if(posts.some(p=>p.status==='sending'||p.status==='scheduled'))return {status:'unknown',remoteId:null};
  return {status:'missing',remoteId:null};
 }};
}
