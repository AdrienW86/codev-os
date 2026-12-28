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
 /**
  * Dépose les recherches (une tâche par recherche, 100 au plus par appel). near : point de la zone du client (centre de
  * la carte Google Maps) ; les annonces Google Ads ciblées sur la ville ne s'affichent qu'aux internautes de la zone.
  */
 post:(keywords:readonly string[],near?:{lat:number;lng:number}|null)=>Promise<{status:number;body:unknown}>;
 /** Dépose une recherche par point (carte des annonces Google) : chaque tâche part de son propre point, 100 au plus. */
 postAt:(jobs:readonly {keyword:string;lat:number;lng:number}[],options?:{depth?:10|20;device?:'desktop'|'mobile'})=>Promise<{status:number;body:unknown}>;
 /** Résultat d'une tâche déposée (lecture gratuite). */
 get:(taskId:string)=>Promise<{status:number;body:unknown}>;
 /** Solde du compte (lecture gratuite). */
 balance:()=>Promise<{status:number;body:unknown}>;
};

const validPoint=(p:{lat:number;lng:number})=>Number.isFinite(p.lat)&&Number.isFinite(p.lng)&&Math.abs(p.lat)<=90&&Math.abs(p.lng)<=180;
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
  post:async(keywords,near)=>{
   if(!keywords.length||keywords.length>100||!keywords.every(validKeyword))throw Error('invalid search');
   if(near&&!validPoint(near))throw Error('invalid coordinate');
   // Sans point : location_code 2250 = France (la ville est dans la recherche). Avec point : recherche faite depuis la
   // zone du client (« latitude,longitude,rayon »). Ordinateur, 20 premiers résultats (2 pages facturées).
   const where=near?{location_coordinate:`${near.lat.toFixed(6)},${near.lng.toFixed(6)},200`}:{location_code:2250};
   return call(DATAFORSEO_TASK_POST_URL,{method:'POST',body:JSON.stringify(keywords.map((keyword,i)=>({keyword:keyword.trim(),...where,language_code:'fr',device:'desktop',os:'windows',depth:20,tag:`k${i}`})))});
  },
  postAt:async(jobs,options)=>{
   if(!jobs.length||jobs.length>100||!jobs.every(job=>validKeyword(job.keyword)&&validPoint(job)))throw Error('invalid search');
   // Profondeur 20 sur ordinateur par défaut (2 pages facturées) ; le classement quotidien par mot clé demande la 1re page
   // seulement (10) sur mobile, l'appareil de la plupart des clics Google Ads des artisans.
   const depth=options?.depth===10?10:20,device=options?.device==='mobile'?{device:'mobile',os:'android'}:{device:'desktop',os:'windows'};
   return call(DATAFORSEO_TASK_POST_URL,{method:'POST',body:JSON.stringify(jobs.map((job,i)=>({keyword:job.keyword.trim(),location_coordinate:`${job.lat.toFixed(6)},${job.lng.toFixed(6)},200`,language_code:'fr',...device,depth,tag:`p${i}`})))});
  },
  get:async(taskId)=>{
   if(!TASK_ID.test(taskId))throw Error('invalid task');
   return call(`${DATAFORSEO_TASK_GET_URL}${taskId}`,{method:'GET'});
  },
  balance:()=>call(DATAFORSEO_USER_URL,{method:'GET'}),
 };
}
