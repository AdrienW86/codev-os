import 'server-only';
import type {FetchLike} from './publications-oauth/http';

// ChatGPT, Gemini et Claude (Agent SEO, étape « ai_mode ») : DataForSEO AI Optimization, LLM Responses en direct,
// recherche web activée (France, ville du client). Adresses fixes, identifiants DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD
// (Basic), délai, aucune redirection, corps borné. Seule la question est envoyée. Ne journalise rien.
export const ASSISTANT_ENGINES=['chat_gpt','gemini','claude'] as const;
export type AssistantEngine=typeof ASSISTANT_ENGINES[number];
const BASE='https://api.dataforseo.com/v3/ai_optimization/';
export const assistantLiveUrl=(engine:AssistantEngine)=>`${BASE}${engine}/llm_responses/live`;
export const assistantModelsUrl=(engine:AssistantEngine)=>`${BASE}${engine}/llm_responses/models`;
const MAX_BODY=3_145_728,TIMEOUT_MS=55_000;
type Reply={status:number;body:unknown};
export type AssistantQuestion={engine:AssistantEngine;model:string;prompt:string;city:string|null};
export interface AssistantTransport{models:(engine:AssistantEngine)=>Promise<Reply>;ask:(question:AssistantQuestion)=>Promise<Reply>}
const validPrompt=(prompt:string)=>typeof prompt==='string'&&prompt.trim().length>=10&&prompt.length<=500&&!/[\u0000-\u001f]/.test(prompt);
const validModel=(model:string)=>/^[a-z0-9][a-z0-9.:-]{1,80}$/i.test(model);

export function assistantTransport(keys:{login?:string|null;password?:string|null},fetchImpl:FetchLike=fetch):AssistantTransport|null{
 const login=keys.login?.trim()||null,password=keys.password?.trim()||null;
 if(!login||!password)return null;
 const auth=`Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
 const read=async(response:Response):Promise<Reply>=>{
  const text=await response.text();if(text.length>MAX_BODY)throw Error('assistant response too large');
  let body:unknown=null;try{body=JSON.parse(text);}catch{body=null;}
  return {status:response.status,body};
 };
 return {
  models:async(engine)=>{
   if(!ASSISTANT_ENGINES.includes(engine))throw Error('invalid engine');
   return read(await fetchImpl(assistantModelsUrl(engine),{method:'GET',headers:{Accept:'application/json',Authorization:auth},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15_000)}));
  },
  ask:async({engine,model,prompt,city})=>{
   if(!ASSISTANT_ENGINES.includes(engine)||!validModel(model)||!validPrompt(prompt))throw Error('invalid question');
   const task:Record<string,unknown>={user_prompt:prompt.trim(),model_name:model,web_search:true,max_output_tokens:2048};
   // Localisation de la recherche web : acceptée par ChatGPT et Claude, pas par Gemini (la ville est dans la question).
   if(engine!=='gemini'){task.web_search_country_iso_code='FR';if(city&&/^[\p{L} '-]{2,60}$/u.test(city))task.web_search_city=city;}
   return read(await fetchImpl(assistantLiveUrl(engine),{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:auth},
    body:JSON.stringify([task]),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)}));
  },
 };
}
