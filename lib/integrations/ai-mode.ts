import 'server-only';
import type {FetchLike} from './publications-oauth/http';

// Google AI Mode (Agent SEO, étape « ai_mode ») : une lecture DataForSEO live/advanced, adresse fixe, identifiants
// DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD (Basic), délai, aucune redirection, corps borné. Seule la recherche est
// envoyée. Ne journalise rien. Réponse : texte de Google et ses sources citées.
export const AI_MODE_LIVE_URL='https://api.dataforseo.com/v3/serp/google/ai_mode/live/advanced';
const MAX_BODY=3_145_728,TIMEOUT_MS=25_000;
type Reply={status:number;body:unknown};
export interface AiModeTransport{ask:(keyword:string)=>Promise<Reply>}
const validKeyword=(keyword:string)=>typeof keyword==='string'&&keyword.trim().length>=3&&keyword.length<=120&&!/[\u0000-\u001f]/.test(keyword);

export function aiModeTransport(keys:{login?:string|null;password?:string|null},fetchImpl:FetchLike=fetch):AiModeTransport|null{
 const login=keys.login?.trim()||null,password=keys.password?.trim()||null;
 if(!login||!password)return null;
 return {
  ask:async(keyword)=>{
   if(!validKeyword(keyword))throw Error('invalid search');
   // location_code 2250 = France (la ville est dans la recherche), ordinateur, français.
   const response=await fetchImpl(AI_MODE_LIVE_URL,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:`Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`},
    body:JSON.stringify([{keyword:keyword.trim(),location_code:2250,language_code:'fr',device:'desktop',os:'windows'}]),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)});
   const text=await response.text();if(text.length>MAX_BODY)throw Error('ai mode response too large');
   let body:unknown=null;try{body=JSON.parse(text);}catch{body=null;}
   return {status:response.status,body};
  },
 };
}
