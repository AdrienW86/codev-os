import 'server-only';
import type {FetchLike} from './publications-oauth/http';

// Suivi hebdomadaire des positions Google (Agent Veille concurrence) : file « standard » de DataForSEO, la moins chère
// (résultats en quelques minutes, récupérés aux passages suivants du planificateur). Mêmes identifiants que la concurrence
// locale : DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD (Basic). Adresses fixes, délai, aucune redirection, corps borné ;
// seules les recherches sont envoyées. Ne journalise rien. Sans identifiants : null (positions « non relevées »).
export const DATAFORSEO_TASK_POST_URL='https://api.dataforseo.com/v3/serp/google/organic/task_post';
export const DATAFORSEO_TASK_GET_URL='https://api.dataforseo.com/v3/serp/google/organic/task_get/advanced/';
export const DATAFORSEO_USER_URL='https://api.dataforseo.com/v3/appendix/user_data';
const MAX_BODY=3_145_728,TIMEOUT_MS=25_000;
const TASK_ID=/^[0-9a-f-]{20,64}$/i;

export type RanksTransport={
 /** Dépose les recherches (une tâche par recherche, 100 au plus par appel). */
 post:(keywords:readonly string[])=>Promise<{status:number;body:unknown}>;
 /** Résultat d'une tâche déposée (lecture gratuite). */
 get:(taskId:string)=>Promise<{status:number;body:unknown}>;
 /** Solde du compte (lecture gratuite). */
 balance:()=>Promise<{status:number;body:unknown}>;
};

const validKeyword=(keyword:string)=>typeof keyword==='string'&&keyword.trim().length>=3&&keyword.length<=120&&!/[\u0000-\u001f]/.test(keyword);

export function ranksTransport(keys:{login?:string|null;password?:string|null},fetchImpl:FetchLike=fetch):RanksTransport|null{
 const login=keys.login?.trim()||null,password=keys.password?.trim()||null;
 if(!login||!password)return null;
 const auth=`Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
 const call=async(url:string,init:{method:'GET'|'POST';body?:string})=>{
  const response=await fetchImpl(url,{method:init.method,headers:{Accept:'application/json',Authorization:auth,...(init.body?{'Content-Type':'application/json'}:{})},body:init.body,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)});
  const text=await response.text();if(text.length>MAX_BODY)throw Error('dataforseo response too large');
  let body:unknown=null;try{body=JSON.parse(text);}catch{body=null;}
  return {status:response.status,body};
 };
 return {
  post:async(keywords)=>{
   if(!keywords.length||keywords.length>100||!keywords.every(validKeyword))throw Error('invalid search');
   // location_code 2250 = France (la ville est dans la recherche), ordinateur, 20 premiers résultats (2 pages facturées).
   return call(DATAFORSEO_TASK_POST_URL,{method:'POST',body:JSON.stringify(keywords.map((keyword,i)=>({keyword:keyword.trim(),location_code:2250,language_code:'fr',device:'desktop',os:'windows',depth:20,tag:`k${i}`})))});
  },
  get:async(taskId)=>{
   if(!TASK_ID.test(taskId))throw Error('invalid task');
   return call(`${DATAFORSEO_TASK_GET_URL}${taskId}`,{method:'GET'});
  },
  balance:()=>call(DATAFORSEO_USER_URL,{method:'GET'}),
 };
}
