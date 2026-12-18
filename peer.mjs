import {peerFrame, validate} from './telemetry.mjs';

const $ = id => document.getElementById(id);
const status = text => { $('link-status').textContent = text; };
const note = text => { $('peer-message').textContent = text; };

function decode(text,type) {
  if (!text || text.length>32768) throw Error('请粘贴有效的配对信息。');
  let desc;
  try { desc=JSON.parse(atob(text)); } catch { throw Error('配对信息不完整。'); }
  if (desc?.type!==type || typeof desc.sdp!=='string' ||
      !/^m=application /m.test(desc.sdp) || /^m=(?!application )/m.test(desc.sdp)) {
    throw Error('请检查邀请与应答的方向。');
  }
  return {type,sdp:desc.sdp};
}
async function gather(pc,description) {
  await pc.setLocalDescription(description);
  if(pc.iceGatheringState!=='complete') await new Promise(resolve=>{
    const done=()=>{clearTimeout(timer);pc.onicegatheringstatechange=null;resolve()};
    const timer=setTimeout(done,8500);
    pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')done()};
  });
  if(!pc.localDescription?.sdp.includes('a=candidate:')) throw Error('网络无法提供直连地址。');
  return btoa(JSON.stringify(pc.localDescription.toJSON()));
}

// Telemetry stays read-only. WEB1 uses a separate, mutually verified channel.
// Compare a digest of both exchanged descriptions (including DTLS fingerprints)
// over an independent trusted channel before disclosing any experiment data.
export function connectPeer({getRecord,onRemote,onClose,control}) {
  const label=control?'web1-control-v1':'telemetry-v1';
  function transmit(msg) {
    const s=active;
    if (!control || !s?.confirmed || !s.accepted || s.ch?.readyState!=='open')return false;
    try {
      if(s.ch.bufferedAmount>4096)throw Error();
      s.ch.send(JSON.stringify(msg));return true;
    } catch {close('通信中断');return false}
  }
  let active=null;
  function close(reason='未连接') {
    const old=active;
    active=null;
    if(old) {
      clearInterval(old.timer);clearTimeout(old.expire);
      old.ch?.close();old.pc.close();
      onClose();
    }
    $('confirm-peer').disabled=true;
    $('apply').disabled=true;
    $('received').value=$('outgoing').value='';
    $('code').textContent='等待配对';
    status(reason);note('共享关闭。请勿公开邀请或应答。');
  }
  function send(s) {
    if(active!==s || !s.confirmed || !s.accepted || s.ch.readyState!=='open')return;
    if(control){
      if(!s.ready){s.ready=true;status('已配对 · '+(s.host?'实验台':'远程端'));control.ready(s.host)}
      return;
    }
    if(s.host) {
      const d=getRecord();
      if(!d || d.id!==s.id || d.points[0][0]!==s.start)return close('记录已更换');
      if(s.ch.bufferedAmount>120000)return close('连接拥堵，已断开');
      try {s.ch.send(peerFrame(d))} catch {return close('共享中断')}
      status('已连接 · 正在共享记录');
    } else status('已连接 · 等待数据');
  }
  async function displayCode(s) {
    if(active!==s || !s.offer || !s.answer || s.ch?.readyState!=='open')return;
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s.offer+'.'+s.answer));
    if(active!==s)return;
    const hex=Array.from(new Uint8Array(digest,0,6),n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
    $('code').textContent=hex.match(/.{4}/g).join(' ');
    $('confirm-peer').disabled=false;
    status('已直连 · 请核对校验码');
    if(control)return note('通过独立语音核对校验码，双方确认后先共享状态。远程启动须现场批准目标。');
    note(s.host?'核对后将分享当前记录最近 10 分钟的采样、目标和构建号。':'确认后显示对方的温度记录，不会操作本机设备。');
  }
  function bind(s,ch) {
    if(active!==s || ch.label!==label || s.ch){ch.close();return}
    s.ch=ch;
    ch.onopen=()=>displayCode(s);
    ch.onclose=ch.onerror=()=>{if(active===s)close('连接已断开')};
    ch.onmessage=({data})=>{
      if(active!==s)return;
      if(data==='verified' && !s.accepted) {
        s.accepted=true;
        send(s);
        return;
      }
      if(control){
        if(!s.ready || typeof data!=='string' || data.length>1024)return close('拒绝未知消息');
        try {control.receive(JSON.parse(data),s.host)} catch {close('控制消息无效')}
        return;
      }
      if(s.host || !s.confirmed || !s.accepted || typeof data!=='string' || data.length>60000) {
        return close('拒绝未知消息');
      }
      try {
        const d=validate(JSON.parse(data),true);
        if(s.id && (d.id!==s.id || d.target!==s.target))return close('来源变化');
        s.id=d.id;s.target=d.target;
        onRemote(d);
        status('已连接 · 只读查看');
        clearTimeout(s.expire);
        s.expire=setTimeout(()=>{if(active===s)close('接收超时')},12000);
      } catch {close('记录格式不符')}
    };
    if(ch.readyState==='open')void displayCode(s);
  }
  async function start(host) {
    if(active)throw Error('请先断开现有连接。');
    if(!window.RTCPeerConnection || !crypto.subtle)throw Error('请使用支持 WebRTC 的浏览器与 HTTPS 页面。');
    if(control)control.before(host);
    const d=control||!host?null:getRecord();
    if(!control && host && !d)throw Error('请先打开或监听本机实验记录。');
    const offer=$('received').value.trim();
    const desc=host?null:decode(offer,'offer');
    const pc=new RTCPeerConnection({iceServers:$('stun').checked?[{urls:'stun:stun.l.google.com:19302'}]:[]});
    const s={pc,host,offer:host?'':offer,id:d?.id,start:d?.points[0][0]};
    active=s;
    status('正在准备连接…');
    s.expire=setTimeout(()=>{if(active===s)close('配对超时，请重新开始')},300000);
    pc.onconnectionstatechange=()=>{
      if(active===s && ['failed','closed','disconnected'].includes(pc.connectionState))close('无法直连或网络中断');
    };
    try {
      if(host){
        bind(s,pc.createDataChannel(label));
        s.offer=await gather(pc,await pc.createOffer());
      } else {
        pc.ondatachannel=e=>bind(s,e.channel);
        await pc.setRemoteDescription(desc);
        s.answer=await gather(pc,await pc.createAnswer());
      }
      if(active!==s)return;
      $('outgoing').value=host?s.offer:s.answer;
      $('received').value='';
      $('apply').disabled=!host;
      status(host?'请将邀请发给查看端':'请把应答发回实验台');
      if(!host)await displayCode(s);
    } catch(e){if(active===s)close('配对失败');throw e}
  }
  const action=(id,fn)=>{$(id).onclick=async()=>{try{await fn()}catch(e){note(e.message)}}};
  action('offer',()=>start(true));
  action('answer',()=>start(false));
  action('apply',async()=>{
    const s=active;
    if(!s?.host || s.answer)return;
    const text=$('received').value.trim();
    await s.pc.setRemoteDescription(decode(text,'answer'));
    if(active!==s)return;
    s.answer=text;
    $('apply').disabled=true;
    status('正在连接…');
    await displayCode(s);
  });
  action('copy',async()=>{
    if(!$('outgoing').value)throw Error('请先生成配对信息。');
    await navigator.clipboard.writeText($('outgoing').value);
    note('已复制。请只通过私聊发送。');
  });
  action('confirm-peer',()=>{
    const s=active;
    if(!s || s.confirmed || s.ch?.readyState!=='open' || $('confirm-peer').disabled)return;
    s.confirmed=true;
    s.ch.send('verified');
    $('confirm-peer').disabled=true;
    status('等待对方确认');
    if(s.host && !control)s.timer=setInterval(()=>send(s),1000);
    clearTimeout(s.expire);
    s.expire=setTimeout(()=>{if(active===s)close('会话已到期')},s.host || control?3600000:300000);
    send(s);
  });
  $('apply').disabled=true;
  $('disconnect').onclick=()=>close();
  window.addEventListener('pagehide',()=>close());
  return {close,transmit,busy:()=>!!active};
}
