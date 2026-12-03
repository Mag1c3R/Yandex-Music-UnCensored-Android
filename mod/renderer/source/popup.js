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
$('open').addEventListener('click',async()=>{
  if(opening||busy||!serviceReady||!last.enabled)return;
  opening=true;buttons();error();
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
});

// Atmosphere and stage preferences are independent of the catalog/anti-censor state.
const modes={cover:'modeCover',pulse:'modePulse',orbit:'modeOrbit'};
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
