'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {isMusicLocation,canBridge,sameMusicOrigin,createDesktopChrome}=require('./desktop-runtime.cjs');
const {attachPrivateStyles,makePopupNode,installEditableKeyShield}=require('./desktop-settings.cjs');
const {trackIdFromNativeUrl,readDesktopTrackIdentity}=require('./desktop-track.cjs');
const {runRendererComponent,createPlayerMonitor}=require('./desktop-health.cjs');
const read=name=>fs.readFileSync(path.join(__dirname,'source',name),'utf8');
const readOwn=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const helper=fn=>fn.toString()+'\n';
const base=[isMusicLocation,canBridge,sameMusicOrigin].map(helper).join('');
const script=name=>'\n;\n'+read(name)+'\n;\n';
function buildRendererCSS(files=['theme.css','wave-decoration.css','native-visual.css']){
  return files.map(read).join('\n');
}
function buildRendererMainBundle(){
  // Desktop webviews may have a CommonJS global. Force core.js to publish
  // its pure utilities into its page world rather than module.exports.
  return '(()=>{\n"use strict";\n'+base+
    'if(!canBridge(location)||window.__fkBrowserInstalled)return;\n'+
    'const module=undefined;\n'+helper(trackIdFromNativeUrl)+helper(readDesktopTrackIdentity)+script('restore.js')+script('core.js')+script('player.js')+'\n})();';
}
function settingsCSS(){
  // The original popup rules are reused inside a closed shadow root, with
  // only page-size declarations replaced by a scrollable desktop companion.
  return read('popup.css').replace(/^:root\s*\{/m,':host {')
    .replace(/^html, body\s*\{[^}]*\}\s*$/m,'')
    .replace(/^html\s*\{\s*overflow-x:[^}]*\}\s*$/m,'')+
    '\n'+readOwn('desktop-panel.css');
}
function buildSettings(){
  const markup=read('popup-dom.json');
  return `
    function mountSettings(){
      if(document.getElementById('ymuc-desktop-settings-root')||!document.documentElement)return;
      const host=document.createElement('div');
      // Geometry fallback also works if a particular Electron version cannot
      // adopt a constructed shadow stylesheet.
      for(const [name,value] of Object.entries({position:'fixed',top:'62px',right:'16px','z-index':'2147483647',display:'flex','flex-direction':'column','align-items':'flex-end','pointer-events':'none'}))host.style.setProperty(name,value);
      host.style.setProperty('-webkit-app-region','no-drag','important');
      host.style.setProperty('app-region','no-drag','important');
      host.id='ymuc-desktop-settings-root';
      host.setAttribute('data-fc-owned','desktop-settings');
      const settingsRoot=host.attachShadow({mode:'closed'});
      const keyboardShield=installEditableKeyShield(settingsRoot);
      attachPrivateStyles(settingsRoot,${JSON.stringify(settingsCSS())});
      const toggle=document.createElement('button');
      toggle.id='ymuc-settings-toggle';toggle.type='button';
      toggle.style.setProperty('pointer-events','auto');
      toggle.textContent='⚙ UnCensored';toggle.title='Настройки Yandex-Music-UnCensored ('+(/Mac/.test(navigator.platform)?'⌘⇧U':'Ctrl+Shift+U')+')';
      toggle.setAttribute('aria-label','Настройки UnCensored');
      toggle.setAttribute('aria-expanded','false');
      toggle.setAttribute('aria-controls','ymuc-settings-content');
      const content=document.createElement('section');
      content.id='ymuc-settings-content';content.hidden=true;
      content.style.setProperty('pointer-events','auto');
      content.setAttribute('role','region');content.setAttribute('aria-label','Настройки UnCensored');
      content.append(makePopupNode(${markup}));
      settingsRoot.append(toggle,content);
      document.documentElement.append(host);
      const settingsVisible=()=>!content.hidden;
      function openSettings(){
        if(settingsVisible())return;
        content.hidden=false;toggle.setAttribute('aria-expanded','true');
        settingsRoot.dispatchEvent(new Event('ymuc-settings-open'));
      }
      function closeSettings(restoreFocus=false){
        if(!settingsVisible())return;
        content.hidden=true;toggle.setAttribute('aria-expanded','false');
        settingsRoot.dispatchEvent(new Event('ymuc-settings-close'));
        if(restoreFocus)toggle.focus({preventScroll:true});
      }
      toggle.addEventListener('click',()=>settingsVisible()?closeSettings():openSettings());
      document.addEventListener('keydown',e=>{
        if(e.isTrusted===true&&e.shiftKey&&!e.altKey&&(e.ctrlKey!==e.metaKey)&&e.code==='KeyU'){
          e.preventDefault();e.stopPropagation();settingsVisible()?closeSettings(true):openSettings();
          if(settingsVisible())toggle.focus({preventScroll:true});
        }
      },true);
      settingsRoot.addEventListener('keydown',e=>{if(e.key==='Escape'&&!keyboardShield.isComposing(e)){e.preventDefault();e.stopPropagation();closeSettings(true)}});
      document.addEventListener('pointerdown',e=>{if(settingsVisible()&&!e.composedPath().includes(host))closeSettings()},true);
      // The application uses a client-side router; keep one owned companion.
      try{new MutationObserver(()=>{if(!host.isConnected&&document.documentElement)document.documentElement.append(host)})
        .observe(document.documentElement,{childList:true})}catch{}
      ${script('popup.js')}
    }
    if(document.documentElement)runRendererComponent(rendererComponents,'settings',mountSettings);else document.addEventListener('DOMContentLoaded',()=>runRendererComponent(rendererComponents,'settings',mountSettings),{once:true});
  `;
}
function buildRendererIsolatedBundle(options={}){
  // Never run this script in world 0. Only this world receives a narrow IPC
  // adapter; the original bridge's ID-only postMessage remains the sole page
  // interaction for restored audio.
  const source=options.sources||['search.js','theme.js','wave-decoration.js','stage-visual.js','native-visual.js','audio-router.js'];
  return '(()=>{\n"use strict";\n'+base+
    'if(!isMusicLocation(location)||globalThis.__YMUC_DESKTOP_RENDERER_INSTALLED__)return;\n'+
    'Object.defineProperty(globalThis,"__YMUC_DESKTOP_RENDERER_INSTALLED__",{value:true});\n'+
    helper(createDesktopChrome)+helper(attachPrivateStyles)+helper(makePopupNode)+helper(installEditableKeyShield)+helper(trackIdFromNativeUrl)+helper(runRendererComponent)+helper(createPlayerMonitor)+
    'const chrome=createDesktopChrome(globalThis.__YMUC_DESKTOP_API__,location);\n'+
    'const rendererComponents=Object.create(null), playerMonitor=createPlayerMonitor(location);\n'+
    'if(canBridge(location)){runRendererComponent(rendererComponents,"bridge",()=>{'+script('bridge.js')+'})}else rendererComponents.bridge="origin";\n'+
    source.map(name=>'runRendererComponent(rendererComponents,'+JSON.stringify(name.replace(/\.js$/,''))+',()=>{'+script(name)+'});\n').join('')+buildSettings()+'\n})();';
}
module.exports={buildRendererMainBundle,buildRendererIsolatedBundle,buildRendererCSS};
