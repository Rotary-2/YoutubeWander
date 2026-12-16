'use strict';
importScripts('vendor/reborn.js','engine.js','native.js');

const local = chrome.storage.local;
const session = chrome.storage.session;
const pending = new Map();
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
async function fetchPool(interest,tabId) {
  const pool=[], failures=[];
  const jobs=plan(interest);
  for (const {gl,query,params,source} of jobs) {
    try {
      const cards=searchCards(await request(tabId,'search',gl,{query,params}),source);
      if (!cards.length) throw Error('无有效卡片');
      pool.push(...cards);
    } catch(e) {
      failures.push(source+' '+e.message);
      if (/HTTP (403|429)/.test(e.message)) break;
    }
  }
  if (pool.length && !failures.length) {
    const pick=pool[Math.floor(Math.random()*pool.length)];
    try {
      const gl=jobs.find(j=>j.source===pick.source).gl;
      pool.push(...related(await request(tabId,'next',gl,{videoId:pick.id}),'related').slice(0,8));
    } catch(e) { failures.push('related '+e.message); }
  }
  const batch={interest,pool,failures,time:Date.now()};
  await session.set({batch});
  return batch;
}
async function candidates(interest,tabId) {
  const {batch}=await session.get('batch');
  if (batch?.interest===interest && Date.now()-batch.time<(batch.pool.length?1800000:120000)) return batch;
  if (!pending.has(interest)) pending.set(interest,fetchPool(interest,tabId).finally(()=>pending.delete(interest)));
  return pending.get(interest);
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
  const {extensionActive=true,interest=''}=await local.get(['extensionActive','interest']);
  if (!extensionActive) return;
  if (m.type==='watch') return remember('watched',[m.id]);
  if (m.type==='seen') return remember('seen',m.ids);
  if (m.type!=='home') return;
  const batch=await candidates(interest,tabId);
  const settings=await local.get(['extensionActive','interest','watched','seen']);
  if (settings.extensionActive===false || (settings.interest||'')!==interest) return;
  const subCards=m.subCards.map(l=>card(l,'sub')).filter(Boolean);
  const excluded=new Set(m.progress);
  const pool=[...subCards,...batch.pool].filter(c=>!excluded.has(c.id));
  const list=rank(pool,{...settings,subscriptions:m.channels,seed:crypto.getRandomValues(new Uint32Array(1))[0]});
  const [{result}={}]=await chrome.scripting.executeScript({
    target:{tabId},world:'MAIN',func:mountNative,args:[list.map(c=>c.model),m.generation]
  });
  if (result) await session.set({status:{...result,available:batch.pool.length,errors:batch.failures,channels:m.channels.length,time:batch.time}});
  return result;
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if (!sender.tab || sender.origin!=='https://www.youtube.com') return;
  handle(m,sender.tab.id).then(result=>reply(result||{})).catch(async e=>{
    await session.set({status:{errors:[e.message]}});
    reply({});
  });
  return true;
});
