'use strict';
const sample = typeof require === 'function' ? require('./vendor/reborn.js').drawOrder : drawOrder;
const validId = s => /^[\w-]{11}$/.test(s || '');
const day = 86400000;

// Separate locale and topic, so a locale is not permanently tied to one subject.
const regions = [['HK','的'],['JP','の'],['US','the'],['KR','이'],['BR','de'],['DE','die'],['TW','是'],['ES','el']];
function plan(interest, now = Date.now(), page=0) {
  const hour = Math.floor(now / 3600000) + Math.floor(now / day) + page;
  const [gl, word] = regions[hour % regions.length];
  const [other, term] = regions[(hour + 3) % regions.length];
  const year=new Date(now).getUTCFullYear()-3-(page%15);
  const month=String(1+Math.floor(page/15)%12).padStart(2,'0');
  const variants=['',' music',' science',' art',' sports',' live',' travel',' documentary'];
  return [
    {source:'today', gl, query:word+variants[Math.floor(page/8)%variants.length], params:'CAMSAggC'},
    {source:'archive', gl:other, query:term+' after:'+year+'-'+month+'-01 before:'+(year+1)+'-01-01', params:'CAMSAhAB'},
    ...(interest ? [{source:'interest', gl:'HK', query:interest, params:'CAISAhAB'}] : [])
  ];
}

function sectionsOf(data) {
  return data.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents
    || (data.onResponseReceivedCommands||[]).flatMap(x=>x.appendContinuationItemsAction?.continuationItems||[]);
}
function nextToken(data) {
  return sectionsOf(data).find(s=>s.continuationItemRenderer)?.continuationItemRenderer
    ?.continuationEndpoint?.continuationCommand?.token;
}
// Inspect the original payload before the search-to-lockup adapter drops overlays.
function hasProgress(model){
  if(!model || typeof model!=='object') return false;
  for(const [name,value] of Object.entries(model)){
    if(!value) continue;
    if(/^(thumbnailOverlayResumePlaybackRenderer|thumbnailOverlayProgressBarViewModel|thumbnailProgressBarViewModel|progressBarViewModel|playbackProgressViewModel)$/i.test(name)) return true;
    if(/^(percentDurationWatched|percentWatched|resumeTimeSeconds)$/i.test(name) && Number(value)>0) return true;
    if(typeof value==='object' && hasProgress(value)) return true;
  }
  return false;
}
function searchCards(data,source) {
  const sections = sectionsOf(data);
  return sections.flatMap(s => s.itemSectionRenderer?.contents || []).flatMap(({videoRenderer:v}) => {
    if (!v || !validId(v.videoId) || v.videoId !== v.navigationEndpoint?.watchEndpoint?.videoId ||
        !v.lengthText || v.upcomingEventData || hasProgress(v)) return [];
    const text = t => t?.simpleText || t?.runs?.map(r=>r.text).join('') || '';
    const row = (...parts) => ({metadataParts:parts.filter(Boolean).map(content=>({text:{content}}))});
    const title=text(v.title);
    const badge={text:text(v.lengthText),badgeStyle:'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT'};
    const model={
      contentId:v.videoId, contentType:'LOCKUP_CONTENT_TYPE_VIDEO',
      contentImage:{thumbnailViewModel:{
        image:{sources:v.thumbnail?.thumbnails},
        overlays:[{thumbnailBottomOverlayViewModel:{badges:[{thumbnailBadgeViewModel:badge}]}}]
      }},
      metadata:{lockupMetadataViewModel:{
        title:{content:title}, image:v.avatar,
        metadata:{contentMetadataViewModel:{metadataRows:[
          row(text(v.ownerText)), row(text(v.shortViewCountText||v.viewCountText),text(v.publishedTimeText))
        ],delimiter:' • '}}
      }},
      rendererContext:{commandContext:{onTap:{innertubeCommand:v.navigationEndpoint}}}
    };
    const result=card(model,source);
    return result ? [result] : [];
  });
}

function card(l, source) {
  if (l?.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' || hasProgress(l)) return;
  const id = l.contentId;
  const tap = x => x?.rendererContext?.commandContext?.onTap?.innertubeCommand;
  const action = tap(l);
  const link = action?.commandMetadata?.webCommandMetadata?.url;
  const meta = l.metadata?.lockupMetadataViewModel;
  const title = meta?.title?.content?.trim();
  const channel = tap(meta?.image?.decoratedAvatarViewModel)?.browseEndpoint?.browseId;
  const image = l.contentImage?.thumbnailViewModel;
  const thumbs = image?.image?.sources;
  if (!validId(id) || !title || !channel || action?.watchEndpoint?.videoId !== id ||
      !link?.startsWith('/watch?') || new URLSearchParams(link.slice(7)).get('v') !== id ||
      !thumbs?.length || !thumbs.every(t => t.url?.includes('/'+id+'/')) ||
      /THUMBNAIL_OVERLAY_BADGE_STYLE_(LIVE|UPCOMING)|thumbnailOverlayProgressBarViewModel/.test(JSON.stringify(image))) return;
  const rows = meta.metadata?.contentMetadataViewModel?.metadataRows || [];
  const info = rows.flatMap(r => r.metadataParts || []).map(p => p.text?.content || '');
  return {id, title, channel, source, info, model:l};
}
function related(json, source) {
  const items = json.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results || [];
  return items.map(x => card(x.lockupViewModel,source)).filter(Boolean);
}
function recent(info) {
  return info.some(t => /^(?:(?:\d+\s*(?:秒|分钟|分鐘|小时|小時)|[12]\s*天)前|(?:\d+ (?:seconds?|minutes?|hours?)|[12] days?) ago)$/i.test(t));
}

// Character bigrams work across scripts without a downloaded model.
function features(s) {
  const a = Array.from(s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,''));
  return new Set(a.slice(1).map((c,i) => a[i]+c));
}
function similarity(a,b) {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n / Math.max(1,a.size+b.size-n);
}
function rank(pool, {seed, watched={}, seen={}, now=Date.now(), subscriptions=[], limit=40, prior=[]}) {
  const subs = new Set(subscriptions);
  const used = new Set(prior.map(c=>c.id));
  const unique = new Map();
  for (const c of pool) {
    if (used.has(c.id) || watched[c.id] || now-(seen[c.id] || 0)<day || unique.has(c.id)) continue;
    const sub = subs.has(c.channel) || c.source === 'sub';
    if (sub && (!recent(c.info) || c.source!=='sub')) continue;
    unique.set(c.id,{...c, source:sub?'sub':c.source, tokens:features(c.title)});
  }
  const left = sample([...unique.values()],seed,c=>c.id,()=>1);
  const out=[], counts=new Map(), channels=new Map();
  const recentChannels=prior.slice(-5).map(c=>c.channel);
  const lastSub=prior.findLastIndex(c=>c.source==='sub');
  while (left.length && out.length<limit) {
    let best=-1, high=-Infinity;
    for (const [i,c] of left.entries()) {
      const count=counts.get(c.source)||0;
      if (c.source==='related' && out.length < 7+10*count) continue;
      if (c.source==='sub' && prior.length+out.length < lastSub+20+20*count) continue;
      if ((channels.get(c.channel)||0)>=2 || recentChannels.includes(c.channel)) continue;
      const overlap=Math.max(0,...out.map(p=>similarity(c.tokens,p.tokens)));
      if (overlap>0.8) continue;
      const score=1/(1+count) - 0.75*overlap - 0.1*i/left.length;
      if (score>high) { high=score; best=i; }
    }
    if (best<0) break;
    const [pick]=left.splice(best,1);
    counts.set(pick.source,(counts.get(pick.source)||0)+1);
    channels.set(pick.channel,(channels.get(pick.channel)||0)+1);
    out.push(pick);
    recentChannels.push(pick.channel);
    if(recentChannels.length>5) recentChannels.shift();
  }
  return out;
}
if (typeof module !== 'undefined') module.exports={plan,searchCards,related,card,rank,recent};

// Only recurring title fragments may become search queries. Never send a full
// history entry, a user-supplied phrase or a list of watched IDs as a query.
function topics(entries){
  const segments=new Intl.Segmenter('zh',{granularity:'word'});
  const terms=new Map();
  const unique=new Map(entries.map(e=>[e.id,e.title]));
  for(const title of unique.values()){
    const words=[...segments.segment((title||'').normalize('NFKC').toLowerCase())]
      .filter(x=>x.isWordLike).map(x=>x.segment);
    const found=new Set();
    // Segmenters can split a three-character name into three single characters.
    for (const run of title?.match(/\p{Script=Han}+/gu)||[]) {
      if (run.length>=3 && run.length<=6 && !/^(演唱会|演唱會|完整版|官方版)$/.test(run)) found.add(run);
    }
    for(let i=0;i<words.length;i++){
      const word=words[i];
      if(!/^\p{L}{2,22}$/u.test(word) || /^(the|with|and|for|how|why|from|official|video|live|music|full|shorts|episode|最新|现场|完整版|视频|官方)$/.test(word)) continue;
      if(word.length>=4 || /\p{Script=Han}|\p{Script=Hangul}/u.test(word)) found.add(word);
      if(i && /^\p{L}{2,16}$/u.test(words[i-1])){
        const pair=words[i-1]+(/\p{Script=Han}/u.test(word)?'':' ')+word;
        if(title.toLowerCase().includes(pair)) found.add(pair);
      }
    }
    for(const t of found) terms.set(t,(terms.get(t)||0)+1);
  }
  const result=[];
  for(const [term,n] of [...terms].sort((a,b)=>b[1]-a[1] || b[0].length-a[0].length)){
    if(n>=2 && !result.some(t=>t.includes(term)||term.includes(t))) result.push(term);
  }
  return result.slice(0,12);
}
if(typeof module!=='undefined') Object.assign(module.exports,{topics,nextToken});
