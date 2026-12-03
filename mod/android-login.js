// Welcome screen for signed-out users. The web player hides its own "Log in" button
// below an ad and the Plus banner, so new users had to guess where to tap. While the
// site shows that button, the app opens with one clear "Войти через Яндекс ID" screen.
// Sign-in itself is Yandex ID's own page (passport.yandex.ru) inside the app.
(()=>{
  const LATER='ymuc-login-later';
  const AUTH='https://passport.yandex.ru/auth?origin=musicperf&retpath=';
  const LOGO='<svg viewBox="16 16 76 76" aria-hidden="true"><g transform="translate(54 54) scale(.85) translate(-54 -54)"><path fill="currentColor" d="M56 26h18a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H62v28a13 13 0 1 1-10-12.6V30a4 4 0 0 1 4-4z"/><rect x="8" y="44.5" width="98" height="5" fill="#000" transform="rotate(-30 57 47)"/></g></svg>';
  const CSS=`
:host{all:initial;position:fixed!important;inset:0!important;z-index:2147483647!important;display:block!important}
.screen{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;
  padding:32px 28px calc(32px + env(safe-area-inset-bottom,0px));box-sizing:border-box;text-align:center;color:#fff;
  font:16px/1.45 "YS Text",system-ui,sans-serif;background:radial-gradient(120% 70% at 50% 18%,#3a3300 0%,#121212 62%);
  animation:in .25s ease-out}
@keyframes in{from{opacity:0}to{opacity:1}}
.logo{width:96px;height:96px;border-radius:26px;background:#000;color:#ff0;display:grid;place-items:center;box-shadow:0 12px 40px #0009,inset 0 0 0 1px #ffffff1f}
.logo svg{width:74%;height:74%;display:block}
h1{margin:6px 0 0;font:700 28px/1.15 "YSMusic Headline","YS Text",system-ui,sans-serif;letter-spacing:-.01em}
h1 span{display:block;color:#ff0}
p{margin:0;max-width:340px;color:rgba(255,255,255,.7);font-size:15px}
.actions{width:100%;max-width:360px;display:flex;flex-direction:column;gap:10px;margin-top:14px}
button{all:unset;box-sizing:border-box;width:100%;min-height:56px;border-radius:999px;display:flex;align-items:center;justify-content:center;gap:10px;
  font:600 17px/1.2 "YS Text",system-ui,sans-serif;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .12s,filter .12s}
button:active{transform:scale(.97)}
.login{background:#ff0;color:#000}
.login:active{filter:brightness(.9)}
.login b{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;background:#000;color:#ff0;font:700 15px/1 "YS Text",system-ui,sans-serif}
.later{min-height:48px;color:rgba(255,255,255,.75);background:rgba(255,255,255,.08)}
.note{font-size:12.5px;color:rgba(255,255,255,.45);max-width:320px}
`;
  let host=null,checks=0;
  const siteLogin=()=>{
    for(const b of document.querySelectorAll('button,a')){
      const t=(b.textContent||'').trim();
      if(t.length<80&&/^(войти|log in|sign in)/i.test(t)&&b.getClientRects().length)return b;
    }
    return null;
  };
  const later=()=>{try{return sessionStorage.getItem(LATER)==='1'}catch{return false}};
  function hide(){if(host){host.remove();host=null}}
  function login(){
    hide();
    location.href=AUTH+encodeURIComponent(location.origin+'/');
  }
  function show(){
    if(host||!document.body)return;
    host=document.createElement('div');host.setAttribute('data-ymuc-login','');
    const root=host.attachShadow({mode:'closed'});
    const style=document.createElement('style');style.textContent=CSS;
    const screen=document.createElement('section');screen.className='screen';screen.setAttribute('role','dialog');screen.setAttribute('aria-modal','true');screen.setAttribute('aria-label','Вход в Яндекс');
    screen.innerHTML='<div class="logo">'+LOGO+'</div><h1>Яндекс Музыка<span>UnCensored</span></h1>'+
      '<p>Войдите в аккаунт Яндекса, чтобы слушать свою музыку. Скрытые треки мод вернёт сам.</p>'+
      '<div class="actions"><button class="login" type="button"><b>Я</b>Войти через Яндекс ID</button><button class="later" type="button">Позже</button></div>'+
      '<p class="note">Вход на странице Яндекс ID. Для полного плеера нужна подписка Плюс.</p>';
    screen.querySelector('.login').addEventListener('click',login);
    screen.querySelector('.later').addEventListener('click',()=>{try{sessionStorage.setItem(LATER,'1')}catch{}hide()});
    root.append(style,screen);document.documentElement.append(host);
    screen.querySelector('.login').focus({preventScroll:true});
  }
  // Android Back on the welcome screen = "Позже".
  window.addEventListener('ymuc-android-back',e=>{if(host){e.preventDefault();try{sessionStorage.setItem(LATER,'1')}catch{}hide()}});
  // The site renders its login button a moment after load; look for it for ~15 s.
  // The app sees the HttpOnly Yandex ID cookie: no session cookie = a new or signed-out user.
  let session=null;
  try{ymucApp('auth').then(v=>{session=v&&typeof v.signedIn==='boolean'?v.signedIn:null}).catch(()=>{})}catch{}
  function check(){
    checks++;
    if(later())return;
    if(session===false||siteLogin())show();
    else if(host&&checks>3)hide();
    if(checks<20)setTimeout(check,750);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>setTimeout(check,400),{once:true});
  else setTimeout(check,400);
})();
