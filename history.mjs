import './icons.mjs';
import {setupChart,formatTime} from './chart.mjs?v=3';
import {parseBridge} from './data.mjs?v=3';
import {connectPeer} from './peer.mjs';
import {validate} from './telemetry.mjs';
let remoteLive=false;
const $=q=>document.querySelector(q), $$=q=>Array.from(document.querySelectorAll(q));
const put=(id,v)=>$('#'+id).textContent=v;
let mode=0,minutes=0,source=null,busy=false,watch=false,record;
const draw=setupChart($('#chart'),$('#tooltip')), fmt=t=>formatTime(t,true), temp=n=>n==null?'—':n.toFixed(2)+' °C';
const pct=n=>n==null?'—':n.toFixed(2)+'%',avg=a=>a.length?a.reduce((a,b)=>a+b,0)/a.length:null;
const cell=(parent,values,bad=false)=>{const tr=parent.insertRow();tr.dataset.bad=bad;for(const v of values)tr.insertCell().textContent=v};
const status=p=>!p || p[4]==null || p[5]==null?'无反馈':p[5]===4?'测温超时 · 4':p[5]?'故障 '+p[5]:p[4]?'运行请求有效':'待机';
const num=(id,n,u)=>{$('#'+id).replaceChildren(n,Object.assign(document.createElement('small'),{textContent:' '+u}))};
function update(d){
 for(const e of $$('[data-minutes],[data-mode],#export'))e.disabled=false;
 record=d;const a=d.points,last=a.at(-1),v=a.filter(p=>p[2]!=null),b=v.at(-1),r=d.report;
 const fresh=(watch || remoteLive)&&Date.now()-last[0]<3500&&Date.now()>=last[0]-500;
 const stale=!b||last[0]-b[0]>3000||!fresh;
 const label=remoteLive?(fresh?'远程采集':'远程回看') : watch?(fresh?'实时采集':'更新中断'):'实测回看';
 num('metric-temp',last[1].toFixed(2),'°C');num('metric-count',a.length.toLocaleString(),'点');
 put('metric-temp-note',label+' / '+fmt(last[0]));put('metric-count-note',(r ? 'MChar CH'+d.channel : 'VIO 日志')+' · '+fmt(a[0][0])+' 起');
 put('temp-badge',label);$('#temp-badge').className='badge '+(fresh?'mint':'warm');
 put('board-target',temp(d.target));put('board-duty',pct(b?.[2]));put('board-deviation',temp(last[1]-d.target));
 put('control-status',(stale?'历史反馈 · ':'VIO · ')+status(b)+(b?' / '+fmt(b[0]):''));$('#control-status').dataset.bad=!!b?.[5];
 put('heat-feedback','构建 '+d.id+'　室温 '+temp(b?.[3])+'　'+(stale?'历史值不代表当前输出。':'板端反馈来自 Vivado。')+' 此页不控制加热。');
 put('origin',(r ? 'MChar × VIO' : 'VIO')+' · '+v.length+' / '+a.length+' 点有 PWM');
 put('sync',!r ? '仅统计成功传递的记录。缺样区间断线显示。' : '温度来自 CH'+d.channel+'，按实验配置以摄氏度解读。未匹配到 VIO 的 '+(a.length-v.length)+' 个点不估算占空比。');
 const {wns,whs,wpws}=r?.timing ?? {},slack=x=>x==null?'—':(x>=0?'+':'')+x.toFixed(3);
 num('metric-wns',slack(wns),'ns');num('wns',slack(wns),'ns');num('whs',slack(whs),'ns');
 put('metric-wns-note',r?.name ?? '暂无报告');$('#profile').replaceChildren(new Option(r?.name ?? '暂无报告'));
 const met=[wns,whs].every(n=>Number.isFinite(n)&&n>=0)&&(wpws==null||wpws>=0);
 put('timing-badge',!r?'未导入':met?'时序满足':'检查时序');$('#timing-badge').className='badge '+(met?'mint':'warm');
 $('#resources').replaceChildren();num('metric-lut','—','');put('metric-lut-note','等待实现报告');
 for(const k of ['lut','ff','bram','dsp']){
 const item=r?.usage[k];if(!item)continue;
 const rate=100*item.used/item.total,name=k.toUpperCase(),val=item.used.toLocaleString()+' / '+item.total.toLocaleString();
 if(k==='lut'){num('metric-lut',rate.toFixed(2),'%');put('metric-lut-note',val+' LUT')}
 const el=document.createElement('div');el.className='resource';el.innerHTML='<span></span><span class="rail"><i></i></span><span></span>';el.firstChild.textContent=name;el.querySelector('i').style.width=rate+'%';el.lastChild.textContent=val+' · '+pct(rate);$('#resources').append(el)
 }
 put('build-meta',r ? r.part+' / impl_1' : '仅有温度与状态记录');put('files',r ? r.name+' · '+r.date+' · '+r.files.join(' / ') : '请在首页连接 Vivado，或在此打开含报告的本机快照。');
 const hit=a.find(p=>p[1]>=d.target && p[4]===1 && p[5]===0),body=$('#segments');body.replaceChildren();
 for(const gap of [2,.5,.1]){
 const start=a.find(p=>p[1]>=d.target-gap && p[4]===1 && p[5]===0),end=hit??last;
 const segment=start?a.filter(p=>p[0]>start[0]&&p[0]<=end[0]):[],duties=segment.map(p=>p[2]).filter(Number.isFinite);
 cell(body,['最后 '+gap+' °C',start?fmt(start[0]):'未进入',start===a[0]?'起点不完整':hit&&start?((end[0]-start[0])/1000).toFixed(1)+' s':'未达标',pct(avg(duties)),segment.length?duties.length+' / '+segment.length:'—'])
 }
 const note=hit?[15,120,180].map(s=>{const w=a.filter(p=>p[0]>=hit[0]&&p[0]<=hit[0]+s*1000);if(last[0]<hit[0]+s*1000)return s+' s 窗口未满';const dy=w.map(p=>p[1]-d.target);return s+' s 过冲 '+temp(Math.max(0,...dy))+'，低于目标 '+temp(Math.max(0,-Math.min(...dy)))+(w.some((p,i)=>!p[4]||p[5]||(i && p[0]-w[i-1][0]>1500))?'（反馈缺失或停机）':'')}).join('　'):'当前记录没有可确认的首次达标点。';
 put('quality',note+' 计时按有效运行记录首次越过阈值计算，包含中断。平均 PWM 仅统计有读数的点。');
 let prev,events=[];for(const p of v){if(!prev||prev[5]!==p[5]||prev[4]!==p[4]||p[0]-prev[0]>3000)events.push([p,prev?(p[0]-prev[0])/1000:0]);prev=p}
 $('#events').replaceChildren();for(const [p,dt] of events.reverse())cell($('#events'),[fmt(p[0]),temp(p[1]),temp(p[3]),pct(p[2]),status(p)+(dt>3?' · 间隔 '+dt+' s':'')],!!p[5]);
 plot();
}
function visible(){let a=record.points;return minutes?a.filter(p=>p[0]>=a.at(-1)[0]-minutes*60000):a}
function plot(){
 const pts=[],arr=visible(),vals=[];
 for(const [t,c,u] of arr){
 if(pts.length&&t-pts.at(-1)[0]>1500)pts.push([t-1,null,null,null,null]);
 const y=mode===2?u:mode===1?c-record.target:c;
 pts.push([t,y,mode===2?null:mode===1?0:record.target,null,u]);if(y!=null)vals.push(y)
 }
 const format=mode===2?pct:temp;
 put('legend',['水温  ━   目标温度  ┄','实测 − 目标','占空比 · 空白为无回读'][mode]);
 put('temperature-summary',vals.length?'最低 '+format(vals.reduce((x,y)=>Math.min(x,y)))+'　最高 '+format(vals.reduce((x,y)=>Math.max(x,y)))+'　平均 '+format(avg(vals)):'无有效采样');
 draw(vals.length?pts:[],true,mode===1,mode===2);
}
for(const btn of $$('[data-mode],[data-minutes]'))btn.onclick=()=>{if(btn.dataset.mode!=null)mode=+btn.dataset.mode;else minutes=+btn.dataset.minutes;for(const n of btn.parentNode.children)n.setAttribute('aria-pressed',String(n===btn));plot()};
$('#export').onclick=()=>{
 const csv='timestamp_ms,temperature_c,target_c,delta_c,pwm_pct,ambient_c,run_request,fault_reason,build\r\n'+visible().map(([t,c,...v])=>[t,c,record.target,(c-record.target).toFixed(2),...v,record.id].join(',')).join('\r\n');
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download=record.id+'_temperature.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
};
$('#compare').onclick=()=>{$('#reports').open=true;$('#reports').scrollIntoView({block:'center'})};


function message(text, fail=false) {
  put('message',text);
  $('#message').dataset.error=fail;
  if (fail) put('control-status',text);
}
function reset() {
  watch=false; remoteLive=false; source=null;
  put('open-ports','监听本机文件');
}
async function readFile(file) {
  if(file.size>16*1024*1024) throw Error('请选取 16 MB 以内的单次实验记录。');
  const text=(await file.text()).replace(/^\uFEFF/,'');
  if (!file.name.toLowerCase().endsWith('.csv')) return validate(JSON.parse(text));
  const bridge=parseBridge(text);
  if (bridge) return validate(bridge);
  const [header,...rows]=text.trim().split(/\r?\n/);
  if(header!=='timestamp_ms,temperature_c,target_c,delta_c,pwm_pct,ambient_c,run_request,fault_reason,build' || !rows.length)
    throw Error('请打开 VIO 桥接 CSV 或本页导出的 CSV。普通温度 CSV 请在首页导入。');
  const fields=rows.map(row=>row.split(','));
  const id=fields[0][8],target=Number(fields[0][2]);
  const points=fields.map(row=>{
    if(row.length!==9 || row[8]!==id || !row[2] || +row[2]!==target || !row[0] || !row[1])
      throw Error('记录不完整，或存在多个目标。');
    return [+row[0],+row[1],...row.slice(4,8).map(v=>v===''?null:Number(v))];
  });
  return validate({id,target,points});
}
const peer=connectPeer({
  getRecord:()=>record,
  onRemote:d=>{reset();remoteLive=true;update(d);message('远程查看 · 最近 10 分钟，统计范围仅限收到的片段。')},
  onClose:()=>{if(remoteLive){reset();if(record)update(record);message('远程连接已断开，保留历史片段。')}}
});
for(const btn of $$('[data-open],#open-record')) btn.onclick=()=>$('#pick').click();
$('#pick').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';
  if(!file)return;
  try {
    const data=await readFile(file);
    peer.close();reset();update(data);message('已打开 '+file.name);
  } catch(err){message(err.message,true)}
};
async function poll(){
  if(busy||!watch)return;
  busy=true;
  const h=source;
  try {
    const d=await readFile(await h.getFile());
    if(h!==source)return;
    if(record&&(d.id!==record.id||d.target!==record.target||d.points[0][0]!==record.points[0][0])) {
      peer.close();reset();throw Error('检测到新实验，请重新选择文件。');
    }
    update(d);
    message('只读监听中 · '+fmt(Date.now()));
  } catch(err){
    if(h===source||!source){
      message('无法更新。'+err.message,true);put('temp-badge','更新中断');
      put('board-duty','—');put('metric-temp-note',record?'历史值 / '+fmt(record.points.at(-1)[0]):'等待采样');
      put('heat-feedback','当前状态未知。');
    }
  } finally {busy=false}
}
$('#open-ports').onclick=async()=>{
  if(watch){peer.close();reset();if(record)update(record);message('监听已暂停');return}
  try {
    if(!window.showOpenFilePicker)throw Error('请使用桌面版 Edge 或 Chrome，或点打开记录。');
    const [h]=await showOpenFilePicker({multiple:false,types:[{description:'实验记录',accept:{'application/json':['.json'],'text/csv':['.csv']}}]});
    const d=await readFile(await h.getFile());
    peer.close();reset();source=h;watch=true;update(d);
    put('open-ports','暂停监听');message('正在监听 '+h.name);
  } catch(err){if(err.name!=='AbortError')message(err.message,true)}
};
put('control-status','等待打开实验记录');
for(const e of $$('[data-minutes],[data-mode],#export'))e.disabled=true;
setInterval(poll,2000);
if(location.hash==='#remote')$('#pair').open=true;
