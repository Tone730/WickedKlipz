'use strict';
// A small independent renderer dedicated to MediaRecorder. The dashboard can be destroyed
// when minimized without interrupting the rolling buffer or holding video previews in memory.
let state=null,stream=null,recorder=null,micStream=null,chunkQueue=Promise.resolve(),stopping=false,pendingBytes=0;
let starting=false,captureMode='browser',activeAudio=false,container='webm',streamAudioContext=null;
// Live telemetry for the health HUD. All values come from the running MediaRecorder/track,
// so the panel shows what capture is actually doing rather than what was requested.
let healthTimer=null,recorderStarted=0,totalBytes=0,lastBytesAt=0,lastBytes=0,droppedChunks=0,encoderLabel='Unknown';
const error=e=>e instanceof Error?e.message:String(e);
window.addEventListener('error',ev=>{try{window.wicked.captureWarning('Capture worker error: '+error(ev.error||ev.message||'unknown'))}catch{}});
window.addEventListener('unhandledrejection',ev=>{try{window.wicked.captureWarning('Capture worker rejection: '+error(ev.reason||'unknown'))}catch{}});
function collectHealth(){
  const track=stream?.getVideoTracks?.()[0];let fps=null,width=null,height=null;
  if(track){const settings=track.getSettings?.()||{};fps=settings.frameRate;width=settings.width;height=settings.height}
  const now=Date.now(),seconds=(now-lastBytesAt)/1000;
  const kbps=seconds>0.2?Math.max(0,Math.round((totalBytes-lastBytes)*8/seconds/1000)):null;
  lastBytesAt=now;lastBytes=totalBytes;
  window.wicked.captureHealth({active:!!recorder,fps:Number.isFinite(fps)?Math.round(fps*10)/10:null,width:width||null,height:height||null,kbps,encoder:encoderLabel,backend:captureMode,dropped:droppedChunks,backlogMB:+(pendingBytes/1048576).toFixed(2),uptime:recorder?Math.round((now-recorderStarted)/1000):0});
}
const bitrate=s=>Math.floor(({efficient:8000000,balanced:14000000,high:22000000}[s.quality]||14000000)*({'720p':.65,'1080p':1,'1440p':1.55,native:1}[s.resolution]||1)*(s.fps===30?.7:1)*(s.lowResource?.7:1));
async function acquire(s,useNativeAudio){
  const sources=await window.wicked.sources();
  const src=sources.find(x=>x.id===s.captureSourceId)||sources.find(x=>x.name===s.captureSourceName)||sources.find(x=>x.kind===s.captureMode)||sources.find(x=>x.kind==='desktop');
  if(!src)throw Error('No screen or game capture source was detected.');
  // Chromium treats maxFrameRate as a ceiling: with only a maximum, desktop capture
  // silently defaults to 30 fps while the track still *reports* the requested 60 in
  // getSettings(). Asking for a matching minimum makes the source actually deliver the
  // configured frame rate. Keep a max-only fallback for sources that reject the minimum.
  const base={chromeMediaSource:'desktop',chromeMediaSourceId:src.id,maxFrameRate:s.fps};
  const preferred={mandatory:{...base,minFrameRate:s.fps}};
  const constraints={mandatory:{...base}};
  const d={'720p':[1280,720],'1080p':[1920,1080],'1440p':[2560,1440]}[s.resolution];
  if(d){preferred.mandatory.maxWidth=constraints.mandatory.maxWidth=d[0];preferred.mandatory.maxHeight=constraints.mandatory.maxHeight=d[1]}
  if(src.id!==s.captureSourceId)await window.wicked.settings({captureSourceId:src.id,captureSourceName:src.name,captureMode:src.kind});
  const request=async audio=>{try{return await navigator.mediaDevices.getUserMedia({video:preferred,audio})}catch(e){return navigator.mediaDevices.getUserMedia({video:constraints,audio})}};
  const needsLoopback=!useNativeAudio&&['both','system'].includes(s.audioMode);
  if(needsLoopback){try{return await request({mandatory:{chromeMediaSource:'desktop',chromeMediaSourceId:src.id}})}
    catch(e){console.warn('Selected system audio loopback failed:',e);window.wicked.captureWarning('Default device loopback failed. Video capture will continue without game sound: '+error(e))}}
  return request(false);
}
async function start(){if(recorder||stream||stopping||starting)return;starting=true;let input=null,created=false;
 try{state=await window.wicked.state();const s=state.settings;
    captureMode=await window.wicked.audioBackend(s.audioMode,s.audioDeviceId);
    input=await acquire(s,captureMode==='native');
    const videoTrack=input.getVideoTracks()[0];
    // Games are fast-motion content; this tells the encoder to favour speed over per-frame detail.
    if(videoTrack)try{videoTrack.contentHint='motion'}catch{}
    let audioTracks=[];
    if(captureMode==='native'){
      if(s.audioMode==='both'||s.audioMode==='mic'){
        micStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:!!s.micNoiseSuppression,noiseSuppression:!!s.micNoiseSuppression,autoGainControl:false}});
        audioTracks=micStream.getAudioTracks();
      }
    }else{
      audioTracks=(s.audioMode==='none'||s.audioMode==='mic')?[]:input.getAudioTracks();
      if(s.audioMode==='mic'||s.audioMode==='both'){
        micStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:!!s.micNoiseSuppression,noiseSuppression:!!s.micNoiseSuppression,autoGainControl:false}});
        if(s.audioMode==='both'&&audioTracks.length){const ctx=new AudioContext({latencyHint:'playback'});const dest=ctx.createMediaStreamDestination();ctx.createMediaStreamSource(input).connect(dest);ctx.createMediaStreamSource(micStream).connect(dest);audioTracks=dest.stream.getAudioTracks();streamAudioContext=ctx}
        else audioTracks=micStream.getAudioTracks();
      }
    }
    const streamMedia=new MediaStream([...input.getVideoTracks(),...audioTracks]);
    // Prefer hardware H.264 in Matroska: Chromium encodes AVC on the GPU (NVENC / Media Foundation),
    // which costs a fraction of the CPU the VP8 software encoder needs. Falls back to VP8 if unavailable.
    const codecList=['video/x-matroska;codecs=avc1.64002A','video/x-matroska;codecs=avc1','video/mp4;codecs=avc1','video/webm;codecs=vp8,opus','video/webm','video/webm;codecs=vp9,opus'];
    const codec=codecList.find(x=>MediaRecorder.isTypeSupported(x));
    if(!codec)throw Error('Wicked Clips could not find a supported MediaRecorder video encoder.');
    container=codec.includes('matroska')?'matroska':codec.includes('mp4')?'mp4':'webm';
    encoderLabel=codec.includes('avc1')?'H.264 GPU':codec.includes('vp9')?'VP9':'VP8 software';
    const r=new MediaRecorder(streamMedia,{mimeType:codec,videoBitsPerSecond:bitrate(s),audioBitsPerSecond:s.lowResource?96000:160000});
    stream=input;recorder=r;chunkQueue=Promise.resolve();activeAudio=captureMode==='native'?true:audioTracks.length>0;
    r.addEventListener('dataavailable',ev=>{if(!ev.data.size)return;const blob=ev.data;pendingBytes+=blob.size;totalBytes+=blob.size;
      // Bounded queue: never let blob copies pile up in renderer memory.
      if(pendingBytes>24*1048576){pendingBytes-=blob.size;droppedChunks++;window.wicked.captureWarning('Encoder backlog exceeded 24 MB. Replay stopped to protect memory — lower the resolution or quality and start again.');stop().catch(()=>{});return}
      chunkQueue=chunkQueue.then(async()=>{try{await window.wicked.chunk(await blob.arrayBuffer())}finally{pendingBytes=Math.max(0,pendingBytes-blob.size)}}).catch(e=>console.warn('Capture chunk error:',e))});
    r.addEventListener('error',ev=>{window.wicked.captureWarning('Recording error: '+error(ev.error||'Unknown video recording failure'));stop().catch(()=>{})});
    input.getVideoTracks().forEach(t=>t.addEventListener('ended',()=>stop().catch(()=>{}),{once:true}));
    await window.wicked.start(container);created=true;
    // 1s chunks halve IPC traffic versus 500ms; the 2s FFmpeg segments and 6-minute
    // rolling window keep exactly the same recovery granularity.
    r.start(s.lowResource?2000:1000);
    recorderStarted=Date.now();totalBytes=0;lastBytes=0;lastBytesAt=Date.now();
    clearInterval(healthTimer);healthTimer=setInterval(collectHealth,s.lowResource?5000:2000);collectHealth();
    await window.wicked.ready({audioActive:activeAudio});
  }catch(e){window.wicked.captureWarning('Could not start instant replay: '+error(e));if(created)await window.wicked.stop().catch(()=>{});if(input)input.getTracks().forEach(t=>t.stop());if(micStream)micStream.getTracks().forEach(t=>t.stop());if(streamAudioContext)await streamAudioContext.close().catch(()=>{});stream=null;recorder=null;micStream=null;streamAudioContext=null;activeAudio=false;
    // start() installs the health interval before calling ready(); if ready() throws,
    // the old code left a 1s interval running forever against a null recorder.
    clearInterval(healthTimer);healthTimer=null;try{collectHealth()}catch{}}
 finally{starting=false}}
async function stop(){if(stopping)return;stopping=true;
 try{if(recorder&&recorder.state!=='inactive'){const r=recorder;const done=new Promise(resolve=>r.addEventListener('stop',resolve,{once:true}));r.stop();await Promise.race([done,new Promise(res=>setTimeout(res,5000))])}await Promise.race([chunkQueue,new Promise(res=>setTimeout(res,5000))]);
  await window.wicked.stop();
  if(stream)stream.getTracks().forEach(t=>t.stop());if(micStream)micStream.getTracks().forEach(t=>t.stop());if(streamAudioContext)await streamAudioContext.close().catch(()=>{});
 }finally{clearInterval(healthTimer);healthTimer=null;recorder=null;stream=null;micStream=null;streamAudioContext=null;activeAudio=false;pendingBytes=0;stopping=false;try{collectHealth()}catch{}}}
async function toggle(){if(starting||stopping)return;if(recorder)await stop();else await start()}
async function reconfigure({id,patch}){try{state=await window.wicked.state();const changes=patch||{};const captureKeys=['resolution','fps','quality','audioMode','audioDeviceId','captureMode','captureSourceId','captureSourceName','lowResource','separateAudioTracks'];const changed=k=>k in changes&&String(changes[k]??'')!==String(state.settings[k]??'');const modified=captureKeys.some(changed);const active=!!recorder;
   if(active&&modified)await stop();const next={...changes};for(const k of captureKeys)if(!changed(k))delete next[k];await window.wicked.settings(next);if(active&&modified){await start();if(!recorder)throw Error('Replay could not restart with the new settings.')}
   window.wicked.completeReconfigure({id,ok:true});
 }catch(e){window.wicked.completeReconfigure({id,ok:false,error:error(e)})}}
// Short confirmation tone played only when a clip is saved. The worker stays alive anyway,
// so this needs no extra process or persistent AudioContext, and still sounds when the
// dashboard window is closed and the save came from a global hotkey.
async function chime(){let ctx=null;
  try{const Ctx=window.AudioContext||window.webkitAudioContext;if(!Ctx)return;
    ctx=new Ctx();await ctx.resume();const t=ctx.currentTime;
    for(const [hz,at] of [[880,0],[1320,0.085]]){const osc=ctx.createOscillator(),gain=ctx.createGain();osc.type='sine';osc.frequency.value=hz;gain.gain.setValueAtTime(0.0001,t+at);gain.gain.exponentialRampToValueAtTime(0.11,t+at+0.012);gain.gain.exponentialRampToValueAtTime(0.0001,t+at+0.14);osc.connect(gain).connect(ctx.destination);osc.start(t+at);osc.stop(t+at+0.15)}
  }catch(e){/* audio is a convenience; never break a save because of it */}
  finally{if(ctx)setTimeout(()=>{try{ctx.close()}catch{}},500)}}
// Microphone level check runs in this already-permissioned, always-on worker. The stream and
// AudioContext are stopped in finally, so idle cost returns to exactly zero afterwards.
async function micTest({id}={}){let input=null,ctx=null;
  try{// Always the default input: capture uses the default mic, and the Settings dropdown
    // lists playback endpoints, whose IDs are not valid audioinput device IDs on Windows.
    const opts={echoCancellation:false,noiseSuppression:false,autoGainControl:false};
    input=await navigator.mediaDevices.getUserMedia({audio:opts});
    const Ctx=window.AudioContext||window.webkitAudioContext;if(!Ctx)throw Error('Web Audio is unavailable.');
    ctx=new Ctx();await ctx.resume();const analyser=ctx.createAnalyser();analyser.fftSize=1024;
    ctx.createMediaStreamSource(input).connect(analyser);
    const data=new Uint8Array(analyser.fftSize),until=performance.now()+2200;let peak=0;
    while(performance.now()<until){analyser.getByteTimeDomainData(data);for(let i=0;i<data.length;i++)peak=Math.max(peak,Math.abs(data[i]-128)/128);await new Promise(r=>setTimeout(r,40))}
    window.wicked.completeReconfigure({id,ok:true,value:{peak:+peak.toFixed(3),ok:peak>0.02}});
  }catch(e){window.wicked.completeReconfigure({id,ok:false,error:error(e)})}
  finally{if(input)input.getTracks().forEach(t=>t.stop());if(ctx)try{await ctx.close()}catch{}}}
async function runCommand(msg){
  if(msg?.action==='start')await start();
  else if(msg?.action==='stop')await stop();
  else if(msg?.action==='toggle')await toggle();
  else if(msg?.action==='reconfigure')await reconfigure(msg);
  else if(msg?.action==='chime')await chime();
  else if(msg?.action==='mic-test')await micTest(msg);
  else if(msg?.action==='restart'){await stop();await start()}
}
// Electron does not await async IPC listeners. Without a chain, a reconfigure and a
// toggle (or several replayed queued commands) could interleave inside stop()/start()
// and silently drop one another. Every command now runs to completion in arrival order.
let commandQueue=Promise.resolve();
window.wicked.on('capture-command',msg=>{
  commandQueue=commandQueue.then(()=>runCommand(msg)).catch(e=>window.wicked.captureWarning(error(e)));
});
// Announce readiness only now that the command listener exists; main replays anything
// that was queued while capture.html was still loading.
try{window.wicked.captureReady()}catch{}
// Standby by default: the worker window exists idle (no capture stream, no
// encoder, no helper) until main says capture is wanted — the explicit
// start-on-open opt-in at launch, or the user pressing Start. A rebuilt
// worker after a crash likewise stays idle if the user had stopped.
commandQueue=commandQueue.then(async()=>{state=await window.wicked.state();if(state.captureDesired&&!state.settings.gameMode)await start()}).catch(e=>window.wicked.captureWarning(error(e)));
