import 'server-only';
import type {FetchLike} from './publications-oauth/http';

// Positions Google (Agent SEO, étape « organic_rank ») : deux lectures DataForSEO, adresses fixes, identifiants
// DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD (Basic), délai, aucune redirection, corps borné. Seule la recherche (et le
// domaine du client pour arrêter la lecture dès qu'il est trouvé) est envoyée. Ne journalise rien.
//  - Google organique live/advanced : 20 premiers résultats, bloc AI Overview compris ;
//  - Google AI Mode live/advanced : réponse conversationnelle de Google et ses sources.
export const ORGANIC_LIVE_URL='https://api.dataforseo.com/v3/serp/google/organic/live/advanced';
export const AI_MODE_LIVE_URL='https://api.dataforseo.com/v3/serp/google/ai_mode/live/advanced';
const MAX_BODY=3_145_728,TIMEOUT_MS=25_000;
type Reply={status:number;body:unknown};
export interface OrganicRankTransport{
 /** stopDomain : la lecture s'arrête à la page où ce domaine apparaît (moins de pages facturées). */
 organic:(search:{keyword:string;stopDomain?:string|null})=>Promise<Reply>;
 aiMode:(keyword:string)=>Promise<Reply>;
}
const validKeyword=(keyword:string)=>typeof keyword==='string'&&keyword.trim().length>=3&&keyword.length<=120&&!/[\u0000-\u001f]/.test(keyword);
const DOMAIN=/^(?=.{3,120}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

export function organicRankTransport(keys:{login?:string|null;password?:string|null},fetchImpl:FetchLike=fetch):OrganicRankTransport|null{
 const login=keys.login?.trim()||null,password=keys.password?.trim()||null;
 if(!login||!password)return null;
 const send=async(url:string,task:Record<string,unknown>):Promise<Reply>=>{
  const response=await fetchImpl(url,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:`Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`},
   body:JSON.stringify([task]),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)});
  const text=await response.text();if(text.length>MAX_BODY)throw Error('serp response too large');
  let body:unknown=null;try{body=JSON.parse(text);}catch{body=null;}
  return {status:response.status,body};
 };
 // location_code 2250 = France (la ville est dans la recherche), ordinateur, français.
 const base=(keyword:string)=>({keyword:keyword.trim(),location_code:2250,language_code:'fr',device:'desktop',os:'windows'});
 return {
  organic:async({keyword,stopDomain})=>{
   if(!validKeyword(keyword))throw Error('invalid search');
   const stop=stopDomain&&DOMAIN.test(stopDomain)?{stop_crawl_on_match:[{match_value:stopDomain.toLowerCase(),match_type:'with_subdomains'}]}:{};
   return send(ORGANIC_LIVE_URL,{...base(keyword),depth:20,...stop});
  },
  aiMode:async(keyword)=>{
   if(!validKeyword(keyword))throw Error('invalid search');
   return send(AI_MODE_LIVE_URL,base(keyword));
  },
 };
}
