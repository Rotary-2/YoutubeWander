'use strict';
importScripts('vendor/reborn.js','engine.js','native.js');

const local = chrome.storage.local;
const session = chrome.storage.session;

const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
let lastRequest=0;
let serial=Promise.resolve();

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
  if (m.type!=='home') return;

  const history=autoInterest?m.history:[];
  const terms=topics(history);
  const key='lastHome:'+tabId;
  const previous=(await session.get(key))[key];
  const offset=previous?.generation===m.generation?previous.offset:(previous?.next||0);
  const page=offset+m.page;
  const interest=terms[page%terms.length];
  const anchor=history[page%history.length]?.id;
  const {pool,failures}=await fetchPool(interest,tabId,page,validId(anchor)?anchor:null,m.cursors);
  const settings=await local.get(['extensionActive','autoInterest','watched','seen']);
  if (settings.extensionActive===false || (settings.autoInterest!==false)!==autoInterest) return;
  const subCards=m.subCards.map(l=>card(l,'sub')).filter(Boolean);
  const lastIds=previous?.generation===m.generation?previous.lastIds:(previous?.ids||[]);
  const excluded=new Set([...m.progress,...history.map(x=>x.id),...lastIds]);
  const list=rank([...subCards,...pool].filter(c=>!excluded.has(c.id)),{
    ...settings,subscriptions:m.channels,prior:m.prior,limit:32,
    seed:crypto.getRandomValues(new Uint32Array(1))[0]
  });
  const [{result}={}]=await chrome.scripting.executeScript({
    target:{tabId},world:'MAIN',func:mountNative,args:[list.map(c=>c.model),m.generation]
  });
  if(!result) return;
  const added=list.filter(c=>result.ids.includes(c.id)).map(({id,channel,source})=>({id,channel,source}));
  const all=m.prior.concat(added);
  if(list.length && !added.length) failures.push('未能渲染原生卡片');
  const counts={};
  for(const c of all) counts[c.source]=(counts[c.source]||0)+1;
  await session.set({[key]:{generation:m.generation,offset,next:page+1,lastIds,ids:all.length?all.map(c=>c.id):lastIds},
    status:{rendered:all.length,counts,errors:failures,channels:m.channels.length,
    signals:history.length,topics:terms.length,page:m.page+1}});
  return {added,cursors:m.cursors,blocked:failures.some(e=>/HTTP (403|429)/.test(e))};
}
chrome.tabs.onRemoved.addListener(tabId=>session.remove('lastHome:'+tabId));
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if (!sender.tab || sender.origin!=='https://www.youtube.com') return;
  handle(m,sender.tab.id).then(result=>reply(result||{})).catch(async e=>{
    await session.set({status:{errors:[e.message]}});
    reply({});
  });
  return true;
});
