'use strict';
// Builds the two scripts the Android app injects, from the desktop mod sources in mod/:
//   app/src/main/assets/ymuc/page.js     — runs in music.yandex.* at document start
//   app/src/main/assets/service/*        — catalogue service in a private WebView
// Run: node tools/build-assets.cjs
const fs=require('node:fs');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'..');
const MOD=path.join(ROOT,'mod');
const OUT=path.join(ROOT,'app/src/main/assets');
const {buildRendererMainBundle,buildRendererIsolatedBundle,buildRendererCSS}=require(path.join(MOD,'renderer/bundle.cjs'));
const read=p=>fs.readFileSync(path.join(MOD,p),'utf8');
const write=(p,s)=>{const f=path.join(OUT,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,s);return s.length};

// The desktop settings companion, adapted for touch: a draggable round gear and a
// full-screen panel. Atmosphere (cover theme, visualisers) is not part of the Android build.
const GEAR='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.47.47 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87a.47.47 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.48.48 0 0 0-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>';
const CLOSE='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
// Drag the gear anywhere; on release it snaps to the nearest side and the place is remembered.
const DRAG=`{const KEY='ymuc-gear-position',SIZE=52,M=12;
let saved=null;try{saved=JSON.parse(localStorage.getItem(KEY)||'null')}catch{}
const place=(side,fy)=>{const maxY=Math.max(M,innerHeight-SIZE-M);const y=Math.min(maxY,Math.max(M,fy*innerHeight));
  host.style.setProperty('--ymuc-left',(side==='left'?M:innerWidth-SIZE-M)+'px');host.style.setProperty('--ymuc-top',y+'px')};
let side=saved&&saved.side==='left'?'left':'right',fy=saved&&Number.isFinite(saved.y)?saved.y:58/innerHeight;
place(side,fy);addEventListener('resize',()=>place(side,fy));
let drag=null,moved=false;
toggle.addEventListener('pointerdown',e=>{if(e.button!==0&&e.pointerType==='mouse')return;const r=toggle.getBoundingClientRect();
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,dx:e.clientX-r.left,dy:e.clientY-r.top};moved=false});
toggle.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;
  if(!moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<8)return;
  if(!moved){moved=true;toggle.setAttribute('data-dragging','');try{toggle.setPointerCapture(e.pointerId)}catch{}}
  e.preventDefault();
  const x=Math.min(innerWidth-SIZE-M,Math.max(M,e.clientX-drag.dx)),y=Math.min(innerHeight-SIZE-M,Math.max(M,e.clientY-drag.dy));
  host.style.setProperty('--ymuc-left',x+'px');host.style.setProperty('--ymuc-top',y+'px')});
const drop=e=>{if(!drag||e.pointerId!==drag.id)return;drag=null;if(!moved)return;toggle.removeAttribute('data-dragging');
  const r=toggle.getBoundingClientRect();side=r.left+SIZE/2<innerWidth/2?'left':'right';fy=r.top/innerHeight;place(side,fy);
  try{localStorage.setItem(KEY,JSON.stringify({side,y:fy}))}catch{}};
toggle.addEventListener('pointerup',drop);toggle.addEventListener('pointercancel',drop);
toggle.addEventListener('click',e=>{if(moved){moved=false;e.preventDefault();e.stopImmediatePropagation()}},true);}`;
function androidIsolated(){
  let b=buildRendererIsolatedBundle({sources:['search.js']});
  const swaps=[
    ["toggle.textContent='⚙ UnCensored'","toggle.innerHTML="+JSON.stringify(GEAR)],
    ["settingsRoot.append(toggle,content);",
     "{const bar=document.createElement('div');bar.id='ymuc-android-bar';const t=document.createElement('span');t.innerHTML='<b>UnCensored</b>';"+
     "const x=document.createElement('button');x.type='button';x.id='ymuc-android-close';x.innerHTML="+JSON.stringify(CLOSE)+";x.setAttribute('aria-label','Закрыть');"+
     "x.addEventListener('click',()=>toggle.click());bar.append(t,x);content.prepend(bar);const up=document.createElement('div');up.id='ymuc-android-update';const v=document.createElement('span');v.textContent='Приложение';const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent='Проверить обновления';b.addEventListener('click',()=>{ymucApp('checkUpdate').catch(()=>{})});up.append(v,b);const m=content.querySelector('main');(m||content).append(up);ymucApp('info').then(i=>{if(i&&i.version)v.textContent='Приложение '+i.version}).catch(()=>{})}"+DRAG+"settingsRoot.append(toggle,content);"],
    // Android Back closes the panel first (MainActivity dispatches this event).
    ["toggle.addEventListener('click',()=>settingsVisible()?closeSettings():openSettings());",
     "toggle.addEventListener('click',()=>settingsVisible()?closeSettings():openSettings());"+
     "window.addEventListener('ymuc-android-back',e=>{if(settingsVisible()){e.preventDefault();closeSettings(false)}});"],
    ["const toggle=document.createElement('button');","attachPrivateStyles(settingsRoot,"+JSON.stringify(read('android-panel.css'))+");const toggle=document.createElement('button');"],
    // No floating "Восстановленные треки" launcher: the search opens from the gear panel.
    ["root.append(panel,launcher);","launcher.hidden=true;root.append(panel,launcher);"],
    // Restored-tracks window in the Yandex palette (same as the settings panel).
    ["--ink:#f4f3ef;--muted:#a6a8ad;--base:#0c0d0f;--layer:#17191c;--edge:#303237;--lime:#d9ff65;",
     "--ink:#fff;--muted:rgba(255,255,255,.6);--base:#121212;--layer:#1d1d1d;--edge:rgba(255,255,255,.1);--lime:#ff0;",
     "--ink:#fff;--muted:rgba(255,255,255,.6);--base:#121212;--layer:#1d1d1d;--edge:rgba(255,255,255,.1);--lime:#ff0;"],
    ['font:13px/1.45 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif','font:14px/1.45 "YS Text",system-ui,sans-serif','font:14px/1.45 "YS Text"'],
    ["background:var(--lime);color:#182010","background:var(--lime);color:#000","--lime:#ff0;"],
    // URL/route watcher of the restored-tracks search: 850 ms is needlessly busy on a phone.
    ["syncSite()},850);","syncSite()},2000);"],
    // Searching on the site must not pop up the restored-tracks window: it opens only from the gear panel.
    ["{if(automatic&&!dismissed)setOpened(true);return}","{return}",null],
    ["if(automatic&&total>0&&rows.length>0&&!dismissed)setOpened(true)","void 0",null],
  ];
  // Swaps marked `done` may already be part of the shared mod (Yandex-Music-UnCensored-Core):
  // then their marker must be present instead. Anything else missing means the bundle changed.
  for(const [from,to,done] of swaps){
    if(b.includes(from)){b=b.replace(from,to);continue}
    if(done!==undefined&&(done===null?true:b.includes(done)))continue;
    throw Error('bundle changed, cannot patch: '+from);
  }
  // Remaining lime-green tints of the desktop look → yellow tints of the Yandex palette.
  const tints={'#e8ffaf':'#ffff99','#efffc455':'#ffff6655','#a6c45b':'#e6e600','#687c43':'#6b6b1f','#65754a':'#66662a','#3a4b29':'#3d3d14',
    '#37412b':'#3a3a1a','#373b30':'#3a3a33','#353d29':'#3a3a1c','#2c3720':'#3a3a10','#2b3026':'#2e2e26','#25301b':'#333310','#222823':'#262622','#1b2017':'#22221a'};
  b=b.replace(/#[0-9a-f]{6}(?:[0-9a-f]{2})?\b/gi,c=>tints[c.toLowerCase()]||c);
  return b;
}

// ---------- page ----------
// Android WebView has no isolated worlds: everything below runs in the page world,
// but stays inside closures. Only __YMUC_DESKTOP_API__ (fixed calls into the
// service) is published, exactly the surface the desktop preload exposes.
// Phones: poll the page less often. These loops find the player bar (a forced layout),
// scan the site's modules and follow the URL; on a busy phone every extra pass is jank.
function androidMain(){
  let b=buildRendererMainBundle();
  const swaps=[
    ["scheduleFallback(fallback?250:enabled?600:2000)","scheduleFallback(fallback?400:enabled?900:2500)"],
    ["setTimeout(tick,scans<50?200:2500)","setTimeout(tick,scans<50?200:6000)"],
  ];
  for(const [from,to] of swaps){if(!b.includes(from))throw Error('bundle changed, cannot patch: '+from);b=b.replace(from,to)}
  return b;
}
const page=`/* Yandex-Music-UnCensored for Android — generated by tools/build-assets.cjs */
(()=>{
'use strict';
if(window.top!==window||!/^music\\.yandex\\.(ru|com|by|kz|uz)$/.test(location.hostname)||location.protocol!=='https:')return;
if(window.__YMUC_ANDROID__)return;
Object.defineProperty(window,'__YMUC_ANDROID__',{value:true});
const host=window.ymucNative;
if(!host||typeof host.postMessage!=='function')return;
let seq=0;const pending=new Map(),listeners=new Set();
host.addEventListener('message',event=>{
  let m;try{m=JSON.parse(event.data)}catch{return}
  if(m&&m.kind==='reply'){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.value)}
  else if(m&&m.kind==='changed'){for(const fn of listeners){try{fn(m.changes,'local')}catch{}}}
  else if(m&&m.kind==='media')mediaAction(m);
});
const call=(op,arg)=>new Promise((resolve,reject)=>{
  const id=++seq;pending.set(id,{resolve,reject});
  try{host.postMessage(JSON.stringify({id,op,arg:arg===undefined?null:arg}))}catch(e){pending.delete(id);reject(e)}
});
const ymucApp=action=>call('app',{action});
Object.defineProperty(globalThis,'__YMUC_DESKTOP_API__',{value:Object.freeze({
  version:1,
  sendMessage:message=>call('message',message),
  get:keys=>call('get',keys),
  set:values=>call('set',values),
  onChanged(callback){if(typeof callback!=='function')return()=>{};listeners.add(callback);return()=>listeners.delete(callback)}
})});
${read('android-media.js')}
${read('android-login.js')}
${androidMain()}
${androidIsolated()}
})();
`;

// ---------- service ----------
// A tiny CommonJS loader for the desktop service (mod/service/index.cjs), with the
// Node APIs it uses mapped onto WebView: fetch is native, files go through the app.
const mod=(name,src)=>`${JSON.stringify(name)}:function(module,exports,require,Buffer,process){${src}\n}`;
const service=`/* generated by tools/build-assets.cjs */
'use strict';
(()=>{
const H=window.YMUCHost;
const file=p=>String(p).split('/').pop().replace(/[^A-Za-z0-9._-]/g,'_');
const files={};
const notFound=p=>Object.assign(Error('ENOENT: '+p),{code:'ENOENT'});
const fsShim={
  statSync(p){const s=H.readFile(file(p));if(s===null||s===undefined)throw notFound(p);return {isFile:()=>true,size:new TextEncoder().encode(s).length}},
  readFileSync(p){const s=H.readFile(file(p));if(s===null||s===undefined)throw notFound(p);return s}
};
const fspShim={
  mkdir:async()=>{},
  writeFile:async(p,data)=>{if(!H.writeFile(file(p),String(data)))throw Error('write failed')},
  rename:async(a,b)=>{if(!H.renameFile(file(a),file(b)))throw notFound(a)},
  unlink:async p=>{if(!H.deleteFile(file(p)))throw notFound(p)}
};
const pathShim={join:(...a)=>a.join('/').replace(/\\/+/g,'/'),dirname:p=>String(p).replace(/\\/[^/]*$/,'')||'/'};
class Buf extends Uint8Array{
  toString(enc){
    if(enc==='base64'){let s='';for(let i=0;i<this.length;i+=0x8000)s+=String.fromCharCode.apply(null,this.subarray(i,i+0x8000));return btoa(s)}
    return new TextDecoder().decode(this);
  }
  static concat(chunks,total){const out=new Buf(total??chunks.reduce((n,c)=>n+c.byteLength,0));let o=0;for(const c of chunks){out.set(c,o);o+=c.byteLength}return out}
  static byteLength(s){return new TextEncoder().encode(String(s)).length}
}
const proc=Object.freeze({pid:1});
const defs={
  'node:fs':function(module){module.exports=fsShim},
  'node:fs/promises':function(module){module.exports=fspShim},
  'node:path':function(module){module.exports=pathShim},
  ${mod('./core.js',read('service/core.js'))},
  ${mod('./supplemental.js',read('service/supplemental.js'))},
  ${mod('./catalog-seed.json','module.exports='+read('service/catalog-seed.json')+';')},
  ${mod('./index.cjs',read('service/index.cjs'))}
};
const cache={};
function require(name){
  if(cache[name])return cache[name].exports;
  if(!defs[name])throw Error('Module not found: '+name);
  const module={exports:{}};cache[name]=module;defs[name](module,module.exports,require,Buf,proc);return module.exports;
}
const {createService}=require('./index.cjs');
const svc=createService({storagePath:'/ymuc/settings.json',seedCatalog:require('./catalog-seed.json'),
  fetchImpl:(url,options)=>fetch(url,options),networkMode:'android'});
svc.onChanged(changes=>H.changed(JSON.stringify(changes)));
// Android build: anti-censorship with external sources is on from the first launch.
if(H.readFile('settings.json')==null)svc.set({enabled:true,allowExternalSources:true}).catch(()=>{});
const ops={message:svc.sendMessage,get:svc.get,set:svc.set};
window.ymucHandle=(id,op,argJson)=>{
  const fn=ops[op];
  Promise.resolve().then(()=>{if(!fn)throw Error('Unknown op');return fn(JSON.parse(argJson))})
    .then(v=>H.reply(id,JSON.stringify(v===undefined?null:v),''),e=>H.reply(id,'null',String(e&&e.message||e)));
};
H.ready();
})();
`;
const html=`<!doctype html><html><head><meta charset="utf-8"><title>YMUC service</title></head><body><script src="service.js"></script></body></html>\n`;

const sizes={page:write('ymuc/page.js',page),service:write('service/service.js',service)};
write('service/index.html',html);
console.log('assets:',Object.entries(sizes).map(([k,v])=>k+' '+(v/1024).toFixed(0)+' KB').join(', '));
