'use strict';
const fs=require('node:fs'),path=require('node:path');
function listSegments(directory){if(!fs.existsSync(directory))return [];return fs.readdirSync(directory).filter(x=>/^seg_\d{9}\.mkv$/.test(x)).sort().map(name=>{const p=path.join(directory,name);let st;try{st=fs.statSync(p)}catch{return null}return{path:p,name,mtime:st.mtimeMs,size:st.size}}).filter(Boolean)}
function selectSegments(segments,seconds,now=Date.now(),excludeLatest=true){const candidates=excludeLatest?segments.slice(0,-1):segments.slice();const horizon=Math.max(1,Number(seconds)||60)*1000+7000;return candidates.filter(x=>x.mtime>=now-horizon&&x.size>1000)}
function staleSegments(segments,now=Date.now(),keepMs=330000,locks=new Set()){return segments.slice(0,-1).filter(x=>x.mtime<now-keepMs&&!locks.has(x.path))}
function concatListContent(paths){return paths.map(p=>"file '"+p.replace(/'/g,"'\\''").replace(/\\/g,'/')+"'").join('\n')+'\n'}
module.exports={listSegments,selectSegments,staleSegments,concatListContent};
