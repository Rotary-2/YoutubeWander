'use strict';
importScripts('vendor/reborn.js','engine.js','native.js');

const local = chrome.storage.local;
const session = chrome.storage.session;

const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
let lastRequest=0;
let serial=Promise.resolve();

// One history snapshot and one lookahead per tab. Session storage survives
// worker suspension, but is cleared when the browser session ends.
const inflight=new Map();
const ttl=15*60*1000;
async function pack(value){
  const stream=new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes=new Uint8Array(await new Response(stream).arrayBuffer());
  let raw='';
  for(let i=0;i<bytes.length;i+=32768) raw+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(raw);
}
async function unpack(encoded){
  if(!encoded) return;
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}
const cacheKeys=id=>['lastHome:','snapshot:','warm:','scroll:'].map(prefix=>prefix+id);
let epoch=0;
function invalidate(){
  epoch++;
  inflight.clear();
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local' && (changes.autoInterest || changes.extensionActive)){
    invalidate();
    session.clear();
  }
  if(area==='session' && changes.status && !changes.status.newValue) invalidate();
});

// Public WEB client only. No account cookies, visitor tokens or page-supplied URLs.
function request(tabId,endpoint, gl, payload) {
  const job=serial.then(async()=>{
    await pause(Math.max(0,lastRequest+3000-Date.now()));
    lastRequest=Date.now();
    const query=()=>chrome.tabs.sendMessage(tabId,{action:'publicQuery',endpoint,gl,payload},{frameId:0});
    let result=await query();
    if (result?.error==='Failed to fetch') {
      await pause(3500);
      lastRequest=Date.now();
      result=await query();
    }
    if(!result?.data) throw Error(result?.error||'页面已关闭');
    return result.data;
  });
  serial=job.catch(()=>{});
  return job;
}
async function fetchPool(interest,tabId,page,anchor,cursors) {
  const pool=[], failures=[];
  const jobs=plan(interest,Date.now(),page);
  for (const {gl,query,params,source} of jobs) {
    const key=JSON.stringify([source,gl,query,params]);
    const continuation=cursors[key];
    delete cursors[key];
    try {
      const data=await request(tabId,'search',gl,continuation?{continuation}:{query,params});
      const cards=searchCards(data,source);
      const next=nextToken(data);
      if(next && next!==continuation) cursors[key]=next;
      if (!cards.length) throw Error('无有效卡片');
      pool.push(...cards);
    } catch(e) {
      failures.push(source+' '+e.message);
      if (/HTTP (403|429)/.test(e.message)) break;
    }
  }
  if ((pool.length || anchor) && !failures.some(e=>/HTTP (403|429)/.test(e))) {
    const pick=pool[Math.floor(Math.random()*pool.length)];
    try {
      const gl=anchor?'HK':jobs.find(j=>j.source===pick.source).gl;
      pool.push(...related(await request(tabId,'next',gl,{videoId:anchor||pick.id}),anchor&&!interest?'interest':'related').slice(0,10));
    } catch(e) { failures.push('related '+e.message); }
  }
  return {pool,failures};
}
async function batchFor(tabId,page,m,history,preload){
  const key='warm:'+tabId;
  const token=epoch;
  const saved=(await session.get(key))[key];
  if(saved?.page===page && Date.now()-saved.time<ttl){
    return unpack(saved.data);
  }
  const pending=inflight.get(tabId);
  if(pending?.page===page) return pending.job;
  const job=(async()=>{
    const terms=topics(history);
    const interest=terms[page%terms.length];
    const anchor=history[page%history.length]?.id;
    const cursors={...m.cursors};
    const batch=await fetchPool(interest,tabId,page,validId(anchor)?anchor:null,cursors);
    batch.cursors=cursors;
    if(preload && (batch.pool.length || batch.failures.some(e=>/HTTP (403|429)/.test(e)))){
      const data=await pack(batch);
      if(token===epoch && inflight.get(tabId)?.job===job){
        await session.set({[key]:{page,time:Date.now(),data}}).catch(()=>{});
      }
    }
    return batch;
  })();
  inflight.set(tabId,{page,job});
  try {return await job;}
  finally {if(inflight.get(tabId)?.job===job) inflight.delete(tabId);}
}
async function render(tabId,models,generation){
  const [{result}={}]=await chrome.scripting.executeScript({
    target:{tabId},world:'MAIN',func:mountNative,args:[models,generation]
  });
  return result;
}
let writes=Promise.resolve();
function remember(key,ids) {
  writes=writes.catch(()=>{}).then(async()=>{
    const map=(await local.get(key))[key]||{};
    for (const id of ids.filter(validId)) map[id]=Date.now();
    await local.set({[key]:Object.fromEntries(Object.entries(map).sort((a,b)=>b[1]-a[1]).slice(0,3000))});
  });
  return writes;
}
async function handle(m,tabId) {
  const {extensionActive=true,autoInterest=true}=await local.get(['extensionActive','autoInterest']);
  if (!extensionActive) return;
  if (m.type==='conflict') return session.set({status:{conflict:true}});
  if (m.type==='watch') {
    await remember('watched',[m.id]);
    if(autoInterest && validId(m.id) && m.title){
      const {plays=[]}=await local.get('plays');
      await local.set({plays:[{id:m.id,title:m.title.slice(0,180)},...plays.filter(p=>p.id!==m.id)].slice(0,40)});
    }
    return;
  }
  if (m.type==='seen') return remember('seen',m.ids);
  if (m.type==='progress') return remember('watched',m.ids);
  if(m.type==='position'){
    return session.set({['scroll:'+tabId]:{generation:m.generation,y:m.y,ids:m.ids}});
  }
  if(!['home','warm','resume','context'].includes(m.type)) return;
  const key='lastHome:'+tabId;
  const snapshotKey='snapshot:'+tabId;
  const previous=(await session.get(key))[key];
  if(m.type==='context' || m.type==='resume'){
    if(!previous || previous.autoInterest!==autoInterest) return;
    const stored=await session.get([snapshotKey,'scroll:'+tabId]);
    const snapshot=await unpack(stored[snapshotKey]);
    if(!snapshot || snapshot.generation!==previous.generation) return;
    if(m.type==='context') return Date.now()-snapshot.time<ttl?{context:snapshot.context}:undefined;
    const pos=stored['scroll:'+tabId];
    if(pos?.generation!==previous.generation) return;
    const visible=new Set(pos.ids);
    const result=await render(tabId,snapshot.models.filter(model=>visible.has(model.contentId)),m.generation);
    if(!result?.ids.length) return;
    const valid=new Set(result.ids);
    await session.set({[key]:{...previous,generation:m.generation},
      [snapshotKey]:await pack({...snapshot,generation:m.generation})});
    return {y:pos.y,prior:snapshot.prior.filter(c=>valid.has(c.id)),context:snapshot.context,
      page:snapshot.page,cursors:snapshot.cursors};
  }
  const history=autoInterest?m.history:[];
  const terms=topics(history);
  const offset=previous?.generation===m.generation?previous.offset:(previous?.next||0);
  const page=offset+m.page;
  if(m.type==='warm'){
    if(previous?.generation===m.generation && previous.next===page) await batchFor(tabId,page,m,history,true);
    return;
  }
  const {pool,failures,cursors}=await batchFor(tabId,page,m,history,false);
  const settings=await local.get(['extensionActive','autoInterest','watched','seen']);
  if (settings.extensionActive===false || (settings.autoInterest!==false)!==autoInterest) return;
  const subCards=m.subCards.map(l=>card(l,'sub')).filter(Boolean);
  const lastIds=previous?.generation===m.generation?previous.lastIds:(previous?.ids||[]);
  const excluded=new Set([...m.progress,...history.map(x=>x.id),...lastIds]);
  const list=rank([...subCards,...pool].filter(c=>!excluded.has(c.id)),{
    ...settings,subscriptions:m.channels,prior:m.prior,limit:32,
    seed:crypto.getRandomValues(new Uint32Array(1))[0]
  });
  const result=await render(tabId,list.map(c=>c.model),m.generation);
  if(!result) return;
  const added=list.filter(c=>result.ids.includes(c.id)).map(({id,channel,source})=>({id,channel,source}));
  const all=m.prior.concat(added);
  if(list.length && !added.length) failures.push('未能渲染原生卡片');
  const counts={};
  for(const c of all) counts[c.source]=(counts[c.source]||0)+1;
  if(added.length){
    const old=m.prior.length?await unpack((await session.get(snapshotKey))[snapshotKey]):null;
    const models=(old?.models||[]).concat(list.filter(c=>result.ids.includes(c.id)).map(c=>c.model));
    const context={channels:m.channels,subCards:m.subCards,history};
    const data=await pack({generation:m.generation,models,prior:all,page:m.page+1,cursors,context,time:Date.now()});
    await session.set({[snapshotKey]:data}).catch(()=>session.remove(snapshotKey));
  }
  await session.remove('warm:'+tabId);
  await session.set({[key]:{generation:m.generation,autoInterest,offset,next:page+1,lastIds,ids:all.length?all.map(c=>c.id):lastIds},
    status:{rendered:all.length,counts,errors:failures,channels:m.channels.length,
    signals:history.length,topics:terms.length,page:m.page+1}});
  return {added,cursors,blocked:failures.some(e=>/HTTP (403|429)/.test(e))};
}
chrome.tabs.onRemoved.addListener(tabId=>{
  inflight.delete(tabId);
  session.remove(cacheKeys(tabId));
});
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if (!sender.tab || sender.origin!=='https://www.youtube.com') return;
  handle(m,sender.tab.id).then(result=>reply(result||{})).catch(async e=>{
    await session.set({status:{errors:[e.message]}});
    reply({});
  });
  return true;
});
