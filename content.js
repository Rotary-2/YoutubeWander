(function () {
  'use strict';

  let active = true;
  let shortsTimer = null;
  const boundShortVideos = new WeakSet();

  const isHome = () => location.pathname === '/' || location.pathname === '/feed/recommended';
  function activeShortRenderer() {
    const explicit = document.querySelector(
      'ytd-reel-video-renderer[is-active="true"], ytd-reel-video-renderer[active="true"], ytd-reel-video-renderer[active]'
    );
    if (explicit) return explicit;
    return [...document.querySelectorAll('ytd-reel-video-renderer')].find(renderer => {
      const rect = renderer.getBoundingClientRect();
      return rect.height > 0 && rect.top < innerHeight * 0.55 && rect.bottom > innerHeight * 0.45;
    }) || null;
  }

  function goToNextShort(renderer) {
    if (!active || !isShorts()) return;
    let next = renderer?.nextElementSibling;
    while (next && !next.matches?.('ytd-reel-video-renderer')) next = next.nextElementSibling;
    if (next) {
      next.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const button = document.querySelector(
      '#navigation-button-down button, button[aria-label="Next video"], button[aria-label="下一个视频"]'
    );
    if (button && !button.disabled) button.click();
  }

  function bindActiveShort() {
    if (!active || !isShorts()) return;
    const renderer = activeShortRenderer();
    const video = renderer?.querySelector('video');
    if (!video || boundShortVideos.has(video)) return;
    boundShortVideos.add(video);
    let advanced = false;
    let previousTime = 0;
    const advanceOnce = () => {
      if (advanced || renderer !== activeShortRenderer()) return;
      advanced = true;
      setTimeout(() => goToNextShort(renderer), 150);
    };
    video.addEventListener('ended', advanceOnce);
    // Shorts normally loop, and looped videos may not emit `ended`. Detect the
    // transition from the end back to the beginning as a completed playback.
    video.addEventListener('timeupdate', () => {
      const duration = video.duration;
      if (Number.isFinite(duration) && previousTime >= duration - 1 && video.currentTime < 1) {
        advanceOnce();
      }
      previousTime = video.currentTime;
    });
    video.addEventListener('play', () => {
      if (video.currentTime < 1 && renderer === activeShortRenderer()) advanced = false;
    });
  }

  function stopShortsAutoNext() {
    clearInterval(shortsTimer);
    shortsTimer = null;
  }

  function startShortsAutoNext() {
    stopShortsAutoNext();
    if (!active || !isShorts()) return;
    bindActiveShort();
    shortsTimer = setInterval(bindActiveShort, 500);
  }
  chrome.runtime.onMessage.addListener((m,sender,reply)=>{
    if(sender.id!==chrome.runtime.id || m.action!=='publicQuery' || !['search','next'].includes(m.endpoint)) return;
    publicQuery(m).then(data=>reply({data})).catch(e=>reply({error:e.message}));
    return true;
  });
  async function publicQuery({endpoint,gl,payload}){
    const clientVersion='2.20261014.01.00';
    const response=await fetch('https://www.youtube.com/youtubei/v1/'+endpoint+'?prettyPrint=false',{
      method:'POST', credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(12000),
      headers:{'content-type':'application/json','x-youtube-client-name':'1','x-youtube-client-version':clientVersion},
      body:JSON.stringify({context:{client:{clientName:'WEB',clientVersion,gl,hl:'zh-CN'}},...payload})
    });
    if (!response.ok) throw Error('HTTP '+response.status);
    return response.json();
  }
  const isShorts=()=>location.pathname.startsWith('/shorts/');
  const send=m=>chrome.runtime.sendMessage(m).catch(()=>null);
  const root=document.documentElement;
  let fallback, restoration;
  function prepareHome(){
    root.classList.add('ytw-loading');
    restoration ??= history.scrollRestoration;
    history.scrollRestoration='manual';
    window.scrollTo({top:0,behavior:'instant'});
    clearTimeout(fallback);
    fallback=setTimeout(()=>reveal(false),25000);
  }
  function reveal(fresh){
    clearTimeout(fallback);
    const loading=root.classList.contains('ytw-loading');
    root.classList.remove('ytw-loading');
    if(fresh && loading) window.scrollTo({top:0,behavior:'instant'});
    if(restoration!==undefined) history.scrollRestoration=restoration;
    restoration=undefined;
  }
  if(location.pathname==='/') prepareHome();

  // YouTube attaches resume overlays asynchronously, including on cards that
  // have already passed the initial data checks. Remove the video itself.
  const barSelector=[
    'ytd-thumbnail-overlay-resume-playback-renderer',
    'yt-thumbnail-overlay-progress-bar-view-model',
    'yt-thumbnail-overlay-progress-bar-renderer',
    'yt-thumbnail-progress-bar-view-model',
    '[class*="ThumbnailOverlayProgressBarHost"]',
    '[class*="ThumbnailProgressBarHost"]',
    '.yt-thumbnail-overlay-progress-bar-view-model'
  ].join(',');
  const progress=new Set();
  function scanProgress(){
    const added=[];
    for(const bar of document.querySelectorAll(barSelector)){
      const item=bar.closest('ytd-rich-item-renderer');
      if(!item?.closest('ytd-browse[page-subtype="home"]')) continue;
      const href=item.querySelector('a[href*="/watch?"]')?.href;
      const id=item.dataset.ytwId || (href && new URL(href).searchParams.get('v'));
      if(id && !progress.has(id)){
        progress.add(id);
        added.push(id);
      }
    }
    if(added.length) send({type:'progress',ids:added});
    for(const item of document.querySelectorAll('[data-ytw-id]')){
      if(!progress.has(item.dataset.ytwId)) continue;
      views.unobserve(item);
      item.remove();
    }
  }
  const overlays=new MutationObserver(records=>{
    if(records.some(r=>r.target.closest?.('ytd-rich-item-renderer') ||
      [...r.addedNodes].some(n=>n.matches?.(barSelector) || n.querySelector?.(barSelector)))) scanProgress();
  });
  const views=new IntersectionObserver(entries=>{
    const ids=entries.filter(e=>e.intersectionRatio>=0.6).map(e=>{
      views.unobserve(e.target);
      return e.target.dataset.ytwId;
    }).filter(Boolean);
    if(ids.length) send({type:'seen',ids});
  },{threshold:0.6});

  // Read only the initial page of each first-party feed, using the existing YouTube session.
  async function feed(name) {
    const res=await fetch('/feed/'+name,{credentials:'same-origin',signal:AbortSignal.timeout(7000)});
    const html=await res.text();
    const match=html.match(/(?:var ytInitialData|window\["ytInitialData"\])\s*=\s*(\{.*?\});\s*<\/script>/s);
    if (!match) return [];
    const items=[];
    JSON.parse(match[1],(key,value)=>{
      if (name==='history' && key==='videoRenderer') items.push({id:value.videoId,title:value.title?.runs?.map(r=>r.text).join('')});
      if (key==='channelRenderer' || key==='gridChannelRenderer') items.push(value.channelId);
      if (key==='lockupViewModel' && value.contentType==='LOCKUP_CONTENT_TYPE_VIDEO') items.push(value);
      return value;
    });
    return items;
  }

  let tick, returning=performance.getEntriesByType('navigation')[0]?.type==='back_forward';
  let lastY=0, leaving=false;
  function rememberPosition(){
    const generation=root.dataset.ytwGeneration;
    if(!generation || !document.querySelector('[data-ytw-grid]')) return;
    const ids=Array.from(document.querySelectorAll('[data-ytw-id]'),n=>n.dataset.ytwId);
    send({type:'position',generation,y:lastY,ids});
  }
  window.addEventListener('scroll',()=>{
    if(!leaving && location.pathname==='/' && root.dataset.ytwGeneration) lastY=scrollY;
  },{passive:true});
  window.addEventListener('click',e=>{
    if(e.target.closest?.('[data-ytw-id]')){
      lastY=scrollY;
      rememberPosition();
    }
  },true);
  window.addEventListener('pagehide',rememberPosition);
  window.addEventListener('popstate',()=>{returning=location.pathname==='/';},true);
  function pauseHome(){
    reveal(false);
    overlays.disconnect();
    clearInterval(tick);
    delete root.dataset.ytwGeneration;
    views.disconnect();
    stopShortsAutoNext();
  }
  function reset(){
    pauseHome();
    progress.clear();
    root.classList.remove('ytw-active');
    document.querySelectorAll('[data-ytw-container]').forEach(n=>n.remove());
  }
  function conflict(){
    if(!document.querySelector('#ydx-feed')) return false;
    reset();
    send({type:'conflict'});
    return true;
  }
  async function loadContext(){
    const {autoInterest=true,watched={},plays=[]}=await chrome.storage.local.get(['autoInterest','watched','plays']);
    const [channels,uploads,recent=[]]=await Promise.all(
      ['channels','subscriptions',...(autoInterest?['history']:[])].map(name=>feed(name).catch(()=>[])));
    const subCards=uploads.filter(x=>x?.contentId);
    const ids=subCards.map(x=>x.metadata?.lockupMetadataViewModel?.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint?.browseId);
    const history=new Map();
    if(autoInterest) for(const x of [...plays,...recent,...Object.keys(watched).reverse().map(id=>({id}))]){
      const id=x?.contentId||x?.id;
      if(id && !history.has(id)) history.set(id,{id,title:x.title||x.metadata?.lockupMetadataViewModel?.title?.content||''});
      if(history.size>=40) break;
    }
    return {history:[...history.values()],channels:[...new Set([...channels,...ids].filter(x=>typeof x==='string'))],subCards};
  }
  function observeCards(){
    root.classList.add('ytw-active');
    for(const n of document.querySelectorAll('[data-ytw-id]:not([data-ytw-observed])')){
      n.dataset.ytwObserved='1';
      views.observe(n);
    }
  }
  async function start(){
    leaving=false;
    reset();
    if(!active) return;
    startShortsAutoNext();
    if(!isHome() || location.pathname!=='/' || conflict()) return;
    const resume=returning;
    returning=false;
    prepareHome();
    overlays.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['href','data-ytw-id']});
    scanProgress();
    const generation=crypto.randomUUID();
    root.dataset.ytwGeneration=generation;
    const current=()=>root.dataset.ytwGeneration===generation;
    const saved=await send({type:resume?'resume':'context',generation});
    if(!current()) return;
    const context=saved?.context || await loadContext();
    if(!current() || conflict()) return;
    const request={type:'home',generation,cursors:saved?.cursors||{},...context,prior:saved?.prior||[],page:saved?.page||0};
    if(saved?.context){
      loadContext().then(fresh=>{if(current()) Object.assign(request,fresh);});
    }
    if(saved?.prior){
      scanProgress();
      observeCards();
      reveal(false);
      lastY=saved.y;
      const restore=()=>{if(current()) window.scrollTo({top:saved.y,behavior:'instant'});};
      restore();
      requestAnimationFrame(()=>requestAnimationFrame(restore));
    }
    let busy=false, retry=0, misses=0;
    async function more(){
      if(!current() || conflict() || busy || document.hidden || Date.now()<retry) return;
      const grid=document.querySelector('[data-ytw-grid]');
      // Keep the prefetched page available for refresh until we are actually
      // close to the end. Returning to the middle must not consume it.
      if(grid && grid.getBoundingClientRect().bottom>innerHeight*1.5) return;
      request.progress=[...progress];
      busy=true;
      const result=await send(request);
      if(!current()) return;
      busy=false;
      if(result?.cursors) request.cursors=result.cursors;
      request.page++;
      scanProgress();
      const added=result?.added?.filter(c=>!progress.has(c.id));
      if(!added?.length){
        if(!request.prior.length && (result?.blocked || !result?.added)) reveal(false);
        misses++;
        retry=Date.now()+(result?.blocked?300000:Math.min(60000,4000*misses));
        return;
      }
      misses=0;
      request.prior.push(...added);
      observeCards();
      reveal(true);
      if(result.blocked) retry=Date.now()+300000;
      else send({...request,type:'warm',prior:[],subCards:[],channels:[]});
    }
    tick=setInterval(more,600);
    more();
  }
  const logged=new Set();
  document.addEventListener('timeupdate',e=>{
    if (!active || location.pathname!=='/watch' || e.target.tagName!=='VIDEO' ||
        e.target.currentTime<5 || e.target.closest('.ad-showing')) return;
    const id=new URL(location.href).searchParams.get('v');
    if(id && !logged.has(id)){
      logged.add(id);
      const title=document.querySelector('ytd-watch-metadata h1')?.textContent?.trim();
      send({type:'watch',id,title});
    }
  },true);
  window.addEventListener('yt-navigate-start',()=>{
    if(!active) return;
    leaving=true;
    rememberPosition();
    // Keep the clicked node and its neighbours mounted until the route changes.
    pauseHome();
    if(location.pathname==='/' && !document.querySelector('[data-ytw-grid]')) prepareHome();
  });
  window.addEventListener('yt-navigate-finish',()=>{
    if(active && location.pathname==='/' && root.dataset.ytwGeneration) return;
    start();
  });
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area!=='local') return;
    if(changes.extensionActive) active=changes.extensionActive.newValue!==false;
    if (changes.extensionActive || changes.autoInterest || changes.refreshAt) start();
  });
  active=false;
  chrome.storage.local.get('extensionActive').then(data=>{
    active=data.extensionActive!==false;
    start();
  });
})();
