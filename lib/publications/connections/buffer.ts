import 'server-only';
import {isBufferApiKey,type BufferTransport} from '@/lib/integrations/buffer-api';
import {ConnectionProviderError,type ConnectionValidation} from './providers';
import type {ProviderCredential} from './vault';
import type {BufferChannel} from './model';

// Connexion Buffer : pas d'OAuth, le client crée son compte Buffer (offre gratuite : API incluse) et une clé API
// personnelle (publish.buffer.com/settings/api), saisie par un administrateur dans CODE-V OS. La clé est vérifiée chez
// Buffer, puis rangée chiffrée dans le coffre comme un jeton (jamais affichée, jamais journalisée, jamais dans Git).
// Les comptes publiables sont les chaînes TikTok du compte Buffer (une par organisation). Aucune réponse du fournisseur
// n'est journalisée ni renvoyée à l'interface.
const record=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const text=(v:unknown,max=300):string|null=>typeof v==='string'&&v.length>=1&&v.length<=max?v:null;
const ID=/^[A-Za-z0-9_-]{1,100}$/;
export interface BufferConnectionProvider{
 /** Vérifie la clé chez Buffer et renvoie le secret à ranger dans le coffre (subject = identifiant du compte Buffer). */
 credentialOf(apiKey:string):Promise<ProviderCredential>;
 validateConnection(credential:ProviderCredential):Promise<ConnectionValidation>;
 listChannels(credential:ProviderCredential):Promise<BufferChannel[]>;
}
// Codes GraphQL et statuts HTTP → nature de l'erreur (clé révoquée, droits, débit, indisponible).
export function bufferFailure(status:number,body:unknown):ConnectionProviderError{
 const errors=Array.isArray(record(body).errors)?record(body).errors as unknown[]:[];
 const codes=errors.map(e=>String(record(record(e).extensions).code??'')).join(' ');
 if(status===401||/UNAUTHENTICATED/.test(codes))return new ConnectionProviderError('revoked');
 if(status===403||/FORBIDDEN/.test(codes))return new ConnectionProviderError('permission');
 if(status===429||/RATE_LIMIT/.test(codes))return new ConnectionProviderError('rate_limited');
 if(status>=500)return new ConnectionProviderError('unavailable');
 return new ConnectionProviderError('invalid');
}
export function createBufferConnectionProvider(transport:BufferTransport):BufferConnectionProvider{
 const call=async(operation:'account'|'channels',apiKey:string,variables?:Record<string,unknown>)=>{
  if(!isBufferApiKey(apiKey))throw new ConnectionProviderError('invalid');
  let r;try{r=await transport.request({operation,apiKey,variables});}catch{throw new ConnectionProviderError('unavailable');}
  const body=record(r.body);
  if(r.status!==200||(Array.isArray(body.errors)&&body.errors.length)||!body.data||typeof body.data!=='object')throw bufferFailure(r.status,r.body);
  return record(body.data);};
 const account=async(apiKey:string)=>{
  const a=record((await call('account',apiKey)).account),id=text(a.id,100);
  if(!id||!ID.test(id))throw new ConnectionProviderError('invalid');
  const organizations=(Array.isArray(a.organizations)?a.organizations:[]).map(o=>text(record(o).id,100)).filter((o):o is string=>Boolean(o&&ID.test(o))).slice(0,20);
  return {id,organizations};};
 const provider:BufferConnectionProvider={
  async credentialOf(apiKey){const a=await account(apiKey);return {accessToken:apiKey,refreshToken:null,expiresAt:null,scopes:[],provider:'buffer',subject:a.id};},
  async validateConnection(credential){
   try{const a=await account(credential.accessToken);return {status:'active',externalIdentity:a.id};}
   catch(e){if(e instanceof ConnectionProviderError&&e.kind==='revoked')return {status:'revoked',externalIdentity:null};throw e;}},
  async listChannels(credential){
   const {organizations}=await account(credential.accessToken);const channels:BufferChannel[]=[];
   for(const organizationId of organizations){
    const list=(await call('channels',credential.accessToken,{input:{organizationId}})).channels;
    for(const c of Array.isArray(list)?list:[]){const ch=record(c),id=text(ch.id,100),service=text(ch.service,40);
     if(id&&ID.test(id)&&service)channels.push({id,name:text(ch.name,200),displayName:text(ch.displayName,200),service,organizationId:text(ch.organizationId,100)??organizationId,
      isDisconnected:ch.isDisconnected===true,isLocked:ch.isLocked===true});}
   }
   return channels;},
 };
 return provider;
}
