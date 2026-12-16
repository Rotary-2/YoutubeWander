// Runs in the page world. Use YouTube's own card elements and grid sizing.
async function mountNative(models,generation) {
  const current=()=>location.pathname==='/' && document.documentElement.dataset.ytwGeneration===generation;
  const selector='ytd-browse[page-subtype="home"]:not([hidden]) ytd-rich-grid-renderer #contents > ytd-rich-item-renderer:not([data-ytw-batch])';
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  for(let i=0;current() && !document.querySelector(selector) && i<30;i++) await wait(300);
  if(!current()) return;
  const template=document.querySelector(selector);
  if(!template) return {ids:[]};
  // YouTube reconciles and removes unrecognised children of #contents.
  // Keep our native cards in a sibling outside that managed child list.
  const original=template.parentElement;
  let grid=original.parentElement.querySelector(':scope > [data-ytw-grid]');
  if(!grid){
    grid=document.createElement('div');
    grid.dataset.ytwContainer=generation;
    original.before(grid);
  }
  const pending=[];
  const normalize=t=>t.replace(/\s+/g,' ').trim();
  function valid(node,model){
    const links=[...node.querySelectorAll('a[href*="/watch?"]')];
    const title=normalize(model.metadata.lockupMetadataViewModel.title.content);
    return links.length && links.every(a=>new URL(a.href,location.href).searchParams.get('v')===model.contentId)
      && links.some(a=>normalize(a.textContent)===title || normalize(a.title||'')===title);
  }
  for(const model of models){
    const node=document.createElement('ytd-rich-item-renderer');
    node.dataset.ytwBatch=generation;
    node.className=template.className;
    node.setAttribute('rendered-from-rich-grid','');
    const data={content:{lockupViewModel:model}};
    try {
      node.data=data;
      grid.append(node);
      node.data=structuredClone(data);
      pending.push({node,model});
    } catch {node.remove();}
  }
  for(let i=0;i<10 && current() && pending.some(p=>!valid(p.node,p.model));i++) await wait(150);
  const ids=[];
  for(const {node,model} of pending){
    if(!current() || !node.isConnected || !valid(node,model)){node.remove();continue;}
    node.dataset.ytwId=model.contentId;
    ids.push(model.contentId);
  }
  if(!current()) return;
  if(ids.length) grid.dataset.ytwGrid=generation;
  else if(!grid.dataset.ytwGrid) grid.remove();
  return {ids};
}
if(typeof module!=='undefined') module.exports=mountNative;
