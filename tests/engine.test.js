const test=require('node:test');
const assert=require('node:assert/strict');
const {plan,searchCards,card,rank,recent}=require('../engine');
const id='aB123456789';
function video(){
  return {videoId:id,title:{runs:[{text:'Live 现场'}]},lengthText:{simpleText:'2:00'},
    thumbnail:{thumbnails:[{url:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg'}]},
    avatar:{decoratedAvatarViewModel:{rendererContext:{commandContext:{onTap:{
      innertubeCommand:{browseEndpoint:{browseId:'UCexample'}}}}}}},
    navigationEndpoint:{watchEndpoint:{videoId:id},commandMetadata:{webCommandMetadata:{url:'/watch?v='+id}}}};
}
function response(v){
  return {contents:{twoColumnSearchResultsRenderer:{primaryContents:{sectionListRenderer:{
    contents:[{itemSectionRenderer:{contents:[{videoRenderer:v},{adSlotRenderer:{}}]}}]}}}}};
}
test('low-view results retain identity and label without needing view statistics',()=>{
  const [item]=searchCards(response(video()),'interest');
  assert.equal(item.id,id);
  assert.equal(item.title,'Live 现场');
  assert.equal(card(item.model,'related').id,id);
});
test('reject conflicting endpoints, thumbnails, missing titles and scheduled videos',()=>{
  for(const change of [v=>v.navigationEndpoint.watchEndpoint.videoId='xxxxxxxxxxx',
    v=>v.navigationEndpoint.commandMetadata.webCommandMetadata.url='/watch?v=xxxxxxxxxxx',
    v=>v.thumbnail.thumbnails[0].url='https://i.ytimg.com/vi/xxxxxxxxxxx/a.jpg',
    v=>delete v.title,v=>v.upcomingEventData={}]){
    const v=video();change(v);
    assert.deepEqual(searchCards(response(v),'interest'),[]);
  }
});
const pool=Array.from({length:60},(_,i)=>({id:'v'+i,channel:'c'+i,title:'Film '+String(i*113),source:i%2?'today':'archive',info:[]}));
test('repeatable draw, no duplicate, watched or recently exposed IDs',()=>{
  const options={seed:41,watched:{v1:1},seen:{v2:Date.now()}};
  const draw=()=>rank(pool.concat(pool),options).map(x=>x.id);
  const ids=draw();
  assert.equal(ids.length,40);
  assert.deepEqual(draw(),ids);
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(!ids.includes('v1')&&!ids.includes('v2'));
});
test('subscriptions require recent uploads, one per 20, without filling gaps',()=>{
  const subs=pool.slice(0,10).map(p=>({...p,source:'sub',info:['2天前']}));
  assert.equal(recent(['3天前']),false);
  assert.equal(recent(['2小时前']),true);
  assert.deepEqual(rank(subs,{seed:1}),[]);
  const result=rank([...subs,...pool.slice(10)],{seed:3,subscriptions:['c10']});
  assert.equal(result.filter(p=>p.source==='sub').length,2);
  assert.ok(!result.some(p=>p.channel==='c10'));
  assert.ok(!rank([...subs.map(s=>({...s,info:['1年前']})),...pool.slice(10)],{seed:3}).some(c=>c.source==='sub'));
});
test('no channel dominates, related and near duplicates are capped',()=>{
  const more=pool.map((c,i)=>({...c,source:i<20?'related':'today',channel:i<10?'one':c.channel}));
  const result=rank(more,{seed:2});
  assert.ok(result.filter(c=>c.source==='related').length<=4);
  assert.ok(result.filter(c=>c.channel==='one').length<=2);
  assert.equal(rank(pool.map(c=>({...c,title:'完全一样的演唱会同一机位'})),{seed:3}).length,1);
});
test('rotates languages and only sends an explicit interest',()=>{
  assert.equal(plan('').length,2);
  assert.equal(plan('現場')[2].query,'現場');
  assert.equal(new Set(pool.slice(0,8).map((_,i)=>plan('',i*3600000)[0].gl)).size,8);
});
test('interest requires independent videos and retains split Chinese names',()=>{
  const {topics}=require('../engine');
  const first={id:1,title:'李宇春 演唱会'};
  assert.deepEqual(topics([first,first]),[]);
  assert.deepEqual(topics([first,{id:2,title:'李宇春 北京'}]),['李宇春']);
  assert.ok(topics([{id:3,title:'Taylor Swift London'},{id:4,title:'Taylor Swift Paris'}]).includes('taylor swift'));
});
test('new pages rotate queries, deduplicate IDs and enforce subscription spacing across pages',()=>{
  assert.notDeepEqual(plan('',0,0),plan('',0,1));
  assert.notDeepEqual(plan('',0,0),plan('',0,8));
  const subs=pool.slice(0,5).map(p=>({...p,source:'sub',info:['1 day ago']}));
  const prior=[];
  for(let i=0;i<5;i++){
    const batch=rank([...subs,...pool.slice(5)],{seed:i,limit:11,prior});
    assert.equal(batch.length,11);
    prior.push(...batch);
  }
  assert.equal(new Set(prior.map(x=>x.id)).size,55);
  assert.deepEqual(prior.flatMap((x,i)=>x.source==='sub'?[i]:[]),[19,39]);
});
test('reads search continuations with the same video identity checks',()=>{
  const {nextToken}=require('../engine');
  const continuationItems=[{itemSectionRenderer:{contents:[{videoRenderer:video()}]}},
    {continuationItemRenderer:{continuationEndpoint:{continuationCommand:{token:'next-page'}}}}];
  const data={onResponseReceivedCommands:[{appendContinuationItemsAction:{continuationItems}}]};
  assert.equal(nextToken(data),'next-page');
  assert.equal(searchCards(data,'interest')[0].id,id);
});
test('watched overlays are rejected before converting search and related cards',()=>{
  const v=video();
  v.thumbnailOverlays=[{thumbnailOverlayResumePlaybackRenderer:{percentDurationWatched:47}}];
  assert.deepEqual(searchCards(response(v),'interest'),[]);
  const [item]=searchCards(response(video()),'today');
  item.model.contentImage.thumbnailViewModel.overlays.push({thumbnailOverlayProgressBarViewModel:{progress:0.1}});
  assert.equal(card(item.model,'sub'),undefined);
});
