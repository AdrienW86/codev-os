import 'server-only';
import type {FetchLike} from './publications-oauth/http';
import {publicationRetryAfterSeconds} from './publications-retry-after';

// Transport de l'API Buffer (GraphQL, https://api.buffer.com, clé API personnelle du compte Buffer du client).
// Liste FERMÉE d'opérations (aucune requête libre) : compte, chaînes d'une organisation, création d'un post, lecture d'un
// post, posts récents d'une chaîne (rapprochement). Clé dans l'en-tête Authorization uniquement, délai, aucune
// redirection, corps borné, JAMAIS de nouvelle tentative ici (une création peut avoir eu lieu). Ne journalise rien.
export class BufferTransportError extends Error{constructor(readonly kind:'network'|'timeout'|'too_large'|'invalid_operation'){super(`Buffer transport: ${kind}`);}}
const POST_FIELDS='id status channelId externalLink error { message }';
export const BUFFER_OPERATIONS={
 account:'query CodevAccount { account { id organizations { id name } } }',
 channels:'query CodevChannels($input: ChannelsInput!) { channels(input: $input) { id name displayName service organizationId isDisconnected isLocked } }',
 createPost:`mutation CodevCreatePost($input: CreatePostInput!) { createPost(input: $input) { __typename ... on PostActionSuccess { post { ${POST_FIELDS} } } ... on MutationError { message } } }`,
 post:`query CodevPost($input: PostInput!) { post(input: $input) { ${POST_FIELDS} } }`,
 posts:'query CodevPosts($input: PostsInput!, $first: Int) { posts(input: $input, first: $first) { edges { node { id status channelId text createdAt externalLink } } } }',
} as const;
export type BufferOperation=keyof typeof BUFFER_OPERATIONS;
export type BufferRequest={operation:BufferOperation;variables?:Record<string,unknown>;apiKey:string};
export type BufferResponse={status:number;body:unknown;retryAfterSeconds?:number};
export interface BufferTransport{request(request:BufferRequest):Promise<BufferResponse>;
 /** Attente entre deux lectures du statut d'un post (le publisher n'a ni minuterie ni réseau). */
 wait?(ms:number):Promise<void>}
export const BUFFER_API_URL='https://api.buffer.com';
const MAX_BODY=1_048_576,TIMEOUT_MS=20_000;
// Clé API Buffer : caractères imprimables sans espace, longueur bornée (jamais affichée ni journalisée).
export function isBufferApiKey(value:unknown):value is string{return typeof value==='string'&&value.length>=16&&value.length<=512&&/^[\x21-\x7e]+$/.test(value);}
export function bufferTransport(fetchImpl:FetchLike=(url,init)=>fetch(url,init)):BufferTransport{
 return {wait:ms=>new Promise(resolve=>setTimeout(resolve,Math.min(Math.max(ms,0),10_000))),async request(r){
  if(!Object.hasOwn(BUFFER_OPERATIONS,r.operation)||!isBufferApiKey(r.apiKey))throw new BufferTransportError('invalid_operation');
  let response:Response;
  try{response=await fetchImpl(BUFFER_API_URL,{method:'POST',headers:{Authorization:`Bearer ${r.apiKey}`,Accept:'application/json','Content-Type':'application/json'},
   body:JSON.stringify({query:BUFFER_OPERATIONS[r.operation],variables:r.variables??{}}),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)});}
  catch(error){throw new BufferTransportError(error instanceof Error&&error.name==='TimeoutError'?'timeout':'network');}
  if(Number(response.headers.get('content-length')??'0')>MAX_BODY)throw new BufferTransportError('too_large');
  const text=await response.text();if(text.length>MAX_BODY)throw new BufferTransportError('too_large');
  let body:unknown=null;try{body=JSON.parse(text);}catch{body=null;}
  const retryAfter=response.status===429?publicationRetryAfterSeconds(response.headers.get('retry-after')):null;
  return {status:response.status,body,...(retryAfter===null?{}:{retryAfterSeconds:retryAfter})};
 }};
}
