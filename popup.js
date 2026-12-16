const get=id=>document.getElementById(id);
const {local,session}=chrome.storage;
async function display(){
  const {status:s}=await session.get('status');
  const c=s?.counts||{};
  get('status').textContent=!get('enabled').checked?'已暂停，使用原生首页。':
    s?.conflict?'检测到 Reborn 正在接管首页。请在扩展管理中停用 Reborn，然后刷新 YouTube。':
    !s?'打开 YouTube 首页，首次加载约需十几秒。':
    ['最近首页 · 第 '+(s.page||0)+' 批，累计 '+(s.rendered||0)+' 张。',
      '热门 '+(c.today||0)+' · 旧作 '+(c.archive||0)+' · 兴趣 '+(c.interest||0)+' · 关联 '+(c.related||0)+' · 订阅 '+(c.sub||0)+'。',
      s.signals?'参考最近 '+s.signals+' 条观看记录。':'',
      s.channels?'识别订阅频道 '+s.channels+' 个。':'未识别到订阅频道。',
      ...(s.errors||[])].join(' ');
}
local.get(['extensionActive','autoInterest']).then(data=>{
  get('enabled').checked=data.extensionActive!==false;
  get('auto').checked=data.autoInterest!==false;
  display();
});
get('enabled').onchange=async()=>{
  await local.set({extensionActive:get('enabled').checked});
  display();
};
get('auto').onchange=async()=>{
  await local.set({autoInterest:get('auto').checked});
  if(!get('auto').checked) await local.remove('plays');
  display();
};
document.querySelector('form').onsubmit=async e=>{
  e.preventDefault();
  await local.set({refreshAt:Date.now()});
  get('note').textContent='正在切换到下一批推荐。';
};
get('clear').onclick=async()=>{
  await session.clear();
  await local.remove(['plays','interest','watched','seen','anonymousVideos','diverseVideos']);
  get('note').textContent='已清除插件记录。YouTube 账号历史不受影响。';
  display();
};
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='session' && changes.status){
    if(changes.status.newValue) get('note').textContent='';
    display();
  }
});
