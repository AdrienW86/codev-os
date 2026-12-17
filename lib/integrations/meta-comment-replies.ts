import 'server-only';
import {createHmac} from 'node:crypto';
import {META_GRAPH_VERSION,type MetaOAuthConfig} from './publications-oauth/config';
import type {FetchLike} from './publications-oauth/http';

// Transport Meta en ÉCRITURE, limité à une seule opération : répondre publiquement à un commentaire au nom de la Page
// (Agent Messages et commentaires). Facebook : POST /{comment-id}/comments (pages_manage_engagement). Instagram :
// POST /{ig-comment-id}/replies (instagram_manage_comments). Jeton de Page dans l'en-tête Authorization,
// appsecret_proof, délai, aucune redirection, corps borné. Ne masque, ne supprime et ne lit rien d'autre. Ne journalise rien.
export type MetaCommentReply={platform:'facebook'|'instagram';commentId:string;message:string;token:string};
export interface MetaCommentReplyTransport{reply(request:MetaCommentReply):Promise<{status:number;body:unknown}>}
const GRAPH=`https://graph.facebook.com/${META_GRAPH_VERSION}/`;
const ID=/^[0-9]{1,40}(_[0-9]{1,40})?$/;
const MAX_BODY=65_536,TIMEOUT_MS=15_000;
export function metaCommentReplyTransport(config:Pick<MetaOAuthConfig,'appSecret'>,fetchImpl:FetchLike=fetch):MetaCommentReplyTransport{
 return {async reply(r){
  const message=r.message.trim();
  if(!ID.test(r.commentId)||!r.token||message.length<1||message.length>1000)throw Error('invalid reply request');
  const edge=r.platform==='facebook'?'comments':r.platform==='instagram'?'replies':null;
  if(!edge)throw Error('invalid reply request');
  const params=new URLSearchParams({message,appsecret_proof:createHmac('sha256',config.appSecret).update(r.token).digest('hex')});
  const response=await fetchImpl(`${GRAPH}${r.commentId}/${edge}`,{method:'POST',headers:{Authorization:`Bearer ${r.token}`,Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},body:params.toString(),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)});
  const text=await response.text();if(text.length>MAX_BODY)throw Error('reply response too large');
  let body:unknown=null;try{body=JSON.parse(text);}catch{body=null;}
  return {status:response.status,body};
 }};
}
