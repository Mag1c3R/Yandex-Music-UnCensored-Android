/* Desktop catalogue service. No Yandex credentials, cookies, or arbitrary URLs cross IPC. */
'use strict';
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const C=require('./core.js');
const EXTRAS=C.supplementalCatalog(require('./supplemental.js'));
const LEGACY='https://raw.githubusercontent.com/Hazzz895/FckCensorData/refs/heads/main/';
const V2='https://raw.githubusercontent.com/fcensor-data/FkCensorData/refs/heads/main/';
const OWN='https://raw.githubusercontent.com/Mag1c3R/Yandex-Music-UnCensored-Data/refs/heads/main/';
const SOURCES=new Set([LEGACY+'list.json',V2+'list_v2.json',LEGACY+'README.md',V2+'README.md',OWN+'index.json',OWN+'catalog.json',OWN+'extra.json']);
// Third source (Yandex-Music-UnCensored-Tracks): listed by the Data repo's extra.json in the list_v2 format.
const MINE='https://raw.githubusercontent.com/Mag1c3R/Yandex-Music-UnCensored-Tracks/';
const mine=url=>typeof url==='string'&&url.startsWith(MINE);
// Our own source wins over FkCensorData for a track both have (keeping FkCensorData's title):
// a file put there is usually a fix for a broken one elsewhere.
function withExtra(v2,extra){
  const out=new Map([...v2].filter(([,r])=>!mine(r.url)));
  for(const [k,r] of extra){const old=out.get(k);out.set(k,old?{...old,url:r.url,durationMs:r.durationMs||old.durationMs}:r)}
  return out;
}
const TTL=6*60*60*1000, PARTIAL_TTL=5*60*1000, RETRY=60000;
const MAX_AUDIO=24*1024*1024, MAX_CATALOG=2*1024*1024, MAX_STORAGE=24*1024*1024, CACHE_VERSION=2;
const DEFAULTS=Object.freeze({enabled:false,themeEnabled:true,stageMode:'cover',stageIntensity:65,stageParticles:false,allowExternalSources:false});
const ownAudioUrl=url=>typeof url==='string'&&url.startsWith(OWN)&&C.audioUrl(url);
const obj=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const has=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const known=k=>has(DEFAULTS,k);
const stamp=n=>Number.isSafeInteger(n)&&n>=0&&n<=Date.now()?n:0;
const validID=id=>typeof id==='string'&&/^\d{1,20}$/.test(id);
const SOURCE_KEYS=['legacy','v2','legacyNames','v2Names','ownIndex','ownCatalog'];
const ERROR_CODES=new Set(['network','offline','connection','blocked','transport','proxy','dns','tls','timeout','redirect','too-large','invalid-catalog','catalog-loading','not-mp3','not-listed','external-disabled','disabled','busy','revoked','invalid-request','storage','unavailable']);
const fail=code=>Object.assign(Error(code),{code});
const safeCode=value=>typeof value==='string'&&(ERROR_CODES.has(value)||/^http-[1-5][0-9]{2}$/.test(value))?value:'network';
function codeOf(error){
  if(error?.name==='AbortError')return 'timeout';
  // Electron's redirect:error emits an Error, not the redirect event; network
  // exceptions may contain proxy/DNS/TLS codes. Return labels, never raw messages.
  const value=[error?.code,error?.cause?.code,error?.message].filter(x=>typeof x==='string').join(' ').slice(0,512);
  if(/ERR_(?:PROXY|TUNNEL_CONNECTION|NO_SUPPORTED_PROXIES)|PROXY_AUTH/i.test(value))return 'proxy';
  if(/ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|ENOTFOUND|EAI_AGAIN/i.test(value))return 'dns';
  if(/ERR_(?:CERT|SSL)|CERT_(?:HAS_EXPIRED|NOT_YET_VALID|SIGNATURE_FAILURE)|SELF_SIGNED_CERT/i.test(value))return 'tls';
  if(/ERR_(?:CONNECTION_)?TIMED_OUT|ETIMEDOUT/i.test(value))return 'timeout';
  if(/attempted to redirect|redirect count exceeded|unexpected redirect|ERR_TOO_MANY_REDIRECTS/i.test(value))return 'redirect';
  if(/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ENETUNREACH/i.test(value))return 'offline';
  if(/ERR_BLOCKED_BY|ERR_ACCESS_DENIED|EACCES/i.test(value))return 'blocked';
  if(/ERR_CONNECTION_(?:RESET|REFUSED|CLOSED|ABORTED|FAILED)|ERR_ADDRESS_UNREACHABLE|ECONNRESET|ECONNREFUSED/i.test(value))return 'connection';
  return safeCode(error?.code);
}
function explain(code){return ({network:'Сетевая ошибка (GitHub)',offline:'Нет сетевого подключения',connection:'Соединение с GitHub прервано',blocked:'Сетевой доступ отклонён',transport:'Транспорт Electron недоступен',proxy:'Ошибка системного прокси',dns:'Не удалось определить адрес GitHub',tls:'Ошибка защищённого соединения с GitHub',timeout:'Источник не ответил вовремя',redirect:'Перенаправление источника отклонено','too-large':'Файл слишком большой','invalid-catalog':'Неверный формат каталога','catalog-loading':'Каталог ещё загружается. Повторите после загрузки.', 'not-mp3':'Источник не содержит MP3','not-listed':'ID отсутствует в разрешённых каталогах','external-disabled':'Сторонние источники не разрешены',disabled:'Выключено',busy:'Источник занят',revoked:'Запись больше недоступна','invalid-request':'Недопустимый запрос',storage:'Не удалось сохранить настройки',unavailable:'Служба недоступна'})[code]||(/^http-[1-5][0-9]{2}$/.test(code)?'Источник вернул HTTP '+code.slice(5):'Источник недоступен')}
const countOf=value=>value instanceof Map?value.size:value?.parsed instanceof Map?value.parsed.size:value?.parsed?.count||0;
function sourceSnapshot(value,previous,error=null,checkedAt=Date.now()){
  const count=countOf(value),updatedAt=error?stamp(previous?.updatedAt)||stamp(value?.updated):checkedAt;
  return {state:error?(updatedAt?'cached':'failed'):'fresh',count,checkedAt,updatedAt,code:error?codeOf(error):''};
}
function idleSources(){return Object.fromEntries(SOURCE_KEYS.map(key=>[key,{state:'idle',count:0,checkedAt:0,updatedAt:0,code:''}]))}
function restoreSourceStatus(value,current){
  const out=idleSources();for(const key of SOURCE_KEYS){
    const item=value?.[key],existing=current[key],count=countOf(existing);
    // Loaded on disk is cached data, not a fresh network check in this process.
    const updatedAt=key.startsWith('own')&&!existing?0:stamp(item?.updatedAt)||stamp(existing?.updated)||(count?stamp(current.updated):0);
    const checkedAt=stamp(item?.checkedAt)||updatedAt;
    if(updatedAt||checkedAt)out[key]={state:updatedAt?'cached':'failed',count,checkedAt,updatedAt,code:item?.code?safeCode(item.code):''};
  }return out;
}
// Chromium network stack with its ordinary proxy/security settings; never use
// the host default session or switch to another transport on a network failure.
// Electron ClientRequest can emit writable "close" before an HTTP response.
// Documented session.fetch handles its own stream lifecycle (Electron >= 38 tested).
function electronTransport(electron){
  let session;
  try{
    session=electron?.session?.fromPartition('ymuc-catalogue-v3',{cache:false});
    if(typeof session?.fetch!=='function'||session.isPersistent?.()===true)throw fail('transport');
  }catch{return {networkMode:'electron',fetchImpl:async()=>{throw fail('transport')}}}
  return {networkMode:'electron',fetchImpl:async(url,{signal,cache}={})=>{
    if(!C.yandexUrl(url)&&(!(SOURCES.has(url)||C.audioUrl(url))||C.allowedUrl(url)!==url))throw fail('invalid-request');
    if(signal?.aborted)throw fail('timeout');
    let response;
    const cancel=()=>{try{void Promise.resolve(response?.body?.cancel()).catch(()=>{})}catch{}};
    try{
      const headers=cache==='no-cache'?{'Cache-Control':'no-cache','Pragma':'no-cache'}:{};
      response=await session.fetch(url,{method:'GET',signal,cache:cache||'default',headers,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
      if(signal?.aborted){cancel();throw fail('timeout')}
      if(!response||!Number.isInteger(response.status)||typeof response.ok!=='boolean'||typeof response.headers?.get!=='function')throw fail('transport');
      // Electron documents incorrect Response.url/type (38.2.2 returns "").
      // Only tolerate the documented empty URL; an explicit different URL,
      // redirected flag or any 3xx is rejected. The request itself was exact,
      // allowlisted, issued only through this private session with redirect:error.
      if(response.redirected===true||response.status>=300&&response.status<400||response.url!==''&&response.url!==url){cancel();throw fail('redirect')}
      return {ok:response.ok,status:response.status,url,redirected:false,body:response.body,headers:response.headers};
    }catch(error){cancel();throw fail(signal?.aborted?'timeout':codeOf(error))}
  }};
}

function normalize(key,value){
  if(key==='enabled'||key==='stageParticles'||key==='allowExternalSources')return value===true;
  if(key==='themeEnabled')return typeof value==='boolean'?value:DEFAULTS.themeEnabled;
  if(key==='stageMode')return ['cover','pulse','orbit'].includes(value)?value:DEFAULTS.stageMode;
  if(key==='stageIntensity'){
    const n=typeof value==='number'||typeof value==='string'&&value.length<=16&&value.trim()!==''?Number(value):NaN;
    return Number.isFinite(n)?Math.max(0,Math.min(100,Math.round(n))):DEFAULTS.stageIntensity;
  }
}
function readSaved(storagePath){
  try{
    const stat=fs.statSync(storagePath);
    if(stat.isFile()&&stat.size<=MAX_STORAGE){const v=JSON.parse(fs.readFileSync(storagePath,'utf8'));return obj(v)?v:{}}
  }catch{}
  return {};
}
function externalRecords(map){
  const valid=new Map([...map].filter(([id])=>validID(id)).slice(0,30000));
  return new Map([...C.mergeCatalog(valid,new Map())].filter(([,r])=>!ownAudioUrl(r.url)));
}
function restoreExternal(value){return externalRecords(new Map(obj(value)?Object.entries(value):[]))}
function restoreNames(value){
  const clean=s=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,320):'';
  return new Map((obj(value)?Object.entries(value):[]).filter(([id,r])=>validID(id)&&obj(r)).slice(0,30000).map(([id,r])=>[id,{title:clean(r.title),artists:clean(r.artists)}]));
}
function validateSeed(value){
  if(!obj(value)||!Number.isSafeInteger(value.generatedAt)||value.generatedAt<1)return null;
  let ownIndex=null;
  try{ownIndex={raw:value.ownIndex,parsed:C.projectIndex(value.ownIndex),updated:0}}catch{}
  return {generatedAt:Math.min(Date.now(),value.generatedAt),legacy:obj(value.legacy)?restoreExternal(value.legacy):null,v2:obj(value.v2)?restoreExternal(value.v2):null,
    legacyNames:obj(value.legacyNames)?restoreNames(value.legacyNames):null,v2Names:obj(value.v2Names)?restoreNames(value.v2Names):null,ownIndex};
}
function restoreProject(saved,parse){
  if(!obj(saved)||!stamp(saved.updated))return null;
  try{return {raw:saved.raw,parsed:parse(saved.raw),updated:saved.updated}}catch{return null}
}
function savedProject(value){return value?{raw:value.raw,updated:value.updated}:null}
function assemble({legacy=new Map(),v2=new Map(),v2Meta=null,legacyNames=new Map(),v2Names=new Map(),ownIndex=null,ownCatalog=null,ownState='unavailable',updated=0,partial=true,error='',sourceStatus=idleSources()}){
  const entries=ownCatalog?.parsed||new Map();
  const names=new Map(legacyNames);for(const [id,n] of v2Names){const old=names.get(id)||{};names.set(id,{title:n.title||old.title||'',artists:n.artists||old.artists||''})}
  const index=C.mergeCatalog(legacy,v2,names,EXTRAS);
  return {legacy,v2,v2Meta,legacyNames,v2Names,ownIndex,ownCatalog,ownState,updated,partial,error,entries,index,sourceStatus};
}
function restoreCache(value){
  if(!obj(value)||![1,CACHE_VERSION].includes(value.version))return null;
  const ownIndex=restoreProject(value.ownIndex,C.projectIndex),ownCatalog=restoreProject(value.ownCatalog,C.projectCatalog);
  // A restored document is cached; only a new successful fetch can mark it ready.
  const ownState=ownIndex||ownCatalog?'cached':'unavailable';
  const restored=assemble({legacy:restoreExternal(value.legacy),v2:restoreExternal(value.v2),v2Meta:obj(value.v2Meta)?C.v2Meta({sources:[value.v2Meta]}):null,legacyNames:restoreNames(value.legacyNames),v2Names:restoreNames(value.v2Names),ownIndex,ownCatalog,ownState,
    updated:stamp(value.updated),partial:value.partial===true||!ownIndex||!ownCatalog||value.version!==CACHE_VERSION,error:typeof value.error==='string'?value.error.slice(0,320):''});
  if(obj(value.extraMeta)&&Array.isArray(value.extraIds)){restored.extraMeta=C.v2Meta({sources:[value.extraMeta]});restored.extraIds=value.extraIds.map(C.id).filter(Boolean).slice(0,500)}
  restored.sourceStatus=restoreSourceStatus(value.sourceStatus,restored);return restored;
}
function storedCache(cache){
  if(!cache)return null;
  // Never promote bundled metadata to a persisted successful network source.
  const source=key=>cache.sourceStatus?.[key]?.state==='bundled'?{}:Object.fromEntries(cache[key]);
  return {version:CACHE_VERSION,legacy:source('legacy'),v2:source('v2'),v2Meta:cache.v2Meta||null,extraMeta:cache.extraMeta||null,extraIds:cache.extraIds||[],legacyNames:source('legacyNames'),v2Names:source('v2Names'),
    ownIndex:cache.sourceStatus?.ownIndex?.state==='bundled'?null:savedProject(cache.ownIndex),ownCatalog:savedProject(cache.ownCatalog),ownState:cache.ownState,updated:cache.updated,partial:cache.partial,error:cache.error,sourceStatus:cache.sourceStatus};
}
function createService({storagePath,fetchImpl=globalThis.fetch,networkMode='node',defaultEnabled=false,seedCatalog=null}={}){
  if(typeof storagePath!=='string'||!storagePath)throw Error('Storage path required');
  const saved=readSaved(storagePath),prefs={...DEFAULTS,enabled:defaultEnabled===true};
  for(const key of Object.keys(DEFAULTS))if(obj(saved.prefs)&&has(saved.prefs,key))prefs[key]=normalize(key,saved.prefs[key]);
  let cache=restoreCache(saved.cache),task=null,attempted=0,revision=0,generation=0,writes=Promise.resolve(),storageState='idle';
  const seed=validateSeed(seedCatalog);
  let seedPending=!!seed&&SOURCE_KEYS.some(key=>seed[key]!=null&&!cache?.sourceStatus?.[key]?.updatedAt);
  let lastAudio={state:'idle',code:'',origin:'',checkedAt:0};
  const inflight=new Map(),listeners=new Set();
  function emit(changes){for(const listener of listeners){try{listener(changes,'local')}catch{}}}
  function onChanged(listener){if(typeof listener!=='function')throw Error('Listener required');listeners.add(listener);return ()=>listeners.delete(listener)}
  function save(){
    let bytes=JSON.stringify({prefs,cache:storedCache(cache)});
    const tooBig=Buffer.byteLength(bytes)>MAX_STORAGE;if(tooBig)bytes=JSON.stringify({prefs,cache:null});
    const next=writes.catch(()=>{}).then(async()=>{
      await fsp.mkdir(path.dirname(storagePath),{recursive:true});
      const tmp=storagePath+'.tmp-'+process.pid;
      try{await fsp.writeFile(tmp,bytes,{encoding:'utf8',mode:0o600});await fsp.rename(tmp,storagePath)}
      finally{await fsp.unlink(tmp).catch(()=>{})}
    });
    writes=next;return next.then(()=>{storageState=tooBig?'cache-too-large':'ok'},error=>{storageState='failed';throw fail('storage')});
  }
  async function get(keys){
    const requested=keys===null||keys===undefined?Object.keys(DEFAULTS):typeof keys==='string'?[keys]:Array.isArray(keys)?keys.slice(0,64):[];
    return Object.fromEntries(requested.filter(k=>typeof k==='string'&&known(k)).map(k=>[k,prefs[k]]));
  }
  async function set(value){
    if(!obj(value))throw Error('Некорректные настройки');
    const changes={};
    for(const key of Object.keys(DEFAULTS))if(has(value,key)){
      const v=normalize(key,value[key]);if(prefs[key]!==v){changes[key]={oldValue:prefs[key],newValue:v};prefs[key]=v}
    }
    if(!Object.keys(changes).length)return;
    if(changes.enabled||changes.allowExternalSources)generation++;
    if(changes.allowExternalSources)changes.catalog={oldValue:revision,newValue:++revision};
    emit(changes);
    await save();
  }
  async function bounded(url,limit,timeout,cacheMode='default'){
    if(!C.yandexUrl(url)&&(!(SOURCES.has(url)||C.audioUrl(url))||C.allowedUrl(url)!==url))throw fail('invalid-request');
    const ctrl=new AbortController();let timer;
    const expiry=new Promise((_,reject)=>{timer=setTimeout(()=>{ctrl.abort();reject(fail('timeout'))},timeout)});
    const work=(async()=>{
      const response=await fetchImpl(url,{signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:cacheMode});
      const cancel=()=>{try{Promise.resolve(response?.body?.cancel()).catch(()=>{})}catch{};ctrl.abort()};
      if(ctrl.signal.aborted){cancel();throw fail('timeout')}
      if(response.redirected||response.url!==url){cancel();throw fail('redirect')}
      if(!response.ok){cancel();throw fail(safeCode('http-'+response.status))}
      if(!response.body)throw fail('network');
      if(Number(response.headers.get('content-length'))>limit){cancel();throw fail('too-large')}
      const reader=response.body.getReader(),chunks=[];let total=0;
      try{
        for(;;){const {done,value}=await reader.read();if(ctrl.signal.aborted)throw fail('timeout');if(done)break;total+=value.byteLength;
          if(total>limit){void reader.cancel().catch(()=>{});ctrl.abort();throw fail('too-large')}
          chunks.push(value)}
      }finally{reader.releaseLock()}
      return Buffer.concat(chunks,total);
    })();
    try{return await Promise.race([work,expiry])}finally{clearTimeout(timer)}
  }
  async function text(url){return new TextDecoder().decode(await bounded(url,MAX_CATALOG,8000,'no-cache'))}
  async function json(url){const body=await text(url);try{return JSON.parse(body)}catch{throw fail('invalid-catalog')}}
  async function source(url,parse,read){
    const raw=await json(url);let declared=0;
    if(parse===C.catalog){if(!obj(raw?.tracks))throw fail('invalid-catalog');declared=Object.keys(raw.tracks).length}
    else{if(!Array.isArray(raw?.sources)||raw.sources.some(src=>!obj(src)||has(src,'tracksStorages')&&!Array.isArray(src.tracksStorages)))throw fail('invalid-catalog');
      for(const src of raw.sources)for(const storage of src.tracksStorages||[]){if(!obj(storage)||has(storage,'trackIds')&&!Array.isArray(storage.trackIds)||has(storage,'tracks')&&!obj(storage.tracks))throw fail('invalid-catalog');declared+=(Array.isArray(storage.trackIds)?storage.trackIds.length:0)+(obj(storage.tracks)?Object.keys(storage.tracks).length:0)}}
    const entries=externalRecords(parse(raw));if(declared&&!entries.size)throw fail('invalid-catalog');if(read)read(raw);return entries;
  }
  // Titles, covers and album places of the third source's tracks: asked from Yandex only when its ID list changes.
  async function extraMetaFor(extra,extraRaw){
    const ids=[...extra.keys()].sort(),same=cache?.extraMeta&&JSON.stringify(cache.extraIds||[])===JSON.stringify(ids);
    // extra.json normally carries the data already (the Data repo reads Yandex through its proxy);
    // Yandex is asked only for the tracks it lacks, and only when the ID list changed.
    const listed=extraRaw?C.v2Meta(extraRaw):null,missing=ids.filter(k=>!listed?.tracks?.[k]?.title);
    let meta=same?cache.extraMeta:null,complete=true;
    if(!same){
      const fetched=missing.length?await C.yandexMeta(missing,async url=>{try{return JSON.parse(await text(url))}catch{throw fail('invalid-catalog')}}).catch(()=>null):null;
      if(missing.length&&!Object.keys(fetched?.tracks||{}).length){complete=false;meta=listed&&Object.keys(listed.tracks).length?listed:null}
      else meta=C.mergeMeta(listed,fetched);
    }
    if(meta)for(const [k,r] of extra)if(meta.tracks[k]&&!meta.tracks[k].durationMs&&r.durationMs)meta.tracks[k]={...meta.tracks[k],durationMs:r.durationMs};
    return {meta:meta||(cache?.extraMeta??null),ids:meta&&complete?ids:cache?.extraIds||[]};
  }
  async function names(url){const map=C.markdownNames(await text(url));if(!map.size)throw fail('invalid-catalog');return map}
  async function projectSource(file,parse){const raw=await json(OWN+file);try{return {raw,parsed:parse(raw),updated:Date.now()}}catch{throw fail('invalid-catalog')}}
  async function load(force=false,allowStale=false){
    if(task)return allowStale&&cache?cache:task;
    if(!force&&!seedPending&&cache&&cache.v2Meta&&Date.now()-cache.updated<(cache.partial?PARTIAL_TTL:TTL))return cache;
    if(!force&&Date.now()-attempted<RETRY)return cache||assemble({error:'Повторная попытка через минуту'});
    attempted=Date.now();seedPending=false;
    task=(async()=>{
      let freshMeta=null,extraRaw=null;
      // Optional: without it (an older Data repo, no network) the other sources work as before.
      const extraTask=source(OWN+'extra.json',C.v2Catalog,raw=>{extraRaw=raw}).catch(()=>null);
      const [old,extended,oldNames,newNames,ownIndexResult,ownCatalogResult]=await Promise.allSettled([
        source(LEGACY+'list.json',C.catalog),source(V2+'list_v2.json',C.v2Catalog,raw=>{freshMeta=C.v2Meta(raw)}),names(LEGACY+'README.md'),names(V2+'README.md'),projectSource('index.json',C.projectIndex),projectSource('catalog.json',C.projectCatalog)
      ]);
      const bundled=new Set();
      const choose=(key,result,oldValue,fallback=new Map())=>{
        if(result.status==='fulfilled')return result.value;
        // A successful network list (even empty) has priority over the seed.
        // Never reintroduce removed records by unioning seed into live data.
        if(seed?.[key]!=null&&!cache?.sourceStatus?.[key]?.updatedAt){bundled.add(key);return seed[key]}
        return oldValue||fallback;
      };
      const legacy=choose('legacy',old,cache?.legacy),v2=choose('v2',extended,cache?.v2),legacyNames=choose('legacyNames',oldNames,cache?.legacyNames),v2Names=choose('v2Names',newNames,cache?.v2Names);
      const ownIndex=choose('ownIndex',ownIndexResult,cache?.ownIndex,null),ownCatalog=choose('ownCatalog',ownCatalogResult,cache?.ownCatalog,null);
      const ownSuccess=Number(ownIndexResult.status==='fulfilled')+Number(ownCatalogResult.status==='fulfilled');
      const ownState=ownSuccess===2?'ready':ownSuccess===1?'partial':bundled.has('ownIndex')&&!ownCatalog?'bundled':ownIndex||ownCatalog?'cached':'unavailable';
      const all=[old,extended,oldNames,newNames,ownIndexResult,ownCatalogResult];
      const partial=all.some(x=>x.status==='rejected');
      const checkedAt=Date.now();
      const values=[legacy,v2,legacyNames,v2Names,ownIndex,ownCatalog];
      const sourceStatus=Object.fromEntries(SOURCE_KEYS.map((key,i)=>[key,bundled.has(key)?
        {state:'bundled',count:countOf(values[i]),checkedAt,updatedAt:0,code:codeOf(all[i].reason||fail('network'))}:
        sourceSnapshot(values[i],cache?.sourceStatus?.[key],all[i].status==='rejected'?all[i].reason||fail('network'):null,checkedAt)]));
      const updated=[old,extended,ownIndexResult,ownCatalogResult].some(x=>x.status==='fulfilled')?checkedAt:cache?.updated||0;
      const error=bundled.size?'Сеть недоступна для части источников; используется встроенный индекс, аудио требует сети':ownState==='unavailable'?'Проверенная база недоступна; сторонние записи требуют явного разрешения':ownState==='cached'?'Проверенная база недоступна; используются сохранённые данные':ownState==='partial'?'Проверенная база обновлена частично':partial?'Некоторые источники индекса недоступны':'';
      const extra=await extraTask,{meta:extraMeta,ids:extraIds}=extra?await extraMetaFor(extra,extraRaw):{meta:cache?.extraMeta||null,ids:cache?.extraIds||[]};
      const v2x=withExtra(v2,extra||new Map([...(cache?.v2||[])].filter(([,r])=>mine(r.url))));
      const next=assemble({legacy,v2:v2x,v2Meta:C.mergeMeta(freshMeta||cache?.v2Meta||null,extraMeta),legacyNames,v2Names,ownIndex,ownCatalog,ownState,updated,partial,error,sourceStatus});
      next.extraMeta=extraMeta;next.extraIds=extraIds;next.v2Base=v2;
      // Metadata/status refresh is not automatically a playback revision.
      // Compare eligible IDs and their ordered candidates, including fallbacks.
      // Only a changed mapping invalidates the renderer's in-flight audio/blobs.
      const mappingChanged=!sameAudioMapping(cache,next);
      cache=next;
      if(mappingChanged)emit({catalog:{oldValue:revision,newValue:++revision}});
      try{await save()}catch{}
      emit({catalogState:{newValue:checkedAt}});
      return cache;
    })().finally(()=>task=null);if(allowStale&&cache){void task.catch(()=>{});return cache}return task;
  }
  function effectiveEntries(cat){
    if(!cat)return new Map();
    if(!prefs.allowExternalSources)return cat.entries;
    return new Map([...cat.index,...cat.entries]);
  }
  function audioCandidates(cat,id){
    const own=cat?.entries.get(id)?.url;
    // Our own source first (merged into v2), then FkCensorData's own file for the same track, then the rest.
    const external=prefs.allowExternalSources?[cat?.v2.get(id)?.url,cat?.v2Base?.get(id)?.url,cat?.legacy.get(id)?.url,EXTRAS.get(id)?.url]:[];
    // A validated V2 storage alias is explicit in the manifest; no fuzzy title/artist match.
    return [...new Set([own,...external])].filter(url=>url&&C.audioUrl(url));
  }
  function sameAudioMapping(a,b){
    const old=effectiveEntries(a),next=effectiveEntries(b);
    if(old.size!==next.size)return false;
    for(const id of old.keys()){
      if(!next.has(id))return false;
      const x=audioCandidates(a,id),y=audioCandidates(b,id);
      if(x.length!==y.length||x.some((url,i)=>url!==y[i]))return false;
    }
    return true;
  }
  function availability(cat,records){
    if(!prefs.enabled)return {availabilityCode:'disabled',availabilityText:'Антицензура выключена'};
    if(records.length)return {availabilityCode:'candidates',availabilityText:'Есть кандидаты для восстановления; воспроизведение не гарантировано'};
    if(!prefs.allowExternalSources)return {availabilityCode:'external-disabled',availabilityText:'Антицензура: нет доступных аудиозаписей; внешние источники выключены'};
    if(!cat||cat.ownState==='unavailable')return {availabilityCode:'unavailable',availabilityText:'Нет доступных аудиозаписей; каталог недоступен'};
    return {availabilityCode:'empty',availabilityText:'Нет доступных аудиозаписей в каталоге'};
  }
  // What the page needs to show restored tracks as Yandex's own: v2 display metadata plus
  // the known original titles of playable tracks (used only where Yandex masked a title).
  function pageMeta(cat,records){
    const names={},durations={};for(const r of records)if(!r.synthetic){if(r.title)names[r.id]=r.title;if(r.durationMs)durations[r.id]=r.durationMs}
    const m=cat?.v2Meta||{};
    return {tracks:m.tracks||{},albums:m.albums||{},artistsInsertions:m.artistsInsertions||{},names,durations};
  }
  async function summary(force=false){
    const cat=prefs.enabled||force?await load(force):cache;
    const records=[...effectiveEntries(cat).values()];
    const syntheticIds=records.filter(r=>r.synthetic).map(r=>r.id);
    const index=cat?.ownIndex?.parsed,approved=cat?.ownCatalog?.parsed;
    const indexedIds=new Set([...(cat?.index||EXTRAS).keys(),...(index?.ids||[]),...(approved?.keys()||[])]);
    const indexedNamed=new Set([...(cat?.index||EXTRAS),...(approved||[])].filter(([,r])=>r.title).map(([id])=>id));
    const externalCandidateCount=prefs.allowExternalSources?records.filter(r=>!approved?.has(r.id)).length:0;
    const seedUsed=!!cat&&Object.values(cat.sourceStatus).some(value=>value.state==='bundled');
    const bundledIDs=new Set(),otherIDs=new Set(EXTRAS.keys());
    for(const key of ['legacy','v2'])for(const id of cat?.[key]?.keys()||[])(cat.sourceStatus[key].state==='bundled'?bundledIDs:otherIDs).add(id);
    const seedCandidateCount=prefs.allowExternalSources?records.filter(r=>!approved?.has(r.id)&&bundledIDs.has(r.id)&&!otherIDs.has(r.id)).length:0;
    return {ok:true,enabled:prefs.enabled,...availability(cat,records),seedUsed,seedCandidateCount,seedGeneratedAt:seedUsed?seed?.generatedAt||0:0,count:records.length,named:records.filter(r=>r.title).length,restored:syntheticIds.length,updated:cat?.updated||0,error:cat?.error||'',
      ids:prefs.enabled?records.map(r=>r.id):[],syntheticIds:prefs.enabled?syntheticIds:[],meta:prefs.enabled?pageMeta(cat,records):null,indexedCount:indexedIds.size,indexedNamed:indexedNamed.size,
      externalAllowed:prefs.allowExternalSources,externalCount:(cat?.index||EXTRAS).size,externalPlayableCount:externalCandidateCount,externalCandidateCount,candidateCount:records.length,verifiedCount:approved?.size||0,
      sourceStatus:cat?.sourceStatus||idleSources(),lastAudio,networkMode,storageState,
      ownIndexCount:index?.count||0,ownAudioCount:approved?.size||0,ownMatchedCount:index?records.reduce((n,r)=>n+Number(index.ids.has(r.id)),0):0,
      ownVersion:index?.version||cat?.ownCatalog?.raw?.version||'',ownUpdated:cat?.ownIndex?.updated||0,ownState:cat?.ownState||'unavailable'};
  }
  async function search(query){
    if(!prefs.enabled)return {ok:true,enabled:false,results:[],total:0};
    const cat=await load(false,true);if(!prefs.enabled)return {ok:true,enabled:false,results:[],total:0};
    const matches=C.searchIndex([...effectiveEntries(cat).values()],query);
    return {ok:true,enabled:true,total:matches.length,results:matches.slice(0,40).map(({id,title,artists,synthetic,durationMs})=>({id,title,artists,synthetic,durationMs,source:cat.entries.has(id)?'verified':'external'}))};
  }
  function reportAudio(state,code='',origin=''){
    lastAudio={state,code,origin,checkedAt:Date.now()};
    return {ok:false,code,error:explain(code)};
  }
  // The native Android client streams the audio itself (progressively, no whole-file deadline):
  // it needs only the checked source URLs, with the same consent and catalogue rules as audio().
  async function sources(id){
    if(!prefs.enabled)return reportAudio('failed','disabled');
    const cat=await load(false,true);
    if(!prefs.enabled)return reportAudio('failed','disabled');
    if(!cat)return reportAudio('failed','catalog-loading');
    const urls=audioCandidates(cat,id);
    if(!urls.length)return reportAudio('failed',!prefs.allowExternalSources&&cat?.index.has(id)?'external-disabled':'not-listed');
    return {ok:true,urls};
  }
  async function audio(id){
    if(!prefs.enabled)return reportAudio('failed','disabled');
    const deadline=performance.now()+6500,gen=generation;
    let cat;
    if(cache){cat=await load(false,true)}else{
      // The player receives IDs only after catalogue loading. If a separate
      // request arrives sooner, do not spend its entire 7.5-second IPC budget
      // on metadata; start bounded catalogue loading and let it retry.
      let timer;
      try{cat=await Promise.race([load(false,true),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1000)})])}
      finally{clearTimeout(timer)}
    }
    if(!prefs.enabled||gen!==generation)return reportAudio('failed','disabled');
    if(!cat)return reportAudio('failed','catalog-loading');
    const candidates=audioCandidates(cat,id);
    if(!candidates.length)return reportAudio('failed',!prefs.allowExternalSources&&cat?.index.has(id)?'external-disabled':'not-listed');
    const requestKey=gen+':'+revision+':'+id;
    if(inflight.has(requestKey))return inflight.get(requestKey);
    if(inflight.size>=2)return reportAudio('failed','busy');
    const work=(async()=>{
      let code='timeout',origin='';
      for(const [i,url] of candidates.entries()){
        origin=ownAudioUrl(url)?'verified':url.startsWith(LEGACY)||url.startsWith('https://raw.githubusercontent.com/Hazzz895/FckCensorData/')?'legacy':url.includes('/fcensor-data/')?'v2':'supplemental';
        // Consent, exact map ID and catalogue membership are checked before/after each request.
        if(!prefs.enabled||gen!==generation)return reportAudio('failed','revoked',origin);
        if(!audioCandidates(cache,id).includes(url))continue;
        let remaining=Math.min(6500,deadline-performance.now());if(remaining<=0)break;
        if(i<candidates.length-1)remaining=Math.max(1,Math.min(3000,remaining-1000*(candidates.length-i-1)));
        try{
          const bytes=await bounded(url,MAX_AUDIO,remaining);if(bytes.length<128||!C.audioType(bytes))throw fail('not-mp3');
          if(!prefs.enabled||gen!==generation||!audioCandidates(cache,id).includes(url))return reportAudio('failed','revoked',origin);
          lastAudio={state:'ok',code:'',origin,checkedAt:Date.now()};
          return {ok:true,base64:bytes.toString('base64'),mime:'audio/mpeg'};
        }catch(error){code=codeOf(error)}
      }
      return reportAudio('failed',code,origin);
    })().finally(()=>inflight.delete(requestKey));inflight.set(requestKey,work);return work;
  }
  async function sendMessage(msg){
    const bad={ok:false,code:'invalid-request',error:'Недопустимый запрос'};
    if(!obj(msg)||!has(msg,'type')||typeof msg.type!=='string')return bad;
    const fields=(...expected)=>Object.keys(msg).length===expected.length&&expected.every(k=>has(msg,k));
    try{
      if(['catalog','status','refresh'].includes(msg.type)&&fields('type'))return await summary(msg.type==='refresh');
      if(msg.type==='toggle'&&fields('type','enabled')&&typeof msg.enabled==='boolean'){await set({enabled:msg.enabled});return await summary()}
      if(msg.type==='search'&&fields('type','query')&&typeof msg.query==='string'&&msg.query.length<=320)return await search(msg.query);
      if(msg.type==='audio'&&fields('type','id')&&validID(msg.id))return await audio(msg.id);
      if(msg.type==='sources'&&fields('type','id')&&validID(msg.id))return await sources(msg.id);
      return bad;
    }catch(error){const code=codeOf(error);return {ok:false,code,error:explain(code)}}
  }
  return Object.freeze({sendMessage,get,set,onChanged});
}
function register(electron,validateEvent,options={}){
  if(typeof validateEvent!=='function')throw Error('IPC validator required');
  const transport=options.fetchImpl?{}:electronTransport(electron);
  let seedCatalog;try{seedCatalog=require('./catalog-seed.json')}catch{}
  const service=createService({storagePath:path.join(electron.app.getPath('userData'),'ymuc','settings.json'),seedCatalog,...transport,...options});
  const renderers=new Set();
  const valid=event=>{try{return validateEvent(event)===true}catch{return false}};
  // macOS port: self-update from GitHub releases (service/updater.cjs).
  let updater=null;try{updater=require('./updater.cjs').createUpdater(electron);updater.start()}catch{}
  const message=value=>value&&typeof value==='object'&&/^app-update-(status|check|install)$/.test(value.type)
    ?(updater?updater.handle(value):{ok:false,error:'Обновление недоступно'}):service.sendMessage(value);
  for(const [suffix,fn] of Object.entries({message,get:service.get,set:service.set})){
    electron.ipcMain.handle('ymuc:'+suffix,async(event,value)=>{
      if(!valid(event))throw Error('Недопустимый источник IPC');
      renderers.add(event.sender);
      const result=await fn(value);if(!valid(event))throw Error('Источник IPC отключён');return result;
    });
  }
  service.onChanged((changes,area)=>{
    for(const sender of renderers){
      try{
        if(sender.isDestroyed()||!valid({sender,senderFrame:sender.mainFrame}))renderers.delete(sender);
        else sender.send('ymuc:changed',changes,area);
      }catch{renderers.delete(sender)}
    }
  });
  return service;
}
module.exports={createService,register,electronTransport};
