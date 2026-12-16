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
      if (key==='channelRenderer' || key==='gridChannelRenderer') items.push(value.channelId);
      if (key==='lockupViewModel' && value.contentType==='LOCKUP_CONTENT_TYPE_VIDEO') items.push(value);
      return value;
    });
    return items;
  }
  function reset(){
    delete root.dataset.ytwGeneration;
    root.classList.remove('ytw-active');
    window.dispatchEvent(new Event('ytw-reset'));
    views.disconnect();
    stopShortsAutoNext();
  }
  async function start(){
    reset();
    if(!active) return;
    startShortsAutoNext();
    if(!isHome() || location.pathname!=='/') return;
    const generation=crypto.randomUUID();
    root.dataset.ytwGeneration=generation;
    const [channels,uploads]=await Promise.all(['channels','subscriptions'].map(name=>feed(name).catch(()=>[])));
    if(root.dataset.ytwGeneration!==generation) return;
    const progress=new Set();
    for(const bar of document.querySelectorAll('ytd-thumbnail-overlay-resume-playback-renderer,yt-thumbnail-overlay-progress-bar-view-model,.ytThumbnailOverlayProgressBarHost')) {
      const href=bar.closest('ytd-rich-item-renderer')?.querySelector('a[href*="/watch?"]')?.href;
      if (href) progress.add(new URL(href).searchParams.get('v'));
    }
    const subCards=uploads.filter(x=>x?.contentId);
    const ids=subCards.map(x=>x.metadata?.lockupMetadataViewModel?.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint?.browseId);
    const result=await send({type:'home',generation,progress:[...progress],
      channels:[...new Set([...channels,...ids].filter(x=>typeof x==='string'))],subCards});
    if(root.dataset.ytwGeneration!==generation || !result?.rendered) return;
    root.classList.add('ytw-active');
    document.querySelectorAll('[data-ytw-id]').forEach(n=>views.observe(n));
  }
  const logged=new Set();
  document.addEventListener('timeupdate',e=>{
    if (!active || location.pathname!=='/watch' || e.target.tagName!=='VIDEO' ||
        e.target.currentTime<5 || e.target.closest('.ad-showing')) return;
    const id=new URL(location.href).searchParams.get('v');
    if (id && !logged.has(id)) {logged.add(id);send({type:'watch',id});}
  },true);
  window.addEventListener('yt-navigate-start',reset);
  window.addEventListener('yt-navigate-finish',start);
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area!=='local') return;
    if(changes.extensionActive) active=changes.extensionActive.newValue!==false;
    if (changes.extensionActive || changes.interest || changes.refreshAt) start();
  });
  active=false;
  chrome.storage.local.get('extensionActive').then(data=>{
    active=data.extensionActive!==false;
    start();
  });
})();
