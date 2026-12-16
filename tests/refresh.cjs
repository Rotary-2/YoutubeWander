/* Run with Playwright installed: node tests/refresh.cjs. All page requests are intercepted. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const dir=path.resolve(__dirname,'..');
const html=`<!doctype html><style>ytd-rich-item-renderer{display:block;height:360px;width:100%}</style>
<ytd-browse page-subtype="home"><ytd-rich-grid-renderer><div id="contents">
<ytd-rich-item-renderer id="old"><a href="/watch?v=x0000000000">Old</a></ytd-rich-item-renderer>
</div></ytd-rich-grid-renderer></ytd-browse>
<script>
customElements.define('ytd-rich-item-renderer',class extends HTMLElement {
  set data(value){
    const m=value.content.lockupViewModel;
    const a=document.createElement('a');
    a.href='/watch?v='+m.contentId;
    a.textContent=m.metadata.lockupMetadataViewModel.title.content;
    this.replaceChildren(a);
  }
});
window.flashes=0;
function sample(){
 const old=document.querySelector('#old');
 if(old.offsetWidth && getComputedStyle(old).visibility==='visible') window.flashes++;
 requestAnimationFrame(sample);
}
requestAnimationFrame(sample);
</script>`;
function video(n){
  const videoId='x'+String(n).padStart(10,'0');
  return {videoRenderer:{videoId,title:{simpleText:'Title '+(n*347)},lengthText:{simpleText:'10:00'},
    thumbnail:{thumbnails:[{url:'https://i.ytimg.com/vi/'+videoId+'/hqdefault.jpg'}]},
    avatar:{decoratedAvatarViewModel:{rendererContext:{commandContext:{onTap:{
      innertubeCommand:{browseEndpoint:{browseId:'UC'+n}}}}}}},
    navigationEndpoint:{watchEndpoint:{videoId},commandMetadata:{webCommandMetadata:{url:'/watch?v='+videoId}}}}};
}
(async()=>{
 const ctx=await chromium.launchPersistentContext('',{channel:'msedge',headless:true,
   args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
 try{
   const p=await ctx.newPage();
   let searches=0;
   await p.route('**/*',route=>{
     const url=new URL(route.request().url());
     if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:html});
     if(url.pathname.endsWith('/search')){
       searches++;
       const contents=Array.from({length:64},(_,i)=>video(i+1));
       return route.fulfill({json:{contents:{twoColumnSearchResultsRenderer:{primaryContents:{
         sectionListRenderer:{contents:[{itemSectionRenderer:{contents}}]}}}}}});
     }
     return route.fulfill({json:{}});
   });
   const cards=p.locator('[data-ytw-id]');
   const read=()=>cards.evaluateAll(a=>a.map(n=>n.dataset.ytwId));
   await p.goto('https://www.youtube.com/');
   await cards.first().waitFor();
   const first=await read();
   assert.ok(first.length>=20);
   await cards.first().evaluate(n=>n.append(document.createElement('yt-thumbnail-overlay-progress-bar-view-model')));
   await p.waitForFunction(id=>!document.querySelector('[data-ytw-id="'+id+'"]'),first[0]);
   await p.evaluate(()=>window.scrollTo(0,2800));
   assert.ok(await p.evaluate(()=>scrollY>1000));
   assert.equal(await p.evaluate(()=>window.flashes),0);
   const before=await read();
   const y=await p.evaluate(()=>scrollY);
   await p.evaluate(()=>{
     const a=document.querySelector('[data-ytw-id] a');
     a.addEventListener('click',e=>e.preventDefault());
     a.click();
     window.dispatchEvent(new Event('yt-navigate-start'));
   });
   await p.waitForTimeout(100);
   assert.deepEqual(await read(),before);
   assert.deepEqual(await p.evaluate(()=>[scrollY,window.flashes]),[y,0]);
   await p.evaluate(()=>{
     document.querySelector('ytd-browse').hidden=true;
     history.pushState({},'', '/watch?v=x0000000001');
     window.dispatchEvent(new Event('yt-navigate-finish'));
     window.scrollTo(0,0);
   });
   await p.waitForFunction(()=>!document.querySelector('[data-ytw-grid]'));
   const backAt=Date.now();
   await p.evaluate(()=>{
     window.addEventListener('popstate',()=>{
       window.dispatchEvent(new Event('yt-navigate-start'));
       document.querySelector('ytd-browse').hidden=false;
       window.dispatchEvent(new Event('yt-navigate-finish'));
     },{once:true});
     history.back();
   });
   await cards.first().waitFor({timeout:3500});
   await p.waitForFunction(pos=>scrollY===pos,y,{timeout:2000});
   assert.deepEqual(await read(),before);
   console.log('Back restored order and scroll in', Date.now()-backAt,'ms');
   const worker=ctx.serviceWorkers()[0];
   for(let i=0;i<80;i++){
     if(await worker.evaluate(async()=>Object.keys(await chrome.storage.session.get(null)).some(k=>k.startsWith('warm:')))) break;
     await p.waitForTimeout(250);
   }
   const priorSearches=searches;
   const refreshAt=Date.now();
   await p.reload();
   await cards.first().waitFor({timeout:3500});
   console.log('Warm refresh in',Date.now()-refreshAt,'ms');
   assert.equal(searches,priorSearches);
   const final=await read();
   assert.ok(final.length);
   assert.ok(final.every(id=>!first.includes(id)));
   assert.deepEqual(await p.evaluate(()=>[scrollY,window.flashes]),[0,0]);
   console.log('PASS: late progress removed, no native flash, scroll reset, no repeated IDs', first.length,final.length);
 } finally {await ctx.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
