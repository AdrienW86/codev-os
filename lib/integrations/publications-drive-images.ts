import 'server-only';
// Lecture Drive des images livrées par ChatGPT (lib/publications/photo-agent/request-service.ts). Même accès lecture seule
// que la photothèque ; aucun jeton n'est journalisé.
import {driveAccessTokenSource,driveCredentials} from './google-drive-oauth';
import {MAX_DRIVE_IMAGE_BYTES,isDriveId,type DriveFileMeta} from '@/lib/publications/photo-agent/requests';

export type DriveImageReader={meta(fileId:string):Promise<DriveFileMeta|null>;parents(folderId:string):Promise<string[]>;download(fileId:string):Promise<Uint8Array>};

export function driveImageReader():DriveImageReader{
 const token=driveAccessTokenSource(driveCredentials());
 const base='https://www.googleapis.com/drive/v3/files';
 const get=async(url:URL)=>fetch(url,{headers:{Authorization:`Bearer ${await token()}`},signal:AbortSignal.timeout(20000),cache:'no-store',redirect:'error'});
 const metaOf=async(id:string,fields:string)=>{
  if(!isDriveId(id))return null;
  const url=new URL(`${base}/${id}`);url.searchParams.set('fields',fields);url.searchParams.set('supportsAllDrives','true');
  const r=await get(url);if(r.status===404)return null;if(!r.ok)throw Error('Drive read failed');
  return await r.json() as DriveFileMeta;
 };
 return {
  meta:id=>metaOf(id,'mimeType,size,trashed,parents'),
  parents:async id=>(await metaOf(id,'parents'))?.parents??[],
  async download(id){
   const url=new URL(`${base}/${id}`);url.searchParams.set('alt','media');url.searchParams.set('supportsAllDrives','true');
   const r=await get(url);if(!r.ok||!r.body)throw Error('Drive download failed');
   const reader=r.body.getReader();const chunks:Uint8Array[]=[];let size=0;
   for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_DRIVE_IMAGE_BYTES){await reader.cancel();throw Error('Image too large');}chunks.push(value);}
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
  },
 };
}

