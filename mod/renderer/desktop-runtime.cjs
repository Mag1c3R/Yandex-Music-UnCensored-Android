'use strict';
// This adapter is serialized into the private renderer world. Do not expose it
// through contextBridge in world 0 and do not assign to the app's window.chrome.
function isMusicLocation(location){
  try{
    const u=new URL(location.href);
    if(u.username||u.password||u.port)return false;
    return (u.protocol==='music-application:'&&u.hostname==='desktop')||
      (u.protocol==='https:'&&/^music\.yandex\.(ru|com|by|kz|uz)$/.test(u.hostname));
  }catch{return false}
}
function canBridge(location){
  if(!isMusicLocation(location))return false;
  try{
    const u=new URL(location.href), expected=u.protocol+'//'+u.hostname;
    // Electron registers the desktop scheme as standard/secure. If a target
    // release instead serializes the origin as null, fail closed. No '*'.
    return typeof location.origin==='string'&&location.origin===expected;
  }catch{return false}
}
function sameMusicOrigin(u,location){
  try{
    const own=new URL(location.href);
    return isMusicLocation(location)&&!u.username&&!u.password&&!u.port&&
      u.protocol===own.protocol&&u.hostname===own.hostname;
  }catch{return false}
}
function createDesktopChrome(api,location){
  const UNAVAILABLE='Служба UnCensored недоступна. Перезапусти приложение.';
  const id='ymuc-desktop-private', localTab=0;
  const getURL=file=>'ymuc-desktop://internal/'+file;
  const messageListeners=new Set(), storageListeners=new Set();
  const unavailable=()=>({ok:false,error:UNAVAILABLE});
  const safeApi=api&&typeof api.sendMessage==='function'&&typeof api.get==='function'&&typeof api.set==='function'&&typeof api.onChanged==='function';
  const knownMessages=new Set(['catalog','search','audio','status','refresh','toggle']);
  const notify=(patch,area='local')=>{
    if(area!=='local'||!patch||typeof patch!=='object')return;
    for(const fn of storageListeners){try{fn(patch,'local')}catch{}}
  };
  if(safeApi){try{api.onChanged(notify)}catch{}}
  async function sendMessage(message){
    if(!message||typeof message!=='object')return {ok:false,error:'Неверный запрос'};
    const type=message.type,tabId=message.tabId??localTab;
    if(type==='stage-capture-status'||type==='stage-capture-stop')return {ok:tabId===localTab,active:false,tabId};
    if(type==='stage-capture-start')return {ok:false,active:false,tabId,error:'Спектр звука недоступен в этом режиме приложения'};
    if(!knownMessages.has(type))return {ok:false,error:'Неподдерживаемый запрос'};
    if(!safeApi)return unavailable();
    try{return await api.sendMessage(message)||unavailable()}catch{return unavailable()}
  }
  async function dispatch(tabId,message){
    if(tabId!==localTab||!isMusicLocation(location))return {ok:false,error:'Неизвестное окно'};
    let request;
    const text=v=>typeof v==='string'?v.slice(0,300):'';
    if(message?.kind==='open-restored')request={kind:'open-restored'};
    else if(['native-theme-status','native-wave-diagnostics'].includes(message?.type))request={type:message.type};
    // The settings panel's «Восстановленные треки» screen: state, play one record, toggle/stop.
    else if(message?.kind==='restored-state')request={kind:'restored-state'};
    else if(message?.kind==='restored-control'&&['stop','toggle'].includes(message.action))request={kind:'restored-control',action:message.action};
    else if(message?.kind==='restored-play'&&message.record&&typeof message.record==='object'){
      const r=message.record;request={kind:'restored-play',record:{id:text(r.id),title:text(r.title),artists:text(r.artists),source:r.source==='external'?'external':'verified'}};
    }
    else return {ok:false,error:'Неподдерживаемый запрос'};
    // Dispatch to private content listeners, never into the page or the main IPC.
    // A listener answers at once, or returns true and answers later (playback start).
    const sender={id,url:getURL('popup.html')};
    for(const fn of messageListeners){
      let response,answered=false,settle;const later=new Promise(resolve=>{settle=resolve});
      let keep=false;
      try{keep=fn(request,sender,value=>{if(!answered){answered=true;response=value;settle(value)}})===true}catch{}
      if(answered)return response;
      if(keep)return Promise.race([later,new Promise(resolve=>setTimeout(()=>resolve({ok:false,error:'Компонент не ответил'}),30000))]);
    }
    return {ok:false,error:'Компонент ещё не готов'};
  }
  const listeners=set=>({addListener:fn=>{if(typeof fn==='function')set.add(fn)},removeListener:fn=>set.delete(fn)});
  return Object.freeze({
    runtime:Object.freeze({id,getURL,sendMessage,onMessage:listeners(messageListeners)}),
    storage:Object.freeze({
      local:Object.freeze({
        get:async keys=>{if(!safeApi)throw Error(UNAVAILABLE);return api.get(keys)},
        set:async values=>{if(!safeApi)throw Error(UNAVAILABLE);return api.set(values)}
      }),onChanged:listeners(storageListeners)
    }),
    tabs:Object.freeze({query:async()=>isMusicLocation(location)?[{id:localTab,url:location.href}]:[],sendMessage:dispatch}),
  });
}
module.exports={isMusicLocation,canBridge,sameMusicOrigin,createDesktopChrome};
