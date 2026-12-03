'use strict';
const {canBridge}=require('./desktop-runtime.cjs');
function runRendererComponent(states,name,start){
  try{start();states[name]='started'}catch{states[name]='failed'}
}
// Chromium's timer functions are WebIDL methods. Storing unbound methods
// in the default timers object causes Illegal invocation in the isolated
// renderer (Node timers used in tests do not enforce a Window receiver).
function createPlayerMonitor(location,world=window,timers={
  setTimeout:(...args)=>globalThis.setTimeout(...args),
  clearTimeout:(...args)=>globalThis.clearTimeout(...args)
}){
  let pending=null,sequence=0;
  const valid=canBridge(location);
  const channel='fk-browser-v1';
  function finish(state){
    if(!pending)return;
    const current=pending;pending=null;timers.clearTimeout(current.timer);current.resolve(state);
  }
  if(valid)world.addEventListener('message',event=>{
    const d=event.data;
    if(event.source!==world||event.origin!==location.origin||d?.channel!==channel||d.side!=='page'||d.type!=='player-status'||d.token!==pending?.token)return;
    const uint=value=>Number.isSafeInteger(value)&&value>=0&&value<=100000;
    if(typeof d.enabled!=='boolean'||typeof d.hasMedia!=='boolean'||typeof d.runtime!=='boolean'||!uint(d.hooked)||!uint(d.count)||!uint(d.scans))return;
    finish({state:'ready',enabled:d.enabled,hooked:d.hooked,count:d.count,hasMedia:d.hasMedia,runtime:d.runtime,scans:d.scans});
  });
  async function read(){
    if(!valid)return {state:'origin'};
    if(pending)return pending.promise;
    const token='ymuc-'+Date.now().toString(36)+'-'+(++sequence).toString(36);
    let resolve;const promise=new Promise(r=>resolve=r);
    pending={token,resolve,promise,timer:timers.setTimeout(()=>finish({state:'timeout'}),1800)};
    try{world.postMessage({channel,side:'extension',type:'player-status-request',token},location.origin)}
    catch{finish({state:'timeout'})}
    return promise;
  }
  return {read};
}
module.exports={runRendererComponent,createPlayerMonitor};
