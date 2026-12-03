'use strict';
// Strict route/identity helpers for the desktop's native album link format.
const {sameMusicOrigin}=require('./desktop-runtime.cjs');
function trackIdFromNativeUrl(value,location){
  try{
    if(typeof value!=='string'||value.length>2048)return '';
    const u=new URL(value,location.href);
    if(!sameMusicOrigin(u,location))return '';
    const direct=/^\/(?:album\/\d+\/)?track\/(\d{1,20})\/?$/.exec(u.pathname)?.[1]||'';
    const query=u.searchParams.getAll('trackId');
    if(query.length>1||query.length===1&&!/^\d{1,20}$/.test(query[0]))return '';
    if(direct)return query.length&&query[0]!==direct?'':direct;
    // The exported desktop renderer links a current track to its album with
    // ?trackId=. Never infer an ID from arbitrary page links or search params.
    if(!/^\/album\/\d+\/?$/.test(u.pathname))return '';
    return query[0]||'';
  }catch{return ''}
}
function readDesktopTrackIdentity(doc,location,metadataTitle){
  const normalize=value=>typeof value==='string'?value.normalize('NFKC').toLocaleLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim():'';
  const title=normalize(metadataTitle);
  if(!title)return null;
  try{
    const url=new URL(location.href);
    if(url.protocol!=='music-application:'||url.hostname!=='desktop'||url.port||url.username||url.password)return null;
    const identities=new Set();
    const nodes=doc.querySelectorAll('[data-test-id="VIBE_PLAYERBAR"], [data-test-id="PLAYERBAR_DESKTOP"], section[class*="PlayerBarDesktop"], [data-test-id="NEXT_TRACK_BUTTON"]');
    // Read only the current entity ID/title of a visible playback model. No
    // controller commands, API client, credentials, or other model data.
    let count=0;for(const node of nodes){
      if(count++>=12)break;
      if(node.hidden||node.isConnected===false||node.getAttribute?.('aria-hidden')==='true'||node.getClientRects&&!node.getClientRects().length)continue;
      const key=Object.keys(node).find(k=>k.startsWith('__reactFiber'));
      for(let f=key&&node[key],n=0;f&&n<220;f=f.return,n++){
        const root=f.memoizedProps?.value;
        if(!root||root.isRootModel!==true)continue;
        const meta=root.sonataState?.entityMeta;
        const id=typeof meta?.id==='string'||typeof meta?.id==='number'&&Number.isSafeInteger(meta.id)?String(meta.id):'';
        if(/^\d{1,20}$/.test(id)&&normalize(meta?.title)===title)identities.add(id);
      }
    }
    return identities.size===1?{id:identities.values().next().value,title}:null;
  }catch{return null}
}
module.exports={trackIdFromNativeUrl,readDesktopTrackIdentity};
