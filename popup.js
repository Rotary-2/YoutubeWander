const get=id=>document.getElementById(id);
const {local,session}=chrome.storage;
async function display(){
  const {status:s}=await session.get('status');
  get('status').textContent=!get('enabled').checked?'已暂停，使用原生首页。':
    !s?'打开 YouTube 首页，首次加载约需十几秒。':
    ['最近一次 · 公共候选 '+(s.available||0)+' 条，已替换 '+(s.rendered||0)+' / '+(s.slots||0)+' 张。',
      s.channels?'识别订阅频道 '+s.channels+' 个。':'未识别到订阅频道。',
      ...(s.errors||[])].join(' ');
}
local.get(['extensionActive','interest']).then(data=>{
  get('enabled').checked=data.extensionActive!==false;
  get('interest').value=data.interest||'';
  display();
});
get('enabled').onchange=async()=>{
  await local.set({extensionActive:get('enabled').checked});
  display();
};
document.querySelector('form').onsubmit=async e=>{
  e.preventDefault();
  await session.remove('status');
  await local.set({interest:get('interest').value.trim(),refreshAt:Date.now()});
  get('note').textContent='已保存。相同主题在 30 分钟内使用缓存重新抽取。';
  display();
};
get('clear').onclick=async()=>{
  await session.clear();
  await local.remove(['watched','seen','anonymousVideos','diverseVideos']);
  get('note').textContent='已清空观看、曝光和候选缓存，保留主题与开关。';
  display();
};
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='session' && changes.status) display();
});
