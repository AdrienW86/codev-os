import 'server-only';
import {mediaBucket} from '../editor';
import {isPublicationUuid} from '../validation';
import {isCredentialReference,type CredentialVault,type ProviderCredential} from '../connections/vault';
import {outcomeOf,outcomeOfError,type PublicationPublisher,type PublishInput} from './publisher';
import {outcomePayload,type PublishOutcome} from './model';
import type {PublicationPlatform} from '../types';
import {connectionProviderOf} from '../connections/model';

// Delivery worker (Lot 4.3 P10). One explicit call = at most one job: no daemon, no loop, no cron. It is not wired
// to any route in P10 and needs every dependency injected (tests / local development with the simulated publisher).
// Flow: claim → context (everything re-checked now) → credential from the vault (memory only) → short-lived signed
// media URLs of the delivery snapshot → dispatch marker → ONE provider call → complete. After the dispatch marker
// the provider is never called again for this attempt, whatever happens (lost lease → uncertain, reconcile later).
type DbError={code?:string;message?:string}|null;
export type EngineDb={rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:DbError}>;
 from(table:string):{select(columns:string):{eq(column:string,value:string):{maybeSingle():PromiseLike<{data:unknown;error:unknown}>}}};
 storage:{from(bucket:string):{createSignedUrls(paths:string[],ttl:number):PromiseLike<{data:{path:string|null;signedUrl:string;error?:string|null}[]|null;error:unknown}>}}};
export type EngineDeps={db:EngineDb;vault:CredentialVault;publisher:PublicationPublisher;signedUrlTtlSeconds?:number;clock?:()=>number};
export type Claim={job_id:string;delivery_id:string;attempt:number;platform:string};
export type ExecutionResult={state:'idle'}|{state:'blocked';reason:string}|{state:'stale'}|{state:'aborted';step:'credential'|'media'}
 |{state:'completed';deliveryStatus:string;outcome:PublishOutcome['result']}|{state:'unconfirmed'};
type Context={status:'ready'|'blocked';reason?:string;job_id:string;delivery_id:string;attempt:number;platform:PublicationPlatform;idempotency_key:string;text:string;
 connection_id:string|null;account:{external_account_id:string;parent_external_id:string|null};assets:{storage_path:string;mime_type:string}[]};
const MAX_TTL=600;
// Generic server log: step and kind only. Never a credential, a provider message or a payload.
const log=(step:string)=>console.error('[publications-delivery]',{step});
async function settle<T>(work:()=>PromiseLike<T>,fallback:T):Promise<T>{try{return await work();}catch{return fallback;}}

export async function executeClaimedPublicationJob(claim:Claim,workerId:string,deps:EngineDeps):Promise<ExecutionResult>{
 const {db,vault,publisher}=deps,clock=deps.clock??Date.now;
 if(!isPublicationUuid(claim.job_id)||!Number.isInteger(claim.attempt))return {state:'stale'};
 const held={p_job_id:claim.job_id,p_worker_id:workerId,p_attempt:claim.attempt};
 const ctx=await settle(()=>db.rpc('publication_job_context',held),{data:null,error:{code:'network'}});
 if(ctx.error||!ctx.data)return {state:'stale'};
 const context=ctx.data as Context;
 if(context.status==='blocked')return {state:'blocked',reason:typeof context.reason==='string'?context.reason:'blocked'};
 // Credential: read on the server from the connection's opaque reference, kept in memory for this call only.
 let credential:ProviderCredential;
 try{
  if(!context.connection_id||!isPublicationUuid(context.connection_id))throw Error();
  const row=await db.from('client_connections').select('credential_reference,status,provider').eq('id',context.connection_id).maybeSingle();
  const ref=(row.data as {credential_reference?:unknown;status?:unknown;provider?:unknown}|null);
  if(row.error||ref?.status!=='active'||!isCredentialReference(ref.credential_reference))throw Error();
  // Fournisseur de la connexion du compte (Buffer pour TikTok par exemple), jamais un autre que ceux de la plateforme.
  credential=await vault.readCredential(ref.credential_reference,connectionProviderOf(context.platform,ref.provider));
 }catch{log('credential');return {state:'aborted',step:'credential'};}
 // Media of the delivery snapshot only (never the current revision), signed at the last moment, short TTL.
 let media:PublishInput['media']=[];
 if(context.assets.length){
  // Buffer télécharge les médias de son côté après l'envoi : durée maximale permise (10 min) plutôt que 5 min.
  const ttl=credential.provider==='buffer'?MAX_TTL:Math.min(Math.max(deps.signedUrlTtlSeconds??300,60),MAX_TTL);
  // Un lot de signatures par stockage (images, vidéos) : le stockage découle du type enregistré en base.
  const urls=new Map<string,string>();let failed=false;
  for(const bucket of [...new Set(context.assets.map(a=>mediaBucket(a.mime_type)))]){
   const paths=context.assets.filter(a=>mediaBucket(a.mime_type)===bucket).map(a=>a.storage_path);
   const signed=await settle(()=>db.storage.from(bucket).createSignedUrls(paths,ttl),{data:null,error:'network'});
   if(signed.error)failed=true;
   for(const s of signed.data??[])if(s.path&&s.signedUrl&&!s.error)urls.set(bucket+'\n'+s.path,s.signedUrl);
  }
  const key=(a:{storage_path:string;mime_type:string})=>mediaBucket(a.mime_type)+'\n'+a.storage_path;
  if(failed||context.assets.some(a=>!urls.has(key(a)))){log('media');return {state:'aborted',step:'media'};}
  media=context.assets.map(a=>({url:urls.get(key(a))!,mimeType:a.mime_type}));
 }
 // TikTok : réglages choisis par l'humain qui a validé cette révision (confidentialité, commentaires, divulgation).
 let tiktok:PublishInput['tiktok'];
 if(context.platform==='tiktok'){
  const d=await settle(()=>db.from('publication_deliveries').select('revision_id').eq('id',context.delivery_id).maybeSingle(),{data:null,error:'network'});
  const revision=(d.data as {revision_id?:unknown}|null)?.revision_id;
  if(typeof revision==='string'&&isPublicationUuid(revision)){
   const s=await settle(()=>db.from('publication_tiktok_settings').select('privacy_level,allow_comment,brand_organic,brand_content').eq('revision_id',revision).maybeSingle(),{data:null,error:'network'});
   const row=s.data as {privacy_level?:unknown;allow_comment?:unknown;brand_organic?:unknown;brand_content?:unknown}|null;
   if(row&&typeof row.privacy_level==='string')tiktok={privacyLevel:row.privacy_level,allowComment:row.allow_comment===true,brandOrganic:row.brand_organic===true,brandContent:row.brand_content===true};
  }
 }
 const dispatched=await settle(()=>db.rpc('publication_job_dispatch',held),{data:null,error:{code:'network'}});
 if(dispatched.error)return {state:'stale'};
 if(dispatched.data!==true)return {state:'blocked',reason:'not_ready'};
 const started=clock();let outcome:PublishOutcome;let requestId:string|null=null;
 try{const result=await publisher.publish({platform:context.platform,account:{externalAccountId:context.account.external_account_id,parentExternalId:context.account.parent_external_id},
   text:context.text,media,idempotencyKey:context.idempotency_key,credential,...(tiktok?{tiktok}:{})});outcome=outcomeOf(result);requestId=typeof result.requestId==='string'?result.requestId:null;}
 catch(error){outcome=outcomeOfError(error);}
 let payload:Record<string,unknown>;
 try{payload=outcomePayload(outcome,clock()-started,requestId);}catch{outcome={result:'uncertain',errorCode:'invalid_publisher_result'};payload=outcomePayload(outcome,clock()-started);}
 const done=await settle(()=>db.rpc('publication_job_complete',{...held,p_outcome:payload}),{data:null,error:{code:'network'}});
 // Never call the provider again here: the lease expires and the claim marks the delivery uncertain.
 if(done.error||!done.data){log('complete');return {state:'unconfirmed'};}
 return {state:'completed',deliveryStatus:String((done.data as {delivery_status?:unknown}).delivery_status??''),outcome:outcome.result};
}
// Claims and executes at most one due job. Local / test use only (explicit dependencies, no scheduler).
// maxLateSeconds (scheduler only, socle lot 6): jobs due for longer are blocked (late_schedule) instead of sent.
// platforms (scheduler only, #47, with maxLateSeconds): the job at the head of the queue is claimed only if its platform
// is listed (send fits in the time left in the tick); otherwise nothing is claimed and it stays first for the next tick.
export async function runOnePublicationJob(workerId:string,deps:EngineDeps&{leaseSeconds?:number;maxLateSeconds?:number;platforms?:readonly PublicationPlatform[]}):Promise<ExecutionResult>{
 if(!/^[a-zA-Z0-9_.:-]{1,100}$/.test(workerId))throw Error('Invalid worker id');
 const lease=Math.min(Math.max(deps.leaseSeconds??120,30),900);
 const late=deps.maxLateSeconds===undefined?null:Math.min(Math.max(Math.trunc(deps.maxLateSeconds),60),86400);
 if(deps.platforms&&!deps.platforms.length)return {state:'idle'};
 const claimed=await settle(()=>late===null?deps.db.rpc('publication_job_claim',{p_worker_id:workerId,p_lease_seconds:lease})
  :deps.platforms?deps.db.rpc('publication_job_claim_scheduled',{p_worker_id:workerId,p_lease_seconds:lease,p_max_late_seconds:late,p_platforms:[...deps.platforms]})
  :deps.db.rpc('publication_job_claim_on_time',{p_worker_id:workerId,p_lease_seconds:lease,p_max_late_seconds:late}),{data:null,error:{code:'network'}});
 if(claimed.error){log('claim');return {state:'stale'};}
 if(!claimed.data)return {state:'idle'};
 return executeClaimedPublicationJob(claimed.data as Claim,workerId,deps);
}
