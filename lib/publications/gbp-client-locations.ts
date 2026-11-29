// Fiche(s) Google Business Profile d'un client, pour les agents qui lisent la fiche (Avis Google, référencement local).
// Une connexion Google rattache souvent toutes les fiches du compte à chaque client : seule la fiche choisie pour le
// canal Google Business Profile des publications du client lui appartient. Sans canal choisi, une fiche unique est
// retenue ; plusieurs fiches sans choix = aucune, pour ne jamais lire ni répondre sur la fiche d'une autre entreprise.
import type {SupabaseClient} from '@supabase/supabase-js';

export type GbpLocation={client_id:string;external_account_id:string;connection_id:string|null;display_name:string|null};
type AccountRow=GbpLocation&{id:string};
type ChannelRow={client_id:string;publication_account_id:string|null;enabled:boolean|null};

/** Fonction pure : fiches retenues pour chaque client à partir des comptes connectés et des canaux de publication. */
export function pickClientGbpLocations(accounts:readonly AccountRow[],channels:readonly ChannelRow[]):GbpLocation[]{
 const chosen=new Map<string,Set<string>>();
 for(const c of channels){
  if(!c.enabled||!c.publication_account_id)continue;
  chosen.set(c.client_id,(chosen.get(c.client_id)??new Set()).add(c.publication_account_id));
 }
 const byClient=new Map<string,AccountRow[]>();
 for(const a of accounts)byClient.set(a.client_id,[...(byClient.get(a.client_id)??[]),a]);
 const out:GbpLocation[]=[];
 for(const [clientId,rows] of byClient){
  const ids=chosen.get(clientId);
  const kept=ids?rows.filter(r=>ids.has(r.id)):(new Set(rows.map(r=>r.external_account_id)).size===1?rows.slice(0,1):[]);
  const seen=new Set<string>();
  for(const r of kept){if(seen.has(r.external_account_id))continue;seen.add(r.external_account_id);out.push({client_id:r.client_id,external_account_id:r.external_account_id,connection_id:r.connection_id,display_name:r.display_name});}
 }
 return out;
}

/** Fiches actives retenues (un client ou tous). Les canaux absents (migration non appliquée) laissent la règle de la fiche unique. */
export async function clientGbpLocations(db:SupabaseClient,clientId?:string):Promise<GbpLocation[]>{
 let accounts=db.from('publication_accounts').select('id,client_id,external_account_id,connection_id,display_name').eq('platform','google_business_profile').eq('status','active').limit(1000);
 if(clientId)accounts=accounts.eq('client_id',clientId);
 let channels=db.from('publication_project_channels').select('client_id,publication_account_id,enabled').eq('platform','google_business_profile').limit(1000);
 if(clientId)channels=channels.eq('client_id',clientId);
 const [a,c]=await Promise.all([accounts,channels]);
 if(a.error)throw Error('accounts read');
 return pickClientGbpLocations((a.data??[]) as AccountRow[],c.error?[]:(c.data??[]) as ChannelRow[]);
}
