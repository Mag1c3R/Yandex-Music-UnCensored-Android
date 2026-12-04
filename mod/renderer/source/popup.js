'use strict';
const $=id=>settingsRoot.getElementById(id);
let busy=false, opening=false, statusQueued=false, serviceReady=false, serviceChecked=false, last={enabled:false};
const formatCount=value=>new Intl.NumberFormat('ru-RU').format(value);
const metric=value=>Number.isSafeInteger(value)&&value>=0?formatCount(value):'—';
function status(text,state){$('state').textContent=text;$('statusIndicator').dataset.state=state}
function buttons(){
  $('enabled').disabled=busy||opening||!serviceReady;
  // Metadata refresh is permitted even with anti-censorship disabled.
  $('refresh').disabled=busy||opening;
  $('refreshLabel').textContent=serviceReady?'Обновить':'Повторить';
  $('open').disabled=busy||opening||!serviceReady||!last.enabled;
  $('checkStartup').disabled=busy||opening;
  $('open').setAttribute('aria-busy',String(opening));
}
function error(message=''){$('error').hidden=!message;$('error').textContent=message}
function renderOwnData(){
  if(!serviceReady){
    for(const id of ['ownIndex','ownAudio','ownVersion'])$(id).textContent='—';
    $('ownStatus').textContent=serviceChecked?'Служба недоступна':'База ещё не проверена';return;
  }
  $('ownIndex').textContent=metric(last.ownIndexCount);
  $('ownAudio').textContent=metric(last.ownAudioCount);
  $('ownVersion').textContent=typeof last.ownVersion==='string'&&/^\d+\.\d+\.\d+$/.test(last.ownVersion)&&last.ownVersion.length<=30?'v'+last.ownVersion:'—';
  const ownState={ready:'База подключена',partial:'Загружена частично',cached:'Используется кэш',bundled:'Встроенный индекс',unavailable:'База недоступна'}[last.ownState];
  if(!ownState||(!last.enabled&&last.ownState==='unavailable'&&!last.ownUpdated)){
    $('ownStatus').textContent='База ещё не проверена';return;
  }
  $('ownStatus').textContent=ownState+(last.ownAudioCount>0?' · проверенные записи':' · проверенных аудио пока нет');
}
// macOS port: one switch drives both anti-censorship and external sources.
const combinedOn=()=>last.enabled===true&&prefs.allowExternalSources===true;
function renderExternal(){
  const active=prefs.allowExternalSources===true;
  $('enabled').checked=combinedOn();
  $('externalStatus').textContent=active?(serviceReady?'Внешних ID: '+metric(last.externalCount)+' · кандидатов: '+metric(last.externalCandidateCount??last.externalPlayableCount):'Включены · статус каталога неизвестен'):'Внешние источники выключены';
}
function render(s){
  serviceChecked=true;serviceReady=s?.ok===true&&typeof s.enabled==='boolean';
  if(!serviceReady){
    $('enabled').checked=combinedOn();
    for(const id of ['count','restored','updated'])$(id).textContent='—';
    $('updated').removeAttribute('datetime');
    status('Служба недоступна','warning');
    renderOwnData();renderExternal();renderStartupService();
    error(s?.error||'Нет ответа от службы. Нажми «Повторить».');buttons();return;
  }
  last={...s,enabled:s.enabled===true};
  $('enabled').checked=combinedOn();
  $('count').textContent=metric(last.candidateCount??last.count);
  $('restored').textContent=metric(last.restored);
  renderOwnData();
  renderExternal();
  const updated=new Date(last.updated);
  if(last.updated&&Number.isFinite(updated.getTime())){
    $('updated').textContent=updated.toLocaleDateString('ru-RU',{day:'numeric',month:'short'})+', '+updated.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
    $('updated').dateTime=updated.toISOString();
  }else {$('updated').textContent='—';$('updated').removeAttribute('datetime')}
  if(!last.enabled)status('Выключено','inactive');
  else if(last.availabilityCode==='external-disabled'||(!(last.candidateCount??last.count)&&last.ownAudioCount===0&&last.externalAllowed===false))status('Нет доступных аудиозаписей · внешние источники выключены','warning');
  else if(last.availabilityCode==='unavailable')status('Источники недоступны · повторите проверку','warning');
  else if((last.candidateCount??last.count)&&(last.seedUsed===true||Object.values(last.sourceStatus||{}).some(s=>s?.state==='bundled')))status('Резервный индекс · аудио требует сети','warning');
  else if(last.candidateCount??last.count)status('Активно · есть кандидаты','active');
  else status('Нет доступных аудиозаписей','warning');
  error(last.error||'');
  renderStartupService();
  buttons();
}
function drainStatus(){if(statusQueued&&!busy&&!opening){statusQueued=false;void run({type:'status'})}}
async function run(msg){
  if(busy||opening){if(msg.type==='status')statusQueued=true;return;}
  busy=true;
  $('refresh').setAttribute('aria-busy',String(msg.type==='refresh'));
  status(msg.type==='refresh'?'Обновляем каталог…':'Загрузка…','loading');
  error();buttons();
  let r;
  try{
    r=await chrome.runtime.sendMessage(msg);
  }catch(e){r={ok:false,error:e?.message||'Не удалось выполнить запрос'}}
  finally {
    busy=false;
    $('refresh').setAttribute('aria-busy','false');
    render(r);
    void readStartupPlayer();
    drainStatus();
  }
}
$('enabled').addEventListener('change',async event=>{
  const value=$('enabled').checked;
  // Same rule as the original checkbox: only a real user action may grant
  // consent for external sources; switching off always revokes it.
  if(value&&event?.isTrusted!==true){$('enabled').checked=combinedOn();return}
  if(prefs.allowExternalSources!==value)await savePref('allowExternalSources',value);
  // Saving the preference triggers a status refresh; wait for it so the toggle is not dropped.
  for(let i=0;(busy||opening)&&i<200;i++)await new Promise(r=>setTimeout(r,50));
  if(last.enabled!==value)await run({type:'toggle',enabled:value});
  else run({type:'status'});
});
$('refresh').addEventListener('click',()=>run({type:serviceReady?'refresh':'status'}));
$('checkStartup').addEventListener('click',()=>run({type:'status'}));
// «Восстановленные треки» — второй экран окна настроек, как в расширении: поиск по базе
// здесь, звук играет в плеере мода на странице (search.js), окно управляет им.
function restoredView(){
  let view=$('restoredView');if(view)return view;
  const back='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  view=document.createElement('section');view.id='restoredView';view.className='restored-view';view.hidden=true;view.setAttribute('aria-labelledby','rvTitle');
  view.innerHTML='<div class="rv-head"><button id="rvBack" class="rv-back" type="button" aria-label="Назад" title="Назад (Esc)">'+back+'</button><h2 id="rvTitle">Восстановленные треки</h2></div>'+
    '<form id="rvForm" class="rv-search" role="search"><label class="rv-field"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="4.8"/><path d="m12 12 4 4" stroke-linecap="round"/></svg>'+
    '<input id="rvInput" type="search" maxlength="160" placeholder="Трек, артист или ID" aria-label="Поиск в базе" autocomplete="off" spellcheck="false"></label></form>'+
    '<p id="rvStatus" class="rv-status" role="status" aria-live="polite">Загрузка…</p><div id="rvList" class="rv-list"></div>'+
    '<div id="rvNow" class="rv-now" hidden><button id="rvNowToggle" class="rv-now-toggle" type="button" aria-label="Пауза"></button>'+
    '<div class="rv-now-info"><p id="rvNowTitle" class="rv-now-title"></p><p id="rvNowStatus" class="rv-now-status" aria-live="polite"></p></div>'+
    '<button id="rvNowStop" class="rv-now-stop" type="button" aria-label="Остановить" title="Остановить"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="5" y="5" width="10" height="10" rx="2"/></svg></button></div>'+
    '<p class="rv-note">Звук играет в плеере мода. Треки из внешней базы не добавляются в каталог Яндекса.</p>';
  const main=settingsRoot.querySelector('main');main.after(view);return view;
}
// Without a real DOM (a host that only exposes the original controls) the button keeps the
// original behaviour: the bottom-right search window on the page.
let rv=null;
try{
  const main=typeof settingsRoot.querySelector==='function'?settingsRoot.querySelector('main'):null;
  if(main&&typeof document.createElement==='function'){const view=restoredView();
    rv={view,main,list:$('rvList'),input:$('rvInput'),status:$('rvStatus'),now:$('rvNow'),nowTitle:$('rvNowTitle'),nowStatus:$('rvNowStatus'),nowToggle:$('rvNowToggle')}}
}catch{rv=null}
const ICON_PLAY='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 4.2v11.6L16 10z"/></svg>';
const ICON_PAUSE='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 4h3v12h-3zM11.5 4h3v12h-3z"/></svg>';
let rvSeq=0,rvDebounce=0,rvPoll=0,rvTab=null,rvState=null;
const rvDuration=ms=>{const t=Math.floor(Number(ms)/1000);return Number.isFinite(t)&&t>0&&t<36000?Math.floor(t/60)+':'+String(t%60).padStart(2,'0'):''};
function rvSlide(show){
  const from=show?rv.main:rv.view,to=show?rv.view:rv.main;
  // Same height as the settings screen: the popup window keeps its size, the list scrolls inside.
  // The desktop panel limits its own height (--ymuc-room); the list must fit inside it, not scroll the panel.
  // A full-screen panel (Android) has no limit: the screen then fills the rest of the window.
  if(show){const box=rv.view.parentElement,cap=parseFloat(box?getComputedStyle(box).maxHeight:'')||Infinity,edge=box?box.offsetHeight-box.clientHeight:0;
    const h=Number.isFinite(cap)?Math.min(600,cap-edge,Math.max(360,rv.main.offsetHeight)):Math.max(360,innerHeight-Math.max(0,rv.main.getBoundingClientRect().top));
    rv.view.style.height=Math.max(180,Math.floor(h))+'px'}
  from.hidden=true;to.hidden=false;
  to.classList.remove('slide-in-right','slide-in-left');void to.offsetWidth;
  to.classList.add(show?'slide-in-right':'slide-in-left');
  clearInterval(rvPoll);
  if(show){rvPoll=setInterval(()=>{if(rvTab!==null)rvAsk(rvTab).then(s=>{if(s)rvApply(s)})},800);rv.input.focus({preventScroll:true})}
  else $('open').focus({preventScroll:true});
}
async function rvAsk(id,msg={kind:'restored-state'}){try{const s=await chrome.tabs.sendMessage(id,msg);return s&&s.ok?s:null}catch{return null}}
async function rvFindTab(){
  if(rvTab!==null){const s=await rvAsk(rvTab);if(s)return s}
  rvTab=null;
  const [active]=await chrome.tabs.query({active:true,currentWindow:true}).catch(()=>[]);
  const order=active?.id!==undefined?[active.id]:[];
  for(const t of await chrome.tabs.query({}).catch(()=>[]))if(t.id!==undefined&&!order.includes(t.id))order.push(t.id);
  for(const id of order){const s=await rvAsk(id);if(s){rvTab=id;return s}}
  return null;
}
function rvApply(s){
  rvState=s&&s.id?s:null;rv.now.hidden=!rvState;
  if(rvState){
    rv.nowTitle.textContent=rvState.title||'Трек';
    rv.nowStatus.textContent=rvState.error||rvState.loading?(rvState.status||''):rvState.playing?'Играет':'Пауза';
    rv.nowStatus.classList.toggle('error',!!rvState.error);
    rv.nowToggle.innerHTML=rvState.playing?ICON_PAUSE:ICON_PLAY;rv.nowToggle.setAttribute('aria-label',rvState.playing?'Пауза':'Воспроизвести');
    rv.nowToggle.disabled=!!rvState.loading;
  }
  for(const b of rv.list.querySelectorAll('.rv-play')){
    const on=!!rvState&&b.dataset.id===rvState.id,playing=on&&rvState.playing;
    b.classList.toggle('active',on);b.innerHTML=playing?ICON_PAUSE:ICON_PLAY;b.setAttribute('aria-pressed',String(playing));
  }
}
async function rvPlay(rec){
  let s=await rvFindTab();
  if(!s){rv.status.textContent='Плеер мода ещё не готов. Подожди пару секунд и нажми ▶ снова.';rv.status.classList.add('error');return}
  rv.status.classList.remove('error');
  s=await rvAsk(rvTab,rvState&&rvState.id===rec.id?{kind:'restored-control',action:'toggle'}:{kind:'restored-play',record:rec});
  if(s){rvApply(s);if(!s.id&&s.error&&s.status){rv.status.textContent=s.status;rv.status.classList.add('error')}}
}
function rvRender(rows){
  rv.list.replaceChildren();
  for(const item of rows){
    if(!item||!/^\d{1,20}$/.test(String(item.id)))continue;
    const rec={id:String(item.id),title:String(item.title||'Трек '+item.id).slice(0,160),
      artists:String(Array.isArray(item.artists)?item.artists.join(', '):item.artists||'').slice(0,160),source:item.source==='external'?'external':'verified'};
    const row=document.createElement('div');row.className='rv-row';
    const play=document.createElement('button');play.type='button';play.className='rv-play';play.dataset.id=rec.id;
    play.innerHTML=ICON_PLAY;play.setAttribute('aria-label','Воспроизвести: '+rec.title);play.setAttribute('aria-pressed','false');
    const text=document.createElement('div');text.className='rv-track';
    const name=document.createElement('span');name.className='rv-name';name.textContent=rec.title;name.title=rec.title;
    const artist=document.createElement('span');artist.className='rv-artist';artist.textContent=rec.artists||'Неизвестный исполнитель';artist.title=rec.artists;
    text.append(name,artist);row.append(play,text);
    const time=rvDuration(item.durationMs);if(time){const d=document.createElement('span');d.className='rv-time';d.textContent=time;row.append(d)}
    play.addEventListener('click',()=>rvPlay(rec));
    rv.list.append(row);
  }
  rvApply(rvState);
}
async function rvSearch(q){
  q=String(q||'').trim().slice(0,160);const seq=++rvSeq;
  rv.status.classList.remove('error');rv.status.textContent='Поиск в базе…';
  let r;try{r=await chrome.runtime.sendMessage({type:'search',query:q})}catch(e){r={ok:false,error:e?.message}}
  if(seq!==rvSeq)return;
  if(!r?.ok||r.enabled===false){rv.list.replaceChildren();rv.status.classList.add('error');
    rv.status.textContent=r?.enabled===false?'Антицензура выключена.':(r?.error||'База недоступна.');return}
  const rows=Array.isArray(r.results)?r.results:[],total=Math.max(rows.length,Number(r.total)||0);
  rvRender(rows);
  rv.status.textContent=total?(total>rows.length?'Показано '+rows.length+' из '+formatCount(total):'Найдено: '+formatCount(total)):(q?'Ничего не найдено. Попробуй другое название или ID.':'База пуста. Нажми «Обновить» на главном экране.');
}
async function openSearchWindow(){
  opening=true;buttons();
  try{
    try{
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      if(tab?.id!==undefined){
        const res=await chrome.tabs.sendMessage(tab.id,{kind:'open-restored'});
        if(res?.ok){closeSettings();return}
      }
    }catch{}
    throw Error('Не удалось открыть локальный поиск. Перезапусти приложение.');
  }catch(e){error(e?.message||'Не удалось открыть Яндекс Музыку')}
  finally{opening=false;buttons();drainStatus()}
}
$('open').addEventListener('click',()=>{
  if(busy||opening||!serviceReady||!last.enabled)return;
  error();
  if(!rv){openSearchWindow();return}
  rvSlide(true);rvSearch(rv.input.value);rvFindTab().then(rvApply);
});
if(rv){
$('rvBack').addEventListener('click',()=>rvSlide(false));
$('rvForm').addEventListener('submit',e=>{e.preventDefault();clearTimeout(rvDebounce);rvSearch(rv.input.value)});
rv.input.addEventListener('input',()=>{clearTimeout(rvDebounce);rvDebounce=setTimeout(()=>rvSearch(rv.input.value),250)});
rv.nowToggle.addEventListener('click',async()=>{if(rvTab===null)return;const s=await rvAsk(rvTab,{kind:'restored-control',action:'toggle'});if(s)rvApply(s)});
$('rvNowStop').addEventListener('click',async()=>{if(rvTab===null)return;const s=await rvAsk(rvTab,{kind:'restored-control',action:'stop'});if(s)rvApply(s)});
rv.view.addEventListener('keydown',e=>{if(e.key==='Escape'&&!(e.target===rv.input&&rv.input.value)){e.preventDefault();e.stopPropagation();rvSlide(false)}});
}

// Atmosphere and stage preferences are independent of the catalog/anti-censor state.
const modes={cover:'modeCover'};
const prefKeys=['themeEnabled','stageMode','stageIntensity','stageParticles','allowExternalSources'];
const prefs={themeEnabled:true,stageMode:'cover',stageIntensity:65,stageParticles:false,allowExternalSources:false};
const revisions=Object.fromEntries(prefKeys.map(key=>[key,0]));
const pending=new Set();
let prefsLoading=true, stageBusy=false, captureActive=false, activeTabId=null, checkingTab=true;
let nativeState=null, nativeQueried=false, nativeRevision=0, diagnosticsBusy=false, nativePoll=null;
function renderStartupService(){
  const service=$('startupService'), components=$('startupComponents'), sources=$('startupSources'), audio=$('startupAudio'), storage=$('startupStorage');
  service.textContent=!serviceChecked?'Проверяем подключение…':serviceReady?'Подключена'+(last.networkMode==='electron'?' · Electron':last.networkMode==='node'?' · Node':last.networkMode==='browser'?' · браузер (CORS/CSP)':''):'Нет ответа';
  const labels={bridge:'мост плеера',search:'поиск',theme:'оформление','wave-decoration':'фон волны','stage-visual':'визуализация','native-visual':'эффекты','audio-router':'диагностика'};
  const failed=Object.entries(rendererComponents).filter(([,state])=>state==='failed').map(([key])=>labels[key]||'настройки');
  components.textContent=failed.length?'Ошибка запуска: '+failed.join(', '):'Модуль настроек запущен';
  const names={legacy:'Legacy',v2:'V2',legacyNames:'Legacy · имена',v2Names:'V2 · имена',ownIndex:'Наш индекс',ownCatalog:'Наше аудио'};
  const stateNames={fresh:'загружено',cached:'кэш',bundled:'встроенный индекс',failed:'ошибка',idle:'не запрашивалось'};
  const reports=serviceReady&&last.sourceStatus&&typeof last.sourceStatus==='object'?Object.entries(names).flatMap(([key,label])=>{
    const data=last.sourceStatus[key],state=stateNames[data?.state];
    const code=/^[A-Za-z0-9_-]{1,40}$/.test(data?.code||'')?data.code:'';
    const knownCount=['fresh','cached','bundled'].includes(data?.state)&&Number.isSafeInteger(data.count)&&data.count>=0;
    return state?[label+': '+state+(knownCount?' ('+metric(data.count)+')':'')+(['failed','bundled'].includes(data?.state)&&code?' ['+code+']':'')]:[];
  }):[];
  sources.textContent=reports.length?reports.join(' · '):'Статусы источников неизвестны';
  const info=serviceReady?last.lastAudio:null;
  const audioReasons={'catalog-loading':'Каталог загружается · повторите попытку','not-listed':'У трека нет доступной альтернативной записи','external-disabled':'Внешние источники выключены','timeout':'Источник не успел ответить','not-mp3':'Источник не вернул MP3','revoked':'Разрешение или каталог изменились','busy':'Дождитесь предыдущего запроса','network':'Ошибка сети','proxy':'Ошибка прокси','dns':'Ошибка DNS','tls':'Ошибка защищённого соединения'};
  audio.textContent=!info?'Статус запросов неизвестен':info.state==='ok'?'MP3 получен · воспроизведение не подтверждено':info.state==='failed'?(audioReasons[info.code]||('Последний запрос: ошибка'+(/^[A-Za-z0-9_-]{1,40}$/.test(info.code||'')?' ('+info.code+')':''))):'Аудио ещё не запрашивалось';
  const storageNames={idle:'Ещё не проверено',ok:'Сохранение работает',failed:'Ошибка сохранения','cache-too-large':'Кэш слишком большой'};
  storage.textContent=serviceReady?storageNames[last.storageState]||'Статус неизвестен':'Статус неизвестен';
}
async function readStartupPlayer(){
  const label=$('startupPlayer');
  try{
    const state=await playerMonitor.read();
    if(state?.state==='origin')label.textContent='Безопасный обмен с плеером недоступен · локальный поиск отдельно';
    else if(state?.state!=='ready')label.textContent='Нет ответа от адаптера плеера';
    else if(!state.enabled)label.textContent=serviceReady&&last.enabled?'Адаптер жив · каталог ещё не получен':'Мост подключён · проверка после включения';
    else if(state.hooked>0)label.textContent='Штатный адаптер распознан: '+metric(state.hooked);
    else label.textContent=state.runtime?'Штатный ресурс пока не распознан · локальный поиск отдельно':'Среда штатного плеера пока не распознана';
  }catch{label.textContent='Нет ответа от адаптера плеера'}
}
function normalizePref(key,value){
  if(key==='themeEnabled')return value===true||value===undefined;
  if(key==='stageMode')return Object.prototype.hasOwnProperty.call(modes,value)?value:'cover';
  if(key==='stageIntensity'){
    const number=typeof value==='number'||typeof value==='string'&&value.trim()!==''?Number(value):NaN;
    return Number.isFinite(number)?Math.max(0,Math.min(100,Math.round(number))):65;
  }
  return value===true;
}
function themeStatus(text,state){
  $('themeState').textContent=text;
  $('themeStatusIndicator').dataset.state=state;
}
function stageError(message=''){$('stageError').hidden=!message;$('stageError').textContent=message}
function renderTheme(message){
  $('themeEnabled').checked=prefs.themeEnabled;
  $('themeEnabled').disabled=prefsLoading||pending.has('themeEnabled')||stageBusy;
  themeStatus(message||(prefs.themeEnabled?'Включено':'Выключено'),message?'warning':prefs.themeEnabled?'active':'inactive');
  renderNativeCaption();
}
function renderSettings(){
  for(const [mode,id] of Object.entries(modes)){
    $(id).disabled=prefsLoading||stageBusy||pending.has('themeEnabled')||pending.has('stageMode');
    $(id).setAttribute('aria-pressed',String(mode===prefs.stageMode));
  }
  if(!pending.has('stageIntensity')){
    $('stageIntensity').value=String(prefs.stageIntensity);
    $('intensityValue').textContent=prefs.stageIntensity+'%';
  }
  $('stageIntensity').disabled=prefsLoading||pending.has('stageIntensity');
  $('stageParticles').checked=prefs.stageParticles;
  $('stageParticles').disabled=prefsLoading||pending.has('stageParticles');
  $('allowExternalSources').checked=prefs.allowExternalSources;
  $('allowExternalSources').disabled=prefsLoading||pending.has('allowExternalSources');
  renderExternal();
}
function renderStage(){
  $('stageCapture').disabled=true;
  $('waveDiagnostics').disabled=checkingTab||activeTabId===null||diagnosticsBusy;
  $('waveDiagnostics').setAttribute('aria-busy',String(diagnosticsBusy));
  $('stageCapture').textContent='Спектр звука недоступен';
  $('stageCapture').setAttribute('aria-pressed','false');
  $('stageCapture').setAttribute('aria-busy',String(stageBusy));
  $('stageHint').hidden=!checkingTab;
  $('stageHint').textContent='Проверяем оформление…';
}
chrome.storage?.onChanged?.addListener((changes,area)=>{
  if(area!=='local')return;
  if((changes.catalogState||changes.catalog)&&settingsVisible())void run({type:'status'});
  let changed=false, themeChanged=false, modeChanged=false;
  for(const key of prefKeys){
    if(!Object.prototype.hasOwnProperty.call(changes,key))continue;
    revisions[key]++;
    prefs[key]=normalizePref(key,changes[key].newValue);
    changed=true;
    if(key==='themeEnabled')themeChanged=true;
    if(key==='stageMode')modeChanged=true;
  }
  if(themeChanged&&!prefs.themeEnabled)captureActive=false;
  if(changed&&!prefsLoading){
    if(themeChanged&&!pending.has('themeEnabled'))renderTheme();
    renderSettings();renderStage();
    if((themeChanged&&!pending.has('themeEnabled')||modeChanged&&!pending.has('stageMode'))&&activeTabId!==null)void readNativeStatus(activeTabId);
  }
});
async function loadTheme(){
  const initialRevisions={...revisions};
  let warning='';
  try {
    const saved=await chrome.storage.local.get(prefKeys);
    for(const key of prefKeys){
      if(initialRevisions[key]===revisions[key])prefs[key]=normalizePref(key,saved?.[key]);
    }
  }catch{warning='Не удалось прочитать'}
  finally{prefsLoading=false;renderTheme(warning);renderSettings();renderStage()}
}
async function savePrefs(values){
  const keys=Object.keys(values);
  if(prefsLoading||keys.some(key=>pending.has(key)))return false;
  const desired=Object.fromEntries(keys.map(key=>[key,normalizePref(key,values[key])]));
  const initialRevisions={...revisions};
  const changesTheme=keys.includes('themeEnabled');
  const changesExternal=keys.includes('allowExternalSources');
  const changesStage=keys.some(key=>key!=='themeEnabled'&&key!=='allowExternalSources');
  if(changesExternal){$('externalError').hidden=true;$('externalError').textContent=''}
  for(const key of keys)pending.add(key);
  if(changesTheme){
    $('themeEnabled').disabled=true;
    themeStatus('Сохранение…','loading');
  }
  if(changesStage)stageError();
  renderSettings();renderStage();
  let saved=false;
  try{
    await chrome.storage.local.set(desired);
    for(const key of keys){
      if(initialRevisions[key]===revisions[key])prefs[key]=desired[key];
    }
    saved=true;
  }catch{
    if(changesStage)stageError('Не удалось сохранить настройку');
    if(changesExternal){$('externalError').hidden=false;$('externalError').textContent='Не удалось сохранить настройку'}
  }finally{
    for(const key of keys)pending.delete(key);
    if(changesTheme){
      if(saved&&!prefs.themeEnabled)captureActive=false;
      renderTheme(saved?'':'Не удалось сохранить');
    }
    renderSettings();renderStage();
  }
  if(saved&&(changesTheme||keys.includes('stageMode'))&&activeTabId!==null)void readNativeStatus(activeTabId);
  if(saved&&changesExternal)void run({type:'status'});
  return saved;
}
const savePref=(key,value)=>savePrefs({[key]:value});
$('themeEnabled').addEventListener('change',()=>{if(!stageBusy)return savePref('themeEnabled',$('themeEnabled').checked)});
for(const [mode,id] of Object.entries(modes)){
  $(id).addEventListener('click',()=>{if(!stageBusy)return savePrefs({stageMode:mode,themeEnabled:true})});
}
$('stageIntensity').addEventListener('input',()=>{$('intensityValue').textContent=normalizePref('stageIntensity',$('stageIntensity').value)+'%'});
$('stageIntensity').addEventListener('change',()=>savePref('stageIntensity',$('stageIntensity').value));
$('stageParticles').addEventListener('change',()=>savePref('stageParticles',$('stageParticles').checked));
$('allowExternalSources').addEventListener('change',event=>{
  const value=$('allowExternalSources').checked;
  // The host document cannot opt the listener into external downloads by
  // synthesizing a click or change event. A false value always revokes consent.
  if(value&&event?.isTrusted!==true){$('allowExternalSources').checked=prefs.allowExternalSources;return false}
  return savePref('allowExternalSources',value)
});

function validMusicTab(tab){
  if(!Number.isInteger(tab?.id)||tab.id<0||typeof tab?.url!=='string')return false;
  try {
    return isMusicLocation({href:tab.url});
  }catch{return false}
}
async function currentMusicTab(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  return validMusicTab(tab)?tab:null;
}
function renderNativeCaption(){
  let caption='Обложка трека → фон всей страницы', attention=false;
  if(nativeQueried&&!nativeState){
    caption='Перезапусти Яндекс Музыку';attention=prefs.themeEnabled;
  }
  if(nativeState){
    const s=nativeState;
    if(!prefs.themeEnabled)caption='Тема выключена';
    else if(!s.theme){caption='Тема пока не применена';attention=true}
    else if(s.wave&&!s.backdrop&&s.cover){caption='Моя волна: фон не распознан';attention=true}
    else if(s.cover)caption='Обложка на фоне';
    else{
      caption=s.backdrop?'Нейтральный фон · обложка не найдена':'Обложку не удалось определить';
      attention=true;
    }
  }
  if($('themeCaption').textContent!==caption)$('themeCaption').textContent=caption;
  $('waveDiagnostics').dataset.attention=String(attention);
}
async function sendNative(tabId,type){
  let timer;
  try{
    return await Promise.race([
      chrome.tabs.sendMessage(tabId,{type}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Нет ответа от окна')),2500)})
    ]);
  }finally{clearTimeout(timer)}
}
async function readNativeStatus(tabId){
  const revision=++nativeRevision;
  let state=null;
  try{
    const response=await sendNative(tabId,'native-theme-status');
    if(response?.ok&&['fullscreen','wave','cover','theme','backdrop'].every(key=>typeof response[key]==='boolean'))state=response;
  }catch{}
  if(activeTabId===tabId&&revision===nativeRevision){
    nativeState=state;nativeQueried=true;renderNativeCaption();
  }
}
// A visible popup can stay open across automatic track changes. Read only the
// existing local status booleans, and serialize against storage/capture work.
function queueNativeRefresh(){
  clearTimeout(nativePoll);nativePoll=null;
  if(!settingsVisible()||document.visibilityState!=='visible'||activeTabId===null)return;
  nativePoll=setTimeout(async()=>{
    nativePoll=null;
    try{
      if(!settingsVisible()||document.visibilityState!=='visible'||checkingTab||stageBusy||pending.has('themeEnabled')||pending.has('stageMode'))return;
      const tab=await currentMusicTab();
      if(tab?.id!==activeTabId)await checkStageTab();
      else {await readNativeStatus(tab.id);await readStartupPlayer()}
    }catch{}
    finally{queueNativeRefresh()}
  },1800);
}
document.addEventListener?.('visibilitychange',queueNativeRefresh);
window.addEventListener?.('pagehide',()=>{clearTimeout(nativePoll);nativePoll=null});
function diagnosticsStatus(message=''){
  $('diagnosticsState').textContent=message;
  $('diagnosticsState').hidden=!message;
}
async function diagnoseWave(){
  if(checkingTab||diagnosticsBusy||activeTabId===null)return;
  diagnosticsBusy=true;renderStage();
  const reportBox=$('diagnosticReport');
  reportBox.hidden=true;reportBox.value='';
  diagnosticsStatus('Проверяем фон…');
  try{
    const tab=await currentMusicTab();
    if(tab?.id!==activeTabId)throw Error('Окно изменилось');
    const result=await sendNative(tab.id,'native-wave-diagnostics');
    const report=result?.report;
    if(!result?.ok||typeof report!=='string'||!report.trim()||report.length>3500)throw Error('Отчёт недоступен. Перезапусти приложение');
    try{
      await navigator.clipboard.writeText(report);
      diagnosticsStatus('Скопировано');
    }catch{
      reportBox.value=report;reportBox.hidden=false;
      reportBox.focus();reportBox.select();
      diagnosticsStatus('Нажми Ctrl+C');
    }
  }catch(e){diagnosticsStatus(e?.message||'Не удалось проверить фон')}
  finally{diagnosticsBusy=false;renderStage()}
}
async function checkStageTab(){
  checkingTab=true;activeTabId=null;captureActive=false;renderStage();
  nativeRevision++;nativeState=null;nativeQueried=false;renderNativeCaption();
  try{
    const tab=await currentMusicTab();
    activeTabId=tab?.id??null;
    captureActive=false;
    if(tab)await readNativeStatus(tab.id);
  }catch(e){stageError(e?.message||'Не удалось проверить окно')}
  finally{checkingTab=false;renderStage();queueNativeRefresh()}
}
// Chrome tab capture has no desktop equivalent in this release. The disabled
// control documents this and never starts microphone/system-audio capture.
$('waveDiagnostics').addEventListener('click',diagnoseWave);
run({type:'status'});
loadTheme();
checkStageTab();

settingsRoot.addEventListener('ymuc-settings-open',()=>{run({type:'status'});checkStageTab()});
settingsRoot.addEventListener('ymuc-settings-close',()=>{clearTimeout(nativePoll);nativePoll=null});
