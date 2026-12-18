// Validate both locally opened snapshots and the much smaller, field-limited peer frames.
function inRange(value,lo,hi) {
  return Number.isFinite(value) && value >= lo && value <= hi;
}
export function validate(d, remote=false) {
  const invalid = () => { throw Error('温度或反馈记录格式无效。'); };
  if (!d || typeof d.id !== 'string' || !/^[A-F0-9]{8}$/i.test(d.id) ||
      !Array.isArray(d.points) || !d.points.length || d.points.length > (remote ? 601 : 200000) ||
      !inRange(d.target,0,100)) invalid();
  let prev=0;
  for (const p of d.points) {
    if (!Array.isArray(p) || p.length !== 6) invalid();
    const [t,c,u,a,r,f] = p;
    if (!Number.isSafeInteger(t) || t<=prev || t>8.64e15 || !inRange(c,-100,200) ||
        !(u===null || inRange(u,0,100)) || !(a===null || inRange(a,-100,200)) ||
        ![null,0,1].includes(r) || !(f===null || Number.isInteger(f) && inRange(f,0,255))) invalid();
    prev=t;
  }
  const clean={id:d.id,target:d.target,points:d.points};
  if (!remote && d.report) {
    const r=d.report;
    if (!r.timing || !r.usage || !Array.isArray(r.files) ||
        ![r.name,r.date,r.part,...r.files].every(x=>typeof x==='string') ||
        ![r.timing.wns,r.timing.whs,r.timing.wpws].every(x=>x==null||Number.isFinite(x))) invalid();
    for(const x of Object.values(r.usage)){
      if(!x || !inRange(x.used,0,1e10) || !inRange(x.total,1,1e10))invalid();
    }
    clean.report=r;
    clean.channel=Number.isInteger(d.channel)?d.channel:'—';
  }
  return clean;
}

export function peerFrame(d) {
  const last=d.points.at(-1)[0];
  // Only the run ID and target plus six numeric fields, never project metadata or paths.
  const points=d.points.slice(-601).filter(p=>p[0]>=last-600000);
  const text=JSON.stringify(validate({id:d.id,target:d.target,points},true));
  if(text.length>60000)throw Error('单次快照太大。');
  return text;
}
