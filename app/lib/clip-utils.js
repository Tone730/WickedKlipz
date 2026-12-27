'use strict';
const DURATIONS=Object.freeze([15,30,60,120,300]);
const DEFAULT_SETTINGS=Object.freeze({
  duration:60,discordMB:19,clipHotkey:'CommandOrControl+Shift+S',durationHotkey:'CommandOrControl+Shift+D',bufferHotkey:'CommandOrControl+Shift+R',overlayHotkey:'Alt+Z',bookmarkHotkey:'CommandOrControl+Shift+B',screenshotHotkey:'Super+Shift+S',screenshotFallbackHotkey:'Control+Shift+Alt+S',gameModeHotkey:'Control+Shift+Alt+G',
  // Lighter out-of-the-box replay: 720p/30 uses a fraction of the CPU of 1080p/60.
  // The Max Quality preset still switches to native/60 when the PC can afford it.
  captureSourceId:'',captureSourceName:'',captureMode:'desktop',fps:30,quality:'efficient',resolution:'720p',
  shotMode:'region',shotDelay:0,shotCopy:true,storageCapGB:0,micNoiseSuppression:false,bookmarkSavesClip:false,clipNamePrefix:'Wicked',
  notifications:true,toastOverlay:true,soundAlerts:true,launchAtLogin:false,autoStart:true,gameMode:false,lowResource:false,autoUpdateCheck:true,cloudUpload:false,audioMode:'system',audioDeviceId:'default',output:'',maxClips:50
});
// One-click quality presets. Values map onto the existing capture knobs so
// applying a preset goes through the same coordinated restart path as a manual change.
const QUALITY_PRESETS=Object.freeze({
  efficient:{label:'Low CPU',resolution:'720p',fps:30,quality:'efficient'},
  balanced:{label:'Balanced',resolution:'1080p',fps:60,quality:'balanced'},
  high:{label:'Max Quality',resolution:'native',fps:60,quality:'high'}
});
const validKey=/^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Up|Down|Left|Right|Space|Esc|Enter|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Plus|Minus|Comma|Period|Slash|Backslash|Num\d|MediaPlayPause|MediaNextTrack|MediaPreviousTrack|\[|\]|Quote|Semicolon)$/i;
function validateHotkey(s){if(typeof s!=='string'||s.length>70)return false;const arr=s.split('+').map(x=>x.trim());if(!arr.length||arr.some(x=>!x))return false;const last=arr.pop();const modifiers=['ctrl','control','command','commandorcontrol','alt','option','shift','super','meta','cmd'];const mods=arr.map(x=>x.toLowerCase());if(new Set(mods).size!==mods.length)return false;if(!mods.every(x=>modifiers.includes(x)))return false;if(!validKey.test(last))return false;return mods.length>0||/^F(?:[1-9]|1\d|2[0-4])$/i.test(last);}
const asNumber=v=>(typeof v==='number'&&Number.isFinite(v))?v:(typeof v==='string'&&v.trim()!==''&&Number.isFinite(+v))?+v:NaN;
function normalizeSettings(current,patch={}){
  // A corrupt/hand-edited settings.json can parse to an array, string or null;
  // spreading that would smuggle junk keys into every later save.
  if(!current||typeof current!=='object'||Array.isArray(current))current={};
  if(!patch||typeof patch!=='object'||Array.isArray(patch))patch={};
  const out={...DEFAULT_SETTINGS};
  for(const key of Object.keys(DEFAULT_SETTINGS))if(key in current)out[key]=current[key];
  if('duration'in patch&&Number.isInteger(asNumber(patch.duration))&&asNumber(patch.duration)>=15&&asNumber(patch.duration)<=300)out.duration=asNumber(patch.duration);
  if('discordMB'in patch&&Number.isFinite(asNumber(patch.discordMB)))out.discordMB=Math.min(500,Math.max(8,Math.floor(asNumber(patch.discordMB))));
  // 0 = keep every clip (unlimited). Otherwise keep the newest N and prune the rest.
  if('maxClips'in patch&&Number.isFinite(asNumber(patch.maxClips)))out.maxClips=Math.min(1000,Math.max(0,Math.floor(asNumber(patch.maxClips))));
  for(const key of ['clipHotkey','durationHotkey','bufferHotkey','overlayHotkey','bookmarkHotkey','screenshotHotkey','screenshotFallbackHotkey','gameModeHotkey'])if(key in patch&&validateHotkey(patch[key]))out[key]=String(patch[key]);
  for(const key of ['notifications','toastOverlay','soundAlerts','launchAtLogin','autoStart','gameMode','shotCopy','lowResource','micNoiseSuppression','bookmarkSavesClip','autoUpdateCheck','cloudUpload'])if(key in patch&&typeof patch[key]==='boolean')out[key]=patch[key];
  if('shotMode'in patch&&['region','full','window'].includes(patch.shotMode))out.shotMode=patch.shotMode;
  if('shotDelay'in patch&&[0,3,5,10].includes(asNumber(patch.shotDelay)))out.shotDelay=asNumber(patch.shotDelay);
  if('audioMode'in patch&&['none','system','mic','both'].includes(patch.audioMode))out.audioMode=patch.audioMode;
  if('audioDeviceId'in patch&&typeof patch.audioDeviceId==='string'&&patch.audioDeviceId.length<512)out.audioDeviceId=patch.audioDeviceId;
  if('captureMode'in patch&&['desktop','game'].includes(patch.captureMode))out.captureMode=patch.captureMode;
  if('captureSourceId'in patch&&typeof patch.captureSourceId==='string'&&patch.captureSourceId.length<300)out.captureSourceId=patch.captureSourceId;
  if('captureSourceName'in patch&&typeof patch.captureSourceName==='string'&&patch.captureSourceName.length<300)out.captureSourceName=patch.captureSourceName;
  if('fps'in patch&&[30,60].includes(asNumber(patch.fps)))out.fps=asNumber(patch.fps);
  if('quality'in patch&&['efficient','balanced','high'].includes(patch.quality))out.quality=patch.quality;
  if('resolution'in patch&&['720p','1080p','1440p','native'].includes(patch.resolution))out.resolution=patch.resolution;
  if('output'in patch&&typeof patch.output==='string'&&patch.output.length<1024)out.output=patch.output;
  // 0 = no size cap (off by default). Otherwise oldest clips prune past the cap.
  if('storageCapGB'in patch&&Number.isFinite(asNumber(patch.storageCapGB)))out.storageCapGB=Math.min(2000,Math.max(0,Math.floor(asNumber(patch.storageCapGB))));
  if('clipNamePrefix'in patch&&typeof patch.clipNamePrefix==='string'){const clean=sanitizeClipPrefix(patch.clipNamePrefix);if(clean)out.clipNamePrefix=clean}
  if(typeof out.autoUpdateCheck!=='boolean')out.autoUpdateCheck=true;
  return out;
}
function fmt(s){s=Number.isFinite(+s)?Math.max(0,Math.round(+s)):0;return s>=60?`${Math.floor(s/60)}m${s%60?' '+s%60+'s':''}`:`${s}s`}
function human(bytes){const b=Number.isFinite(+bytes)?Math.max(0,+bytes):0;return (b/1048576).toFixed(1)+' MB'}
function estimateOutput(sec,targetMB){const duration=Math.max(1,+sec||1),bytes=Math.max(8,Math.min(500,+targetMB||19))*1048576;const totalKbps=Math.floor(bytes*8*0.84/duration/1000);const audioKbps=totalKbps<250?32:totalKbps<400?48:totalKbps<750?64:96;const videoKbps=Math.max(40,totalKbps-audioKbps);const feasible=(videoKbps+audioKbps)<=totalKbps+1;const width=videoKbps<380?640:videoKbps<800?854:videoKbps<1500?960:videoKbps<3400?1280:1920;return {targetBytes:bytes,videoKbps,audioKbps,width,fps:videoKbps<1250?30:60,feasible,minBytes:Math.ceil((videoKbps+audioKbps)*1000*duration/8/0.84)}}
function normalizeTrim(duration,start,end){const total=Number(duration);if(!Number.isFinite(total)||total<=0)return null;let a=Number(start),b=Number(end);if(!Number.isFinite(a))a=0;if(!Number.isFinite(b))b=total;a=Math.max(0,Math.min(a,total));b=Math.max(0,Math.min(b,total));if(b-a<0.5)return null;return {start:+a.toFixed(2),end:+b.toFixed(2),duration:+(b-a).toFixed(2)}}
// Newest-first by creation time; a limit of 0 means keep everything. Pure so it can
// be unit-tested without touching the filesystem.
function clipsToPrune(clips,maxClips){
  const limit=Number.isFinite(+maxClips)?Math.max(0,Math.floor(+maxClips)):0;
  if(!limit||!Array.isArray(clips)||clips.length<=limit)return [];
  return [...clips].sort((a,b)=>(+b.created||0)-(+a.created||0)).slice(limit);
}
function sanitizeClipPrefix(s){return String(s||'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'').slice(0,40)}
// Oldest-first pruning until the library fits a byte cap. Pure; favorites are
// protected by the caller passing only eligible clips if it wants that policy.
function clipsToPruneBytes(clips,capBytes){
  const cap=Number.isFinite(+capBytes)?Math.max(0,+capBytes):0;
  if(!cap||!Array.isArray(clips))return [];
  let total=clips.reduce((sum,c)=>sum+(Number.isFinite(+c.size)?+c.size:0),0);
  if(total<=cap)return [];
  const doomed=[];
  for(const c of [...clips].sort((a,b)=>(+a.created||0)-(+b.created||0))){
    if(total<=cap)break;
    doomed.push(c);total-=Number.isFinite(+c.size)?+c.size:0;
  }
  return doomed;
}
function sanitizeClipLabel(s){return String(s||'').replace(/[\x00-\x1f\x7f]/g,'').replace(/\s+/g,' ').trim().slice(0,80)}
function sanitizeClipTags(v){const raw=Array.isArray(v)?v:String(v||'').split(',');const out=[];for(const t of raw){const clean=String(t||'').replace(/[#\x00-\x1f\x7f]/g,'').replace(/\s+/g,' ').trim().slice(0,24);if(clean&&!out.some(x=>x.toLowerCase()===clean.toLowerCase()))out.push(clean);if(out.length>=8)break}return out}
module.exports={sanitizeClipLabel,sanitizeClipTags,DURATIONS,DEFAULT_SETTINGS,QUALITY_PRESETS,validateHotkey,normalizeSettings,fmt,human,estimateOutput,normalizeTrim,clipsToPrune,clipsToPruneBytes,sanitizeClipPrefix};
