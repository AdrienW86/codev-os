import 'server-only';
import type {FetchLike} from './publications-oauth/http';

// Concurrence locale (architecture des agents, lot 7). Deux lectures, chacune limitée à une seule adresse fixe :
//  - Google Places API (New) searchText, clé GOOGLE_PLACES_API_KEY (en-tête), masque de champs fermé ;
//  - DataForSEO SERP Google Maps live/advanced, identifiants DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD (Basic).
// Délai, aucune redirection, corps borné ; la recherche (« métier ville ») est le seul contenu envoyé. Ne journalise rien.
/** coordinate : point de la carte de positions (DataForSEO seulement) ; sans lui, recherche à l'échelle de la France. */
export type CompetitionSearch={keyword:string;coordinate?:{lat:number;lng:number}};
type Reply={status:number;body:unknown};
/** File d'attente DataForSEO (mode Standard, ~5 min, 3,3 fois moins cher que Live) : envoi groupé, liste des tâches prêtes, lecture. */
export interface MapsQueue{
 post:(tasks:{keyword:string;coordinate:{lat:number;lng:number};tag:string}[])=>Promise<Reply>;
 ready:()=>Promise<Reply>;
 get:(id:string)=>Promise<Reply>;
}
export interface LocalCompetitionTransport{
 places:((search:CompetitionSearch)=>Promise<Reply>)|null;
 dataforseo:((search:CompetitionSearch)=>Promise<Reply>)|null;
 /** Absent des transports de test : la carte de positions reste alors en Live. */
 mapsQueue?:MapsQueue|null;
}
export const PLACES_SEARCH_URL='https://places.googleapis.com/v1/places:searchText';
export const DATAFORSEO_MAPS_URL='https://api.dataforseo.com/v3/serp/google/maps/live/advanced';
export const DATAFORSEO_MAPS_TASK_POST_URL='https://api.dataforseo.com/v3/serp/google/maps/task_post';
export const DATAFORSEO_MAPS_TASKS_READY_URL='https://api.dataforseo.com/v3/serp/google/maps/tasks_ready';
export const DATAFORSEO_MAPS_TASK_GET_URL='https://api.dataforseo.com/v3/serp/google/maps/task_get/advanced/';
/** Identifiant de tâche DataForSEO (GUID) : seul contenu variable placé dans l'adresse de lecture. */
export const TASK_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAG=/^[a-z0-9|:._-]{1,255}$/i;
export const PLACES_FIELDS='places.id,places.displayName,places.rating,places.userRatingCount,places.websiteUri,places.businessStatus';
const MAX_BODY=2_097_152,TIMEOUT_MS=25_000;

async function post(fetchImpl:FetchLike,url:string,headers:Record<string,string>,body?:unknown){
 const init=body===undefined?{method:'GET',headers:{Accept:'application/json',...headers}}:{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json',...headers},body:JSON.stringify(body)};
 const response=await fetchImpl(url,{...init,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)});
 const text=await response.text();if(text.length>MAX_BODY)throw Error('competition response too large');
 let parsed:unknown=null;try{parsed=JSON.parse(text);}catch{parsed=null;}
 return {status:response.status,body:parsed};
}
const validKeyword=(keyword:string)=>typeof keyword==='string'&&keyword.trim().length>=3&&keyword.length<=120&&!/[\u0000-\u001f]/.test(keyword);
const validCoordinate=(c:{lat:number;lng:number})=>Number.isFinite(c.lat)&&Number.isFinite(c.lng)&&Math.abs(c.lat)<=90&&Math.abs(c.lng)<=180;
// Paramètres communs Live et file d'attente : appareil mobile, 20 résultats, zoom 14 autour du point.
const mapsTask=(keyword:string,coordinate?:{lat:number;lng:number})=>({keyword:keyword.trim(),...(coordinate?{location_coordinate:`${coordinate.lat.toFixed(6)},${coordinate.lng.toFixed(6)},14z`}:{location_code:2250}),language_code:'fr',device:'mobile',os:'android',depth:20});

export function localCompetitionTransport(keys:{placesKey?:string|null;dataforseoLogin?:string|null;dataforseoPassword?:string|null},fetchImpl:FetchLike=fetch):LocalCompetitionTransport{
 const placesKey=keys.placesKey?.trim()||null;
 const login=keys.dataforseoLogin?.trim()||null,password=keys.dataforseoPassword?.trim()||null;
 return {
  places:placesKey?async({keyword})=>{
   if(!validKeyword(keyword))throw Error('invalid search');
   return post(fetchImpl,PLACES_SEARCH_URL,{'X-Goog-Api-Key':placesKey,'X-Goog-FieldMask':PLACES_FIELDS},{textQuery:keyword.trim(),languageCode:'fr',regionCode:'FR',pageSize:20});
  }:null,
  dataforseo:login&&password?async({keyword,coordinate})=>{
   if(!validKeyword(keyword))throw Error('invalid search');
   if(coordinate&&!validCoordinate(coordinate))throw Error('invalid coordinate');
   // Sans point : location_code 2250 = France, la ville est dans la recherche. Avec point : recherche faite depuis ce
   // point (carte de positions), zoom 14. Appareil mobile, 20 résultats.
   return post(fetchImpl,DATAFORSEO_MAPS_URL,{Authorization:basic(login,password)},[mapsTask(keyword,coordinate)]);
  }:null,
  mapsQueue:login&&password?{
   post:async(tasks)=>{
    if(!tasks.length||tasks.length>100)throw Error('invalid batch');
    for(const task of tasks)if(!validKeyword(task.keyword)||!validCoordinate(task.coordinate)||!TAG.test(task.tag))throw Error('invalid task');
    // priority 1 = file normale (Standard). Le tag revient avec la tâche prête : il porte client, recherche et point.
    return post(fetchImpl,DATAFORSEO_MAPS_TASK_POST_URL,{Authorization:basic(login,password)},tasks.map(task=>({...mapsTask(task.keyword,task.coordinate),priority:1,tag:task.tag})));
   },
   ready:()=>post(fetchImpl,DATAFORSEO_MAPS_TASKS_READY_URL,{Authorization:basic(login,password)}),
   get:async(id)=>{if(!TASK_ID.test(id))throw Error('invalid task id');return post(fetchImpl,DATAFORSEO_MAPS_TASK_GET_URL+id,{Authorization:basic(login,password)});},
  }:null,
 };
}
const basic=(login:string,password:string)=>`Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
