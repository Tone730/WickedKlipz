'use strict';
const fs=require('node:fs'),path=require('node:path');
function listSegments(directory){let names;try{names=fs.readdirSync(directory)}catch{return []}return names.filter(x=>/^seg_\d{9}\.mkv$/.test(x)).sort().map(name=>{const p=path.join(directory,name);let st;try{st=fs.statSync(p)}catch{return null}return{path:p,name,mtime:st.mtimeMs,size:st.size}}).filter(Boolean)}
function selectSegments(segments,seconds,now=Date.now(),excludeLatest=true){
  if(!Array.isArray(segments)||!Number.isFinite(now))return [];
  const sorted=[...segments].filter(x=>x&&Number.isFinite(x.mtime)).sort((a,b)=>a.mtime-b.mtime);
  const candidates=excludeLatest?sorted.slice(0,-1):sorted;
  const wanted=Math.min(3600,Math.max(1,Number(seconds)||60));
  const horizon=wanted*1000+7000;
  // Upper bound too: a future-mtime segment (clock change) is not replay footage yet.
  return candidates.filter(x=>x.mtime>=now-horizon&&x.mtime<=now+2000&&x.size>1000);
}
function staleSegments(segments,now=Date.now(),keepMs=330000,locks=new Set()){
  if(!Array.isArray(segments)||!Number.isFinite(now))return [];
  const sorted=[...segments].filter(x=>x&&Number.isFinite(x.mtime)).sort((a,b)=>a.mtime-b.mtime);
  return sorted.slice(0,-1).filter(x=>x.mtime<now-keepMs&&!locks.has(x.path));
}
// FFmpeg concat demuxer quoting: backslashes become forward slashes FIRST, then
// single quotes are escaped. The old order turned the escape itself into a slash,
// breaking every save for profile paths containing an apostrophe (C:\\Users\\O'Brien).
function concatListContent(paths){return paths.map(p=>"file '"+String(p).replace(/\\/g,'/').replace(/'/g,"'\\''")+"'").join('\n')+'\n'}
module.exports={listSegments,selectSegments,staleSegments,concatListContent};
