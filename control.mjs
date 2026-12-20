import {connectPeer} from './peer.mjs?v=wc1';
import {setupChart,formatTime} from './chart.mjs';
const $=id=>document.getElementById(id);
const message=t=>{$('msg').textContent=t};
if(window.top!==window.self){document.body.replaceChildren();throw Error('请单独打开控制台')}
const chart=setupChart($('plot'),$('tip'));
const number=(n,l,h)=>Number.isInteger(n)&&n>=l&&n<=h;
const temp=n=>(n/100).toFixed(2)+' ℃';
const goal=()=>{const n=$('goal').valueAsNumber*100;return Math.abs(n-Math.round(n))<1e-7 && number(Math.round(n),4000,8800)?Math.round(n):0};
const keys=['version','build','stamp','water','sequence','ticket','armed','run','enable','fault','duty_before','target','maxgoal','ambient'];
function valid(s){
 return s?.version===1&&s.build==='AACCB089'&&s.maxgoal===8800&&number(s.water,-32768,32767)&&
 number(s.sequence,1,65535)&&number(s.stamp,1e12,9999999999999)&&number(s.ticket,0,65535)&&
 number(s.target,4000,8800)&&number(s.duty_before,0,10000)&&number(s.fault,0,15)&&
 [s.run,s.armed,s.enable].every(v=>v===0||v===1)&&!(s.armed&&s.run)&&
 (!(s.armed||s.run)||s.ticket>0)&&(s.ambient===null||number(s.ambient,-32768,32767));
}
let dir,board,role='',pairGoal=0,grant=0,owner=null,pending=false,stopping=false;
let points=[],plotDuty=false,queue=Promise.resolve(),polling=false,failed=false,leaseLock;
let challenge='',consumed=false,receivedAt=0;
// Allow transport jitter between responses, never reissue an old sample.
const replyGap=2700;
const fresh=()=>board&&Date.now()-board.stamp>=-200&&Date.now()-board.stamp<1900&&performance.now()-receivedAt<1900&&!failed;
// LINK5 distinguishes the time of measurement from the time of VIO acknowledgement.
// Only acknowledge one late, newly verified local hold. The bridge consumes it
// once with a NEW measurement, never as permission to reuse the delayed sample.
let delayed=null,health=[];
let observer=null;
let holdTrace=null,pollAgain=false,snapshotRetries=0;
function explainMiss(previous,current){
 if(!previous||current.decision!=='missing_reply'||!dir)return '';
 if(current.sequence!==previous.sequence%65535+1)return '网页从第 '+previous.sequence+' 帧跳到第 '+current.sequence+' 帧。';
 const t=holdTrace;
 if(!t||t.stamp!==previous.stamp)return '第 '+previous.sequence+' 帧未进入回执写入。';
 return '第 '+previous.sequence+' 帧，网页读到状态用时 '+t.read+' ms，'+
   (t.done===null?'停机回读时进度为「'+t.phase+'」。':'文件在发布后 '+t.done+' ms 完成写入。');
}
const canHide=()=>!!(owner?.background&&observer&&dir&&!owner.remote&&!role&&!pending&&!stopping&&!failed&&board?.link===5&&board.run&&!board.fault);
const visibleOrLocal=()=>!document.hidden||canHide();
$('background').checked=false;
function recentAck(s){
 const now=Date.now();
 return s.link===5&&Number.isSafeInteger(s.published)&&Number.isSafeInteger(s.sentAt)&&
   s.sentAt>=s.stamp&&s.sentAt-s.stamp<=2000&&s.published>=s.sentAt&&
   now>=s.published&&now-s.published<420&&now-s.stamp<replyGap;
}
function localAck(s,prev){
 return dir&&prev&&owner&&!pending&&!owner.remote&&visibleOrLocal()&&!stopping&&!failed&&
   prev!==delayed&&prev.run&&s.run&&!prev.fault&&!s.fault&&s.decision==='hold'&&
   prev.session===s.session&&prev.ticket===s.ticket&&owner.ticket===s.ticket&&
   prev.target===s.target&&owner.goal===s.target&&s.sequence===prev.sequence%65535+1&&
   s.water>=0&&s.water<s.target+500&&s.stamp-prev.stamp<=2000&&recentAck(s);
}
const idle=()=>fresh()&&!board.fault&&!board.run&&!board.enable&&!board.duty_before&&!owner&&!pending&&!stopping;
const possible=g=>idle()&&board.water>=0&&g>board.water&&g<=8800;
function draw(){
 chart(points.map(([ms,w,t,d])=>[ms,plotDuty?d:w,plotDuty?null:t,null]),true,false,plotDuty);
}
$('mode').onclick=()=>{plotDuty=!plotDuty;$('mode').textContent=plotDuty?'查看水温':'查看 PWM';draw()};
function render(){
 const b=board,live=fresh(),g=goal(),remote=role==='remote';
 $('link').disabled=!!dir||peer.busy()||!!leaseLock;
 $('answer').disabled=!!dir||!!leaseLock;
 $('offer').disabled=!dir||!idle()||peer.busy();
 $('goal').disabled=!!(owner||grant||stopping||b?.run||pending);
 $('background').disabled=!dir||!observer||!!role||peer.busy()||!!(owner||grant||stopping||b?.run||pending)||b?.link!==5;
 $('background-note').textContent=owner?.background?
   (pending?'等待板端确认后再切换标签页。':'本轮已允许后台运行。请保持现场看护，勿关闭、刷新或休眠。'):
   role||peer.busy()?'远程配对期间两端须保持前台。':
   dir&&(!observer||b?.link!==5)?'后台运行需 LINK5 和支持文件监听的桌面浏览器，请保持前台。':
   '启动前勾选，确认运行后再切换。页面关闭、冻结或通信超时会停止续发。';
 $('start').textContent=remote&&!grant?'提议目标':remote?'远程启动':'启动加热';
 $('start').disabled=!possible(g)||(!remote&&(!b?.armed||!!grant))||(remote&&!!grant&&(g!==grant||!b.armed));
 $('stop').disabled=!(owner||grant||b?.armed||b?.run||b?.enable||pending);
 $('grant').hidden=role!=='host'||!pairGoal;
 $('grant').textContent=pairGoal?'批准本轮远程目标 '+temp(pairGoal):'等待提议';
 $('grant').disabled=!possible(pairGoal)||!b?.armed||!!grant;
 $('proposal').textContent=grant?'本次远程授权 · '+temp(grant):pairGoal?'远程提议 · '+temp(pairGoal)+'，需现场按 RUN 并批准。':'';
 $('limit').textContent=g?'本轮过温截止 '+temp(g+500)+' · 启动后锁定':'请输入目标，步进 0.01 ℃。';
 if(!b)return;
 $('fresh').textContent=(live?'板端回读':failed?'需要重新连接':performance.now()-receivedAt<replyGap?'等待新样本 · 输出未知':'测温中断 · 仍在监听，输出未知')+' / '+formatTime(b.stamp,true)+' · '+Math.max(0,(Date.now()-b.stamp)/1000).toFixed(1)+' s';
 $('water').textContent=live?temp(b.water):'—';
 $('target').textContent=live&&b.run?temp(b.target):'—';
 $('gap').textContent=live&&b.run?temp(b.water-b.target):'—';
 $('pwm').textContent=live?(b.duty_before/100).toFixed(2)+'%':'—';
 $('state').textContent=!live?'状态未知':b.fault?'故障 '+b.fault:stopping?'等待停机':b.run?'运行中':pending?'等待回读':b.armed?'已授权':b.enable||b.duty_before?'等待归零':'已停机';
 $('info').textContent=b.build+(b.link===5?' · LINK5 · 第 '+b.sequence+' 帧 · 采样至回读 '+(b.published-b.stamp)+' ms':'')+' · 室温 '+(b.ambient==null?'无读数':temp(b.ambient))+' · '+points.length+' 点 · '+(live?'使能 '+b.enable:'仅显示历史曲线');
 if(dir&&health.length){
   const worst=Math.max(...health.map(h=>h.ms));
   const gaps=health.filter(h=>h.gap).length;
   $('info').textContent+=' · 近 '+health.length+' 帧最大间隔 '+(worst/1000).toFixed(2)+' s · 跳帧 '+gaps+' 次';
   $('info').textContent+=' · 文件重读 '+snapshotRetries+' 次';
 }
}
$('goal').oninput=()=>{if(role==='remote'&&!grant)pairGoal=0;render()};
function invalidate(){
 $('background').checked=false;
 owner=null;pending=false;grant=0;pairGoal=0;challenge='';consumed=true;
}
function write(op,g){
 const b=board;
 if(!dir||!b||!b.ticket)return;
 const trace=op===2&&Number.isSafeInteger(b.published)?
   (holdTrace={stamp:b.stamp,read:Date.now()-b.published,phase:'等待写入',done:null}):null;
 queue=queue.then(async()=>{
   const ok=()=>board===b&&!failed&&(op===3||(!document.hidden||op===2&&canHide())&&owner&&owner.ticket===b.ticket&&owner.goal===g&&
     (fresh()||(op===2&&delayed===b&&!owner.remote&&recentAck(b))));
   if(!ok()){if(trace)trace.phase='已失效';return}
   if(trace)trace.phase='打开回执文件';
   const h=await dir.getFileHandle('request.txt',{create:true});
   if(h.name!=='request.txt')throw Error();
   if(trace)trace.phase='创建写入流';
   const w=await h.createWritable();
   try{
     if(trace)trace.phase='写入中';
     await w.write(['W1',b.session,b.build,b.stamp,op,b.ticket,g].join(' '));
     if(ok()){
       if(trace)trace.phase='提交文件';
       await w.close();
       if(trace)trace.done=Date.now()-b.published;
     }else{if(trace)trace.phase='已取消';await w.abort()}
   }catch(e){await w.abort().catch(()=>{});throw e}
 }).catch(()=>{failed=true;invalidate();message('写入失败，已停止续发。请现场确认输出并重新连接。');render()});
}
function stop(reason){
 const g=owner?.goal||board?.target;
 if(role==='remote'&&board)peer.transmit({op:'stop'});
 invalidate();stopping=true;
 if(dir&&board)write(3,g);
 message(reason);render();
}
$('stop').onclick=()=>stop('已请求停止，等待板端回读。紧急情况请现场断电。');
function begin(g,remote){
 if(!possible(g)||!board.armed||document.hidden||remote&&grant!==g)return;
 const background=!!(!remote&&!role&&!peer.busy()&&observer&&board.link===5&&$('background').checked);
 owner={goal:g,ticket:board.ticket,remote,background};pending=true;grant=0;pairGoal=0;
 write(1,g);message('请求启动 '+temp(g)+'，等待板端确认。');render();
}
$('start').onclick=()=>{
 const g=goal();
 if($('start').disabled||!possible(g))return;
 if(role==='remote'){
   if(!grant){pairGoal=g;peer.transmit({op:'propose',goal:g});message('已提议 '+temp(g)+'，等待现场授权。');return}
   if(grant!==g||!challenge||!board.armed)return;
   owner={goal:g,ticket:board.ticket,remote:true};pending=true;
   peer.transmit({op:'start',goal:g,challenge});message('已申请启动，等待板端确认。');render();
 }else begin(g,false);
};
$('grant').onclick=async()=>{
 if(role!=='host'||$('grant').disabled||!board.armed||!possible(pairGoal))return;
 const chosen=pairGoal, ticket=board.ticket;
 if(!confirm('仅批准本轮远程启动，目标 '+temp(pairGoal)+'，截止 '+temp(pairGoal+500)+'。现场确认后继续。'))return;
 await poll();
 if(role!=='host'||chosen!==pairGoal||!possible(pairGoal)||!board.armed||ticket!==board.ticket||owner){message('确认期间采样已更新，请核对后重新批准。');return}
 grant=pairGoal;$('goal').value=(grant/100).toFixed(2);message('已批准 '+temp(grant)+'。等待对方启动，按停止可取消。');render();
};
function broadcast(){
 if(role!=='host'||!fresh())return;
 challenge=crypto.randomUUID();consumed=false;
 const status=Object.fromEntries(keys.map(k=>[k,board[k]]));
 peer.transmit({op:'status',status,grant,challenge});
}
let expired=false;
function expireRun(){
 if(owner||grant||pairGoal){
   invalidate();expired=true;
   message('反馈中断，停止续发。请现场核对输出。');
 }
}
function update(s){
 if(board&&s.stamp<=board.stamp) return;
 if(board&&performance.now()-receivedAt>=replyGap)expireRun();
 const old=board,now=performance.now();
 if(dir&&old){
   health.push({ms:now-receivedAt,gap:s.sequence!==old.sequence%65535+1||s.stamp-old.stamp>1500});
   if(health.length>30)health.shift();
 }
 board=s;receivedAt=now;
 const wasDelayed=!!delayed;
 delayed=!fresh()&&localAck(s,old)?s:null;
 if(!fresh()&&!delayed)expireRun();
 if(expired&&fresh()&&!s.run&&!s.enable&&!s.duty_before&&!s.fault){
   expired=false;message('反馈已恢复，板端已停机。请重新按 PL_KEY2 授权，不会自动重启。');
 }
 if((!fresh()&&!delayed)||(old&&old.ticket!==s.ticket&&(!s.armed||owner||grant))||s.fault||!visibleOrLocal()){
   invalidate();
 }
 if(!s.armed)grant=0;
 if(stopping&&!s.run&&!s.enable&&!s.duty_before&&!s.armed){
   stopping=false;message('板端已确认停机，输出为零。');
 }
 if(owner){
   if(!s.run||owner.goal!==s.target||s.ticket!==owner.ticket){
     const why=({missing_reply:'未及时收到网页回执',feedback_timeout:'回读间隔超限',explicit_stop:'收到停机请求',wrong_session:'会话不符',hold_blocked:'运行状态变化',start_blocked:'启动时样本已过期或现场授权失效',file_error:'未读到命令文件'})[s.decision]||'板端未确认运行';
     if(role==='remote')peer.transmit({op:'stop'});
     invalidate();stopping=!!(s.run||s.enable||s.duty_before||s.armed);
     if(stopping&&dir)write(3,s.target);
     message(why+'，已停止续发。'+explainMiss(old,s)+'请确认现场输出，不会自动重启。');
   }else{
     if(delayed)message('本帧回读延迟，等待下一个新测量值。输出请以现场为准。');
     else if(pending||wasDelayed)message('板端已确认 '+temp(s.target)+'。要更换目标，请先停机。');
     pending=false;
     if(role==='remote')peer.transmit({op:'hold',goal:owner.goal,challenge});
     else if(!owner.remote)write(2,owner.goal);
   }
 }else if(stopping&&dir&&(s.run||s.armed))write(3,s.target);
 if(s.fault)message(s.fault===4?'测温超时锁存。先确认停机及测温恢复，再现场按 PL_RST。':'故障码 '+s.fault+'。请现场排查并确认停机，网页不能清除故障。');
 if(!s.fault&&s.armed&&!old?.armed)message('板上 RUN 已授权，请核对目标。');
 points.push([s.stamp,s.water/100,s.run?s.target/100:null,s.duty_before/100]);if(points.length>1800)points.shift();
 broadcast();if(!document.hidden){render();requestAnimationFrame(draw)}
}
const peer=connectPeer({
 control:{
   before(host){
     if(host?!dir||!idle():!!dir||!!leaseLock)throw Error('实验台须先连接板卡并停机，远程端无需选择文件。');
   },
   ready(host){
     $('background').checked=false;
     role=host?'host':'remote';message('双方已确认。远程提议目标后，请现场按 RUN 并批准本次目标。');
     broadcast();render();
   },
   receive(m,host){
     if(!m||typeof m!=='object')throw Error();
     if(!host){
       if(m.op!=='status'||!valid(m.status)||typeof m.challenge!=='string'||m.challenge.length!==36||
         !(m.grant===0||number(m.grant,4000,8800))||m.status.stamp<=board?.stamp)throw Error();
       challenge=m.challenge;
       grant=m.grant;
       if(grant&&grant!==goal()){stop('授权目标不符，已取消。');return}
       update(m.status);return;
     }
     if(m.op==='stop'){stop('远程请求停机，等待板端回读。');return}
     if(!number(m.goal,4000,8800))throw Error();
     if(m.op==='propose'){
       if(!grant&&possible(m.goal)&&pairGoal!==m.goal){pairGoal=m.goal;render()}
       return;
     }
     if(!['start','hold'].includes(m.op))throw Error();
     if(!challenge||m.challenge!==challenge||consumed||!fresh()||document.hidden)return;
     consumed=true;
     if(m.op==='start'&&grant===m.goal)begin(m.goal,true);
     if(m.op==='hold'&&owner?.remote&&!pending&&board.run&&owner.goal===m.goal)write(2,m.goal);
   }
 },
 onClose(){
   if(dir&&(owner?.remote||grant))stop('配对已断开，停止续发。请现场核对停机。');
   if(!dir){
      invalidate();stopping=false;board=null;points=[];draw();
      for(const id of ['water','target','pwm','gap'])$(id).textContent='—';
      $('fresh').textContent='连接已断开';$('state').textContent='输出未知';$('info').textContent='无板端数据';
   }else if(!owner){grant=0;pairGoal=0}
   role='';render();
 }
});
// Only retry a read of a replaced file. Never retry a control command or
// accept a cached measurement, malformed payload, or revoked permission.
function changedSnapshot(e){
 return ['NotFoundError','NotReadableError','InvalidStateError'].includes(e?.name)||
   (e?.name!=='NotAllowedError'&&e?.name!=='SecurityError'&&
     /depends on state cached in an interface object|state had changed since it was read from disk/i.test(e?.message||''));
}
async function readStatus(folder){
 let raw;
 for(let attempt=0;attempt<3;attempt++){
   try{
     const f=await (await folder.getFileHandle('status.json')).getFile();
     if(f.size>1024)throw Error('状态文件异常');
     raw=await f.text();
     break;
   }catch(e){
     if(!changedSnapshot(e))throw e;
     if(attempt===2)return null;
     snapshotRetries++;
   }
 }
 const s=JSON.parse(raw);
 if(!valid(s)||typeof s.session!=='string'||!/^[a-f0-9]{32}$/.test(s.session))throw Error('请选择 WEB1 对应的 web_link 目录。');
 return s;
}
$('link').onclick=async()=>{
 if(!window.showDirectoryPicker||!navigator.locks){message('请用桌面版 Edge 或 Chrome 打开 HTTPS 页面。');return}
 if(dir||leaseLock||peer.busy())return;
 try{
   const folder=await window.showDirectoryPicker({mode:'readwrite'});
   if(folder.name!=='web_link')throw Error('只允许选择专用 web_link 目录。');
   if(peer.busy())throw Error('请先断开配对。');
   await navigator.locks.request('WEB1-controller',{ifAvailable:true},async lock=>{
     if(!lock||peer.busy())throw Error('当前已有控制页面或配对。');
     const s=await readStatus(folder);
     if(!s)throw Error('暂时读不到板端状态。请确认桥接正在更新，再连接实验台。');
     if(Math.abs(Date.now()-s.stamp)>1800||s.run||s.enable||s.duty_before||peer.busy())throw Error('请先确认板端已停机、PWM 归零且 MChar 正在更新。');
     // Watch the directory, since Tcl atomically replaces status.json.
     if(typeof FileSystemObserver==='function'){
       try{
         observer=new FileSystemObserver(records=>{
           if(records.some(r=>r.type==='errored')){
             observer?.disconnect();observer=null;
             if(owner?.background)stop('文件监听中断，已停止续发。请现场核对。');
             return;
           }
           if(records.some(r=>r.relativePathComponents?.[0]==='status.json'||r.type==='unknown')){
             // Do not lose an atomic replacement while an older read is in flight.
             if(polling)pollAgain=true;else void poll();
           }
         });
         await observer.observe(folder);
       }catch{observer?.disconnect();observer=null}
     }
     dir=folder;
     message('已连接。输入目标后请现场按 RUN，或在下方发起配对。');update(s);
     await new Promise(resolve=>{leaseLock=resolve});
   });
 }catch(e){message('未连接 · '+e.message)}
};
async function poll(){
 if(!dir||polling||failed)return;
 polling=true;
 try{
   const s=await readStatus(dir);
   if(!s){
     if(board&&performance.now()-receivedAt>=replyGap)expireRun();
     return;
   }
   if(s.session!==board.session||s.stamp<board.stamp){
     failed=true;invalidate();peer.close();message('桥接会话已切换或时间倒退，请确认停机后刷新重连。');return;
   }
   update(s);
 }catch(e){
   failed=true;invalidate();peer.close();message('无法验证反馈，请现场确认停机并刷新。'+e.name+' · '+e.message);
 }finally{
   polling=false;
   if(pollAgain){pollAgain=false;queueMicrotask(poll)}
 }
}
// Read before deciding whether a heartbeat was missed. A sample may
// already be old when delivered. A delayed ACK never enables start.
setInterval(async()=>{
 if(board&&performance.now()-receivedAt>=replyGap)expireRun();
 if(polling){if(!document.hidden)render();return}
 await poll();
 if(board&&performance.now()-receivedAt>=replyGap)expireRun();
 if(!document.hidden)render();
},60);
function leave(){
 if(owner||grant||board?.armed)stop('页面离开前台，停止续发。请核对板上状态。');
}
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){if(!canHide())leave();return}
 if(board&&performance.now()-receivedAt>=replyGap)expireRun();
 void poll();render();draw();
});
document.addEventListener('freeze',leave);
window.addEventListener('pagehide',()=>{leave();observer?.disconnect();failed=true;leaseLock?.()});
render();
