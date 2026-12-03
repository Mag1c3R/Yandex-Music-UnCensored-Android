// Android WebView has no Media Session API. Give the site (and the mod, which reads
// mediaSession.metadata) a working one, and mirror it into the system media
// notification: page → call('media', state); notification buttons → {kind:'media'}.
const mediaAction=(()=>{
  const handlers=new Map();
  let metadata=null,state='none',pos=null,posAt=0,media=null,last=null,lastKey='',lastAt=0,timer=0;
  const text=v=>String(v??'').slice(0,300);
  class MediaMetadata{
    constructor(init={}){
      this.title=text(init.title);this.artist=text(init.artist);this.album=text(init.album);
      this.artwork=Array.isArray(init.artwork)?init.artwork.map(a=>({src:text(a?.src),sizes:text(a?.sizes),type:text(a?.type)})):[];
    }
  }
  const session={
    get metadata(){return metadata},
    set metadata(v){metadata=v||null;schedule()},
    get playbackState(){return state},
    set playbackState(v){
      if(v!=='none'&&v!=='paused'&&v!=='playing')return;
      // Freeze the extrapolated position when playback stops, so pause keeps the place.
      if(pos&&state==='playing'&&v!=='playing'){const now=performance.now();pos.position=Math.min(pos.duration,pos.position+(now-posAt)/1000*pos.rate);posAt=now}
      if(pos&&state!=='playing'&&v==='playing')posAt=performance.now();
      state=v;schedule();
    },
    setActionHandler(action,fn){action=String(action);if(typeof fn==='function')handlers.set(action,fn);else handlers.delete(action);schedule()},
    setPositionState(p){
      if(!p){pos=null}else{
        const d=Number(p.duration),r=p.playbackRate===undefined?1:Number(p.playbackRate),x=p.position===undefined?0:Number(p.position);
        if(!(d>=0)||!(x>=0)||x>d||!r)throw new TypeError('Invalid position state');
        pos={duration:d,rate:r,position:x};posAt=performance.now();
      }
      schedule();
    },
    setCameraActive(){},setMicrophoneActive(){}
  };
  if(!('mediaSession' in navigator)){
    try{Object.defineProperty(Navigator.prototype,'mediaSession',{configurable:true,enumerable:true,get(){return session}})}catch{}
    if(typeof window.MediaMetadata!=='function')Object.defineProperty(window,'MediaMetadata',{configurable:true,writable:true,value:MediaMetadata});
  }

  // Fallback for play state and position: the media element the site last started.
  const watch=el=>{
    if(!(el instanceof HTMLMediaElement)||el===media)return;
    media=el;
    for(const t of ['play','playing','pause','ended','seeked','durationchange','ratechange','emptied'])el.addEventListener(t,schedule);
  };
  const play=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=function(){try{watch(this)}catch{}return play.apply(this,arguments)};
  document.addEventListener('play',e=>watch(e.target),true);

  const abs=u=>{try{return new URL(u,location.href).href}catch{return ''}};
  function snapshot(){
    const m=media,mediaPlaying=!!m&&!m.paused&&!m.ended;
    const playing=state==='playing'?true:state==='paused'?false:mediaPlaying;
    let duration=-1,position=-1,rate=1;
    if(pos){duration=pos.duration;rate=pos.rate;position=Math.min(duration,pos.position+(playing?(performance.now()-posAt)/1000*rate:0))}
    else if(m&&Number.isFinite(m.duration)&&m.duration>0){duration=m.duration;position=m.currentTime;rate=m.playbackRate||1}
    const md=metadata||{};
    const art=(Array.isArray(md.artwork)?md.artwork:[]).map(a=>({src:abs(a?.src),size:parseInt(a?.sizes,10)||0}))
      .filter(a=>a.src.startsWith('https:')).sort((a,b)=>b.size-a.size)[0];
    return {title:text(md.title),artist:text(md.artist),album:text(md.album),artwork:art?art.src:'',
      playing,duration,position,rate,actions:[...handlers.keys()],hasMedia:!!m};
  }
  function flush(){
    timer=0;
    const s=snapshot();
    if(!last&&!s.title&&!s.playing)return;
    const key=JSON.stringify({...s,position:0}),now=performance.now();
    if(last&&key===lastKey){
      // Same track and state: only resend when the position jumped (seek).
      const expected=last.position+(last.playing?(now-lastAt)/1000*last.rate:0);
      if(last.position<0||Math.abs(expected-s.position)<2)return;
    }
    last=s;lastKey=key;lastAt=now;
    call('media',s).catch(()=>{});
  }
  function schedule(){if(!timer)timer=setTimeout(flush,150)}
  setInterval(schedule,3000);

  return message=>{
    const a=String(message.action||''),h=handlers.get(a);
    try{
      if(h)h(a==='seekto'?{action:a,seekTime:Number(message.seekTime)||0}:{action:a});
      else if(media){
        if(a==='play')media.play().catch(()=>{});
        else if(a==='pause')media.pause();
        else if(a==='seekto')media.currentTime=Number(message.seekTime)||0;
      }
    }catch{}
    schedule();
  };
})();
