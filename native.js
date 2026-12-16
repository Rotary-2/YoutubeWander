// This function runs in the page world. No extension credentials or storage are exposed.
async function mountNative(models,generation) {
  const root=document.documentElement;
  const current=()=>location.pathname==='/' && root.dataset.ytwGeneration===generation;
  if (!current()) return;
  const selector='ytd-browse[page-subtype="home"]:not([hidden]) ytd-rich-grid-renderer ytd-rich-item-renderer';
  const slots=()=>Array.from(document.querySelectorAll(selector)).filter(node=>
    node.data?.content?.lockupViewModel?.contentType==='LOCKUP_CONTENT_TYPE_VIDEO' &&
    !node.hasAttribute('data-ytw-id'));
  for(let i=0;current() && !slots().length && i<30;i++) await new Promise(r=>setTimeout(r,300));
  if (!current()) return;
  const originals=new Map();
  function restore(node) {
    const entry=originals.get(node);
    if (!entry) return;
    if (node.data===entry.replacement) node.data=entry.original;
    delete node.dataset.ytwId;
    originals.delete(node);
  }
  function cleanup() {
    observer.disconnect();
    for (const node of originals.keys()) restore(node);
    window.removeEventListener('yt-navigate-start',cleanup);
    window.removeEventListener('ytw-reset',cleanup);
  }
  const observer=new MutationObserver(()=>{ if(!current()) cleanup(); });
  observer.observe(root,{attributes:true,attributeFilter:['data-ytw-generation']});
  window.addEventListener('yt-navigate-start',cleanup);
  window.addEventListener('ytw-reset',cleanup);
  const targets=slots();
  const rendered=new Set();
  const links=node=>[...node.querySelectorAll('a[href*="/watch?"]')];
  const videoId=a=>new URL(a.href,location.href).searchParams.get('v');
  const normalize=t=>t.replace(/\s+/g,' ').trim();
  const valid=(node,model)=>{
    const anchors=links(node);
    const title=normalize(model.metadata.lockupMetadataViewModel.title.content);
    return anchors.length && anchors.every(a=>videoId(a)===model.contentId) &&
      anchors.some(a=>normalize(a.textContent)===title || normalize(a.title||'')===title);
  };
  // Only replace complete models. Never patch an href, thumbnail or title independently.
  const untouched=new Set(targets.slice(models.length).map(n=>n.data.content.lockupViewModel.contentId));
  for(const node of targets) {
    if(!current() || !models.length) break;
    const model=models.shift();
    if (untouched.has(model.contentId)) continue;
    const replacement={content:{lockupViewModel:model}};
    originals.set(node,{original:node.data,replacement});
    try {node.data=replacement;} catch {restore(node);}
  }
  await new Promise(r=>setTimeout(r,800));
  if(!current()) {cleanup();return;}
  for(const [node,{replacement}] of originals) {
    const model=replacement.content.lockupViewModel;
    if(node.data!==replacement || !valid(node,model)) {restore(node);continue;}
    node.dataset.ytwId=model.contentId;
    rendered.add(model.contentId);
  }
  if(!rendered.size) cleanup();
  return {rendered:rendered.size,slots:targets.length};
}
if(typeof module!=='undefined') module.exports=mountNative;
