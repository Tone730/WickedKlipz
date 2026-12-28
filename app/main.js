'use strict';
// Last-resort guards FIRST, before Electron or any other require: a pipe whose
// reader died reports write EPIPE asynchronously, and with no handler that is
// Electron's "Uncaught Exception" dialog. Recoverable pipe errors (the other
// end is simply gone; the owning subsystem already recovers) are logged to
// Diagnostics only — never a dialog, never a scary notice. Anything else
// keeps the plain notice. pipe-guard is pure Node so this is safe pre-app.
const {isRecoverablePipeError,classifyFatal,guardStream,guardChild,safeWrite,safeEnd}=require('./lib/pipe-guard');
let _fatalNotified=0,lastCrashReason='';
const error=e=>e instanceof Error?e.message:String(e);
function reportFatal(kind,e){
  try{
    if(classifyFatal(e)==='recoverable-pipe'){
      lastCrashReason='recoverable pipe error: '+error(e);
      console.warn('Wicked Clips '+kind+' (recoverable pipe, ignored):',error(e));
      return;
    }
    console.error('Wicked Clips '+kind+':',e);
    lastCrashReason=kind+': '+error(e);
    const now=Date.now();
    if(now-_fatalNotified>5000){_fatalNotified=now;try{notice('Wicked Clips recovered','An internal error was caught: '+error(e).slice(0,180))}catch{}}
  }catch{}
}
process.on('uncaughtException',e=>reportFatal('uncaughtException',e));
process.on('unhandledRejection',e=>reportFatal('unhandledRejection',e));
// A closed console/redirected stdout is itself an EPIPE source.
guardStream(process.stdout);guardStream(process.stderr);
const {app,BrowserWindow,desktopCapturer,session,ipcMain,globalShortcut,Tray,Menu,Notification,dialog,shell,screen,clipboard,ClipboardItem,nativeImage}=require('electron');
const fs=require('node:fs'),https=require('node:https'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process'),{pathToFileURL}=require('node:url');
const {DURATIONS,DEFAULT_SETTINGS,QUALITY_PRESETS,normalizeSettings,validateHotkey,fmt,human,estimateOutput,normalizeTrim,clipsToPrune,clipsToPruneBytes,sanitizeClipPrefix,sanitizeClipLabel,sanitizeClipTags}=require('./lib/clip-utils');
const {createUpdater}=require('./lib/updater');
const {createDownloadCounter}=require('./lib/downloads');
const {captureAudioArgs,parseAudioStreams,exportAudioPlan,sanitizeMix,mixIsDefault}=require('./lib/audio-tracks');
const {listSegments,selectSegments,staleSegments,concatListContent}=require('./lib/segments');
const {stopChild,planOrphanSweep,moveFile,shouldAutoRestart,shouldStartCaptureOnOpen,createRestartBudget,createNoticeThrottle}=require('./lib/reliability');
const {sanitizeAudioDevices,planAudioRecovery,nativeAudioBitrate}=require('./lib/audio-helper');
const {CATBOX_ENDPOINT,validateCloudUpload,parseCatboxResponse,multipartParts}=require('./lib/cloud');
const {DISCORD_TARGET_MB,DISCORD_TARGET_BYTES,fitsDiscordFree,nextRetryKbps,discordReadyLabel}=require('./lib/share');
const {zipStored,splitParts,partName,rejoinNote}=require('./lib/zip');
const {normalizeSpeed,slowDuration,slowMoPlan,montagePlan}=require('./lib/edit');
const {clampRect:clampShotRect,displayCaptureSize,cursorToSource,shotFormat,shotQuality,shotMode:validShotMode,sanitizeShotLabel,shotFileName,planShotShare,isOwnWindowTitle}=require('./lib/screenshot');
app.setAppUserModelId('com.wickeddevelopment.clips');
// The capture worker is an intentionally hidden renderer: Windows sees it as occluded
// even while it is recording. These switches keep that ONE renderer alive and on time;
// they are not a general "run everything fast" hack. Interactive UI windows are closed
// when hidden, the side panel no longer steals focus or uses screen-saver topmost, and
// Game Mode stops the worker entirely, so there is no idle cost during a game.
app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('force_high_performance_gpu');
// Route MediaRecorder through Chromium's platform video encoder so H.264 runs on NVENC instead of CPU.
app.commandLine.appendSwitch('enable-features','MediaRecorderUseMediaVideoEncoder');
// The hidden worker plays a short save chime without a click in its own window.
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
const pathBase=()=>app.getPath('userData');
const settingsFile=()=>path.join(pathBase(),'settings.json');
const catalogFile=()=>path.join(pathBase(),'clips.json');
let ensuredOutputDir='';
const outputDir=()=>{const d=settings.output||path.join(app.getPath('videos'),'Wicked Clips');if(d!==ensuredOutputDir){fs.mkdirSync(d,{recursive:true});ensuredOutputDir=d}return d};
function read(file,defaultValue){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return defaultValue}}
function write(file,data){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+process.pid+'.tmp';try{fs.writeFileSync(tmp,JSON.stringify(data,null,2));fs.renameSync(tmp,file)}catch(e){try{fs.unlinkSync(tmp)}catch{}throw e}}
function unique(file){let i=2,result=file;while(fs.existsSync(result)){const p=path.parse(file);result=path.join(p.dir,p.name+'_'+i+++p.ext)}return result}
// Free bytes on the drive that holds the clip folder. null means "unknown",
// in which case the safety check is skipped instead of blocking a valid save.
function freeBytes(file){try{const st=fs.statfsSync?fs.statfsSync(path.dirname(file)):null;return st?st.bavail*st.bsize:null}catch{return null}}
let metricsCache={at:0,memoryMB:null,diskFreeMB:null};
function metrics(){
  const now=Date.now();
  if(now-metricsCache.at<2000)return metricsCache;
  let memoryMB=null;try{memoryMB=Math.round(app.getAppMetrics().reduce((sum,m)=>sum+(m.memory?.workingSetSize||0),0)/1024)}catch{}
  const disk=freeBytes(path.join(outputDir(),'.probe'));
  metricsCache={at:now,memoryMB,diskFreeMB:disk===null?null:Math.round(disk/1048576)};
  return metricsCache;
}
function icon(){return path.join(__dirname,'assets','icon.ico')}
let cachedFfmpegPath=null,cachedFfmpegPresent=null,cachedFfmpegAt=0;
function ffmpegPath(){if(!cachedFfmpegPath)cachedFfmpegPath=(app.isPackaged&&process.platform==='win32')?path.join(process.resourcesPath,'bin','ffmpeg.exe'):require('ffmpeg-static');return cachedFfmpegPath}
function ffmpegPresent(){const now=Date.now();if(cachedFfmpegPresent===null||now-cachedFfmpegAt>30000){cachedFfmpegPresent=!!(ffmpegPath()&&fs.existsSync(ffmpegPath()));cachedFfmpegAt=now}return cachedFfmpegPresent}
function verifyFFmpeg(){const bin=ffmpegPath();if(!bin||!fs.existsSync(bin))throw Error('Bundled FFmpeg could not be located. Rebuild the installer with BUILD_WINDOWS_INSTALLER.bat. The recorder never needs OBS or a separate FFmpeg installation.');return bin}
let settings={...DEFAULT_SETTINGS},clips=[],win=null,captureWin=null,captureReady=false,side=null,toast=null,tray=null,shouldQuit=false;
// The screenshot selector is a short-lived, full-display window fed by one frozen frame.
// It never opens a live capture stream. The only global hook is the user-configurable
// screenshot hotkey, approved for this build; all selector controls stay inside the window.
let screenshotWin=null,screenshotFrame=null,screenshotBusy=false,screenshotCommitting=false,screenshotSuspended=false,screenshotReadyTimer=null,screenshotGeneration=0;
// Phase 9: which mode the selector opens in (panel button or saved default)
// and whether the side panel was open, so it can be restored exactly after.
let screenshotInitialMode='region',sideRestoreAfterShot=false;
// Fire-and-forget capture commands issued before the hidden worker has finished loading
// are queued here and flushed when it announces capture-ready. Without this, an early
// preset click or Save Replay from the tray is delivered to a document with no listener.
const pendingCaptureCommands=[];
let recording=false,engine=null,liveSource='',audioActive=false,processing=false,queue=Promise.resolve(),hotkeyStatuses={},savedLocks=new Set(),saveTasks=0;
let lastSaveError='',dashboardRestarts=[];
// Game Mode restores what the user asked for, not what the encoder last reported. `recording`
// is telemetry that flips only once MediaRecorder is ready, so snapshotting it could miss an
// in-flight start and let the rolling buffer keep running through a game.
let captureDesired=false,gameModeResumeCapture=false;
// Telemetry, in-session bookmarks and auto-restart bookkeeping for the health/reliability pass.
let captureHealth={},bookmarks=[],restartCount=0;
// ONE budget for every capture recovery path + one notice throttle: a crash
// loop must end in standby with a single plain notice, not rotate through
// restart paths toasting each time.
const restartBudget=createRestartBudget({max:3,windowMs:300000});
let lastRestartDelayMs=700;
const noticeThrottle=createNoticeThrottle({windowMs:60000});
// Registry of every helper process we spawn (segment FFmpeg, audio helper, export
// FFmpeg, one-off probes) so quit/restart can never leak one. Export FFmpeg also
// sits in activeFfmpeg, which is the cancel-export set — the recorder must NOT be
// in that set or cancelling an export would kill the replay buffer.
const activeChildren=new Set();let orphanSweepRemoved=[];
function registerChild(child){if(!child)return child;activeChildren.add(child);
  // Every stdio pipe gets an error listener the moment the child exists: an
  // async EPIPE on an unguarded pipe is an uncaught exception + dialog.
  // Specific handlers (audio pipe, capture stdin) subscribe on top of this.
  guardChild(child,e=>{if(!isRecoverablePipeError(e))console.warn('Wicked Clips child pipe:',error(e))});
  const drop=()=>activeChildren.delete(child);child.once('close',drop);child.once('error',drop);return child}
const audioPath=()=>app.isPackaged?path.join(process.resourcesPath,'bin','WickedAudio.exe'):path.join(__dirname,'native','WickedAudio','publish','WickedAudio.exe');
const nativeAudioAvailable=()=>process.platform==='win32'&&fs.existsSync(audioPath());
let backend='default-loopback';
// Last native-audio outcome for Diagnostics, so a PC test can prove in-app
// that the bundled helper ran (or exactly why it fell back).
let lastAudioError='',lastAudioDevice='',audioRecoveriesTotal=0;
function send(channel,data){for(const target of [win,side])if(target&&!target.isDestroyed()&&!target.webContents.isDestroyed())target.webContents.send(channel,data)}
// Fire-and-forget command to the hidden capture worker (used for the save chime).
function captureCommand(payload){if(captureWin&&!captureWin.isDestroyed()&&!captureWin.webContents.isDestroyed())try{captureWin.webContents.send('capture-command',payload)}catch{}}
function state(){const m=metrics();return {settings,recording,captureDesired,standby:!recording&&!captureDesired,liveSource,audioActive,processing,hotkeyStatuses,queued:saveTasks,memoryMB:m.memoryMB,diskFreeMB:m.diskFreeMB,libraryMB:Math.round(clips.reduce((sum,c)=>sum+(+c.size||0),0)/1048576),audioBackend:backend,nativeAudioAvailable:nativeAudioAvailable(),encoder:'Capture worker • Export '+exportEncoder+' • OBS-free',ffmpegPresent:ffmpegPresent(),version:app.getVersion(),lowResource:!!settings.lowResource,captureHealth,bookmarkCount:bookmarks.length,restartCount,lastCrashReason,lastSaveError,presets:QUALITY_PRESETS}}
let traySignature='';
function update(){send('state',state());const sig=[recording,gameModeActive(),clips.length,settings.duration].join('|');if(sig!==traySignature){traySignature=sig;rebuildTray()}if(tray&&!tray.isDestroyed())tray.setToolTip(`Wicked Clips — ${gameModeActive()?'GAME MODE • paused':recording?'Recording': 'Standby — not recording'} • ${clips.length} clip${clips.length===1?'':'s'} • ${fmt(settings.duration)}s replay`)}
// Game Mode is a deliberate, one-click "get out of my game" state: it stops the rolling
// buffer, silences every toast/notification, releases global hotkeys (so game keys are
// never intercepted) and keeps the side panel out of the way. It is fully reversible.
const gameModeActive=()=>!!settings.gameMode;
function requestCaptureStop(){captureDesired=false;try{dispatchCapture({action:'stop'})}catch(e){notice('Capture control failed',error(e))}}
function requestCaptureStart(){captureDesired=true;try{if(!captureWin||captureWin.isDestroyed())makeCaptureWindow();dispatchCapture({action:'start'})}catch(e){notice('Capture control failed',error(e))}}
function applyGameMode(){
  if(gameModeActive()){
    gameModeResumeCapture=captureDesired;
    // Commands are serialized in the capture worker, so a stop queued behind an early
    // start still wins. Snapshotting intent (not telemetry) is what makes that safe.
    if(captureDesired)requestCaptureStop();
    if(side&&!side.isDestroyed()&&side.isVisible())slide(false);
  }else{
    if(gameModeResumeCapture)requestCaptureStart();
    gameModeResumeCapture=false;
  }
  keys();
}
function toggleGameMode(){
  settings=normalizeSettings(settings,{gameMode:!gameModeActive()});
  write(settingsFile(),settings);
  const on=gameModeActive();applyGameMode();
  notice(on?'Game Mode on':'Game Mode off',on?'Replay paused, alerts silenced and global keys released. Press the Game Mode hotkey or use the tray to resume.':'Replay and global shortcuts are back.',false);
  update();
}
function notice(title,body='',onScreen=true){
  // Spam guard: the same incident (signature with digits normalized) shows
  // at most once per minute across DOM toast, OS toast and overlay window.
  // Suppressed repeats are counted in Diagnostics, never shown.
  if(!noticeThrottle.shouldShow(title,body))return;
  // While recording, every visible surface is part of the captured desktop. Windows OS
  // toasts, our own toast window, AND the dashboard's in-app DOM toast all get baked into
  // saved clips. Keep the event flowing (so the library/clip counters still update) but
  // flag it quiet so no renderer paints it. setContentProtection() cannot help here.
  const quiet=!!recording||gameModeActive();
  send('notice',{title,body,quiet});
  if(quiet)return;
  if(settings.notifications&&Notification.isSupported())try{new Notification({title,body,icon:icon(),silent:false}).show()}catch{}
  if(onScreen&&settings.toastOverlay)showToast(title,body)
}
function makeWindow(){
  win=new BrowserWindow({width:1480,height:920,minWidth:1050,minHeight:710,show:false,frame:false,backgroundColor:'#0c0b10',icon:icon(),title:'Wicked Clips',webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  const w=win;
  win.loadFile('index.html');win.once('ready-to-show',()=>{if(!process.argv.includes('--hidden'))win.show()});
  // Destroying the heavy dashboard on close/hide releases video decoders and renderer
  // memory. Capture runs in its own hidden renderer and continues in the Windows tray.
  // A real minimize must NOT destroy the window: the app stays in the taskbar.
  const discard=()=>{const old=win;if(old&&old===win&&!old.isDestroyed()){win=null;old.destroy()}};
  win.on('close',e=>{if(!shouldQuit){e.preventDefault();discard()}});
  win.webContents.on('did-finish-load',()=>{update();send('library',listClips())});
  // A renderer crash used to leave the tray running with no way back to the dashboard.
  // Rebuild it once per genuine process death, rate-limited like the capture worker.
  win.webContents.on('render-process-gone',(_e,details)=>{
    if(shouldQuit||win!==w)return;
    const now=Date.now();dashboardRestarts=dashboardRestarts.filter(t=>now-t<300000);
    if(dashboardRestarts.length>=3){lastCrashReason='dashboard renderer-gone: '+details.reason;notice('Dashboard unavailable','Reopen Wicked Clips from the tray after a display error.');return}
    dashboardRestarts.push(now);lastCrashReason='dashboard renderer-gone: '+details.reason;
    console.error('Dashboard renderer gone:',details);
    const old=win;win=null;try{old.destroy()}catch{}
    notice('Wicked Clips recovered','The dashboard reloaded after a display error.');
    setTimeout(()=>{try{if(!shouldQuit&&!win)makeWindow()}catch(e){console.error('Dashboard reload failed:',e)}},400);
  });
}
// Rate-limit automatic recovery so a genuinely broken build cannot spin in a
// crash/restart loop that floods notifications and burns CPU during a session.
// Every path (worker gone, encoder close, audio pipe, overload, helper
// respawn) draws from this one budget; delays back off 0.7s -> 2s -> 5s.
function allowRestart(){const r=restartBudget.tryAcquire();if(!r.allowed)return false;lastRestartDelayMs=r.delayMs;restartCount++;return true}
// Budget exhausted: stop to standby, clear intent so nothing resurrects
// capture, and say it once in plain words. Manual Start still works.
function stopToStandby(reason){
  captureDesired=false;gameModeResumeCapture=false;recording=false;audioActive=false;
  lastCrashReason=reason;
  notice('Capture stopped',`${reason} Auto-restart paused after repeated failures — Wicked Clips is in standby and not recording. Press Start when you want to record again.`);
  update();
}
function rejectPendingCaptures(reason){for(const [id,req] of captureRequests){clearTimeout(req.timer);try{req.reject(Error(reason))}catch{}}captureRequests.clear()}
function restartCaptureWorker(reason,wasRecording){
  // Destroy the dead renderer before rebuilding. Leaving it registered leaked a
  // BrowserWindow per crash, and after the restart limit dispatchCapture() kept writing
  // into a corpse so toggle/save silently did nothing.
  const old=captureWin;captureWin=null;captureReady=false;pendingCaptureCommands.length=0;
  if(old&&!old.isDestroyed())try{old.destroy()}catch{}
  if(!allowRestart()){
    // Fail in-flight requests immediately and stop the encoder before bailing out.
    // Returning first left every captureRequest pending until its own timeout and
    // left no worker at all for later commands.
    rejectPendingCaptures('Capture worker was restarted.');recordStop().catch(e=>notice('Capture stop failed',error(e)));
    stopToStandby(reason);return;
  }
  lastCrashReason=reason;notice('Capture restarting',`${reason} Rebuilding the capture worker automatically…`,false);
  rejectPendingCaptures('Capture worker was restarted.');recordStop().catch(e=>notice('Capture stop failed',error(e)));
  setTimeout(()=>{try{makeCaptureWindow();if(wasRecording)setTimeout(()=>{try{
      // Recheck intent at fire time: Game Mode or a manual stop during the
      // restart window must never resurrect capture the user paused.
      if(!shouldAutoRestart({shouldQuit,gameMode:gameModeActive(),captureDesired,wasRecording})){update();return}
      dispatchCapture({action:'start'})}catch(e){notice('Capture restart failed',error(e))}},lastRestartDelayMs);update()}catch(e){notice('Capture restart failed',error(e))}},600)
}
function makeCaptureWindow(){
  captureReady=false;
  const w=new BrowserWindow({show:false,width:80,height:80,frame:false,skipTaskbar:true,paintWhenInitiallyHidden:true,backgroundColor:'#060607',webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  captureWin=w;
  w.loadFile('capture.html');
  const wc=w.webContents;
  // A replaced worker can emit a late crash event. Ignore it so one dead renderer cannot
  // restart (and burn the restart budget of) its healthy replacement a second time.
  wc.on('render-process-gone',(_e,info)=>{if(shouldQuit||captureWin!==w)return;const wasRecording=recording;restartCaptureWorker('Capture worker exited ('+info.reason+').',wasRecording)});
  wc.on('did-finish-load',()=>{if(captureWin!==w)return;captureHealth={};send('health',captureHealth)});
}
function dispatchCapture(data){
  if(!captureWin||captureWin.isDestroyed()||captureWin.webContents.isDestroyed())throw Error('Background capture process is not available. Restart Wicked Clips.');
  if(!captureReady){pendingCaptureCommands.push(data);return}
  captureWin.webContents.send('capture-command',data);
}
function openWindow(tab){if(!win||win.isDestroyed())makeWindow();win.show();win.focus();if(tab){if(win.webContents.isLoading())win.webContents.once('did-finish-load',()=>win?.webContents.send('show-tab',tab));else win.webContents.send('show-tab',tab)}}
function sideBounds(open){const d=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),r=d.workArea;return {x:Math.round(r.x+r.width-(open?397:0)),y:Math.round(r.y+20),width:386,height:Math.min(812,r.height-40)}}
function makeSide(){side=new BrowserWindow({...sideBounds(false),frame:false,transparent:true,resizable:false,show:false,alwaysOnTop:true,skipTaskbar:true,backgroundColor:'#00000000',icon:icon(),webPreferences:{preload:path.join(__dirname,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});side.loadFile('overlay.html');side.setContentProtection(true);side.on('closed',()=>side=null);side.webContents.on('did-finish-load',update)}
let sideAnimation=null;
function slide(open){if(!side||side.isDestroyed())makeSide();if(sideAnimation){clearInterval(sideAnimation);sideAnimation=null}const from=side.getBounds().x;const to=sideBounds(open).x;const target=sideBounds(open);side.setBounds({...target,x:from});// showInactive() + normal topmost: the panel must never steal keyboard focus from a game.
if(open){side.showInactive();side.setAlwaysOnTop(true)}
  let i=0;sideAnimation=setInterval(()=>{if(!side||side.isDestroyed()){clearInterval(sideAnimation);sideAnimation=null;return}i++;const t=Math.min(1,i/11),k=1-Math.pow(1-t,3);try{side.setPosition(Math.round(from+(to-from)*k),target.y)}catch{}if(t>=1){clearInterval(sideAnimation);sideAnimation=null;if(!open){const old=side;side=null;old.destroy()}}},15)}
function toggleSide(){if(side&&!side.isDestroyed()&&side.isVisible())slide(false);else slide(true)}

// Screenshot v2: capture one frame from the display under the cursor BEFORE the selector
// exists, then show a frameless window over that display with the frozen frame as a backdrop.
// Cropping happens in main from the original nativeImage, so region coordinates stay exact.
// The side panel is content-protected (excluded from capture), but hiding it
// before any screenshot is belt-and-braces: it can never cover the selector,
// appear in a window thumbnail, or sit in the shot on a driver that ignores
// content protection. It is restored exactly as it was afterwards. This path
// never touches the replay buffer: screenshots work in capture standby and
// never start recording.
function hideSideForShot(){
  if(side&&!side.isDestroyed()&&side.isVisible()){
    sideRestoreAfterShot=true;
    if(sideAnimation){clearInterval(sideAnimation);sideAnimation=null}
    try{side.hide()}catch{}
  }
}
function restoreSideAfterShot(){
  if(!sideRestoreAfterShot)return;
  sideRestoreAfterShot=false;
  if(side&&!side.isDestroyed()&&!shouldQuit){
    try{side.setBounds(sideBounds(true));side.showInactive();side.setAlwaysOnTop(true)}catch{}
  }
}
function closeScreenshot(){
  // Invalidate any open that is still awaiting a desktop frame so a late frame cannot
  // resurrect a selector the user already cancelled.
  screenshotGeneration++;
  clearTimeout(screenshotReadyTimer);screenshotReadyTimer=null;
  const old=screenshotWin;screenshotWin=null;screenshotFrame=null;screenshotBusy=false;screenshotCommitting=false;screenshotSuspended=false;
  releaseOcrWorker().catch(()=>{});
  if(old&&!old.isDestroyed())try{old.destroy()}catch{}
  restoreSideAfterShot();
}
// A hung capture (or a renderer that never reports ready) must never leave the app
// believing screenshot mode is open with no visible, controllable window.
function withTimeout(promise,ms,message){
  let timer=null;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(message)),ms)})]).finally(()=>clearTimeout(timer));
}
async function captureScreenshotFrame(){
  const display=screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const size=displayCaptureSize(display.bounds,display.scaleFactor);
  const raw=await desktopCapturer.getSources({types:['screen'],thumbnailSize:size});
  const screens=raw.filter(s=>s.id.startsWith('screen:'));
  const source=screens.find(s=>String(s.display_id)===String(display.id))||screens.find(s=>s.id===`screen:${display.id}:0`)||screens[0];
  if(!source)throw Error('No display is available for a screenshot.');
  const image=source.thumbnail;
  if(!image||image.isEmpty())throw Error('The frozen screenshot frame was empty.');
  const png=image.toPNG();
  if(!png.length)throw Error('The frozen screenshot frame could not be encoded.');
  const actual=image.getSize();
  return {image,dataUrl:'data:image/png;base64,'+png.toString('base64'),width:actual.width,height:actual.height,bounds:{...display.bounds},cursor:cursorToSource(screen.getCursorScreenPoint(),display.bounds,actual)};
}
async function openScreenshot(modeOverride){
  if(screenshotBusy){
    // Pressing again during the capture delay cancels the pending shot.
    screenshotGeneration++;restoreSideAfterShot();return;
  }
  if(screenshotWin&&!screenshotWin.isDestroyed()){
    // Hotkey/button is a real toggle: pressing it again is a guaranteed way out even
    // if the renderer is wedged. A hidden window is still closed, never silently focused.
    closeScreenshot();return;
  }
  screenshotBusy=true;
  screenshotInitialMode=modeOverride==='last'?'last':validShotMode(modeOverride,settings.shotMode);
  const generation=++screenshotGeneration;
  let current=null;
  try{
    hideSideForShot();
    const delay=[0,3,5,10].includes(+settings.shotDelay)?+settings.shotDelay:0;
    if(delay>0){
      notice(`Screenshot in ${delay}s`,'Panel hidden — set up your shot. Press the screenshot key again to cancel.',false);
      await new Promise(r=>setTimeout(r,delay*1000));
      if(generation!==screenshotGeneration)return;
    }else if(sideRestoreAfterShot){
      // Give the hidden panel a beat to actually leave the screen.
      await new Promise(r=>setTimeout(r,120));
      if(generation!==screenshotGeneration)return;
    }
    const frame=await withTimeout(captureScreenshotFrame(),15000,'Screen capture timed out. Please try again.');
    if(generation!==screenshotGeneration){restoreSideAfterShot();return}
    current=new BrowserWindow({...frame.bounds,frame:false,transparent:true,resizable:false,movable:false,minimizable:false,maximizable:false,fullscreenable:false,skipTaskbar:true,show:false,alwaysOnTop:true,backgroundColor:'#00000000',webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
    screenshotWin=current;screenshotFrame=frame;
    current.setContentProtection(true);
    // If the selector fails to signal ready, close it so screenshot mode cannot stick.
    clearTimeout(screenshotReadyTimer);
    screenshotReadyTimer=setTimeout(()=>{
      if(screenshotWin===current&&!current.isDestroyed()&&!current.isVisible()){
        notice('Screenshot closed','The selector did not finish loading. Please try again.');
        closeScreenshot();
      }
    },10000);
    current.loadFile('screenshot.html');
    // Route every teardown through closeScreenshot so the ready watchdog and OCR worker
    // are released even when the window closes on its own.
    current.on('closed',()=>{if(screenshotWin===current)closeScreenshot()});
    current.on('blur',()=>{if(screenshotWin===current&&!screenshotCommitting&&!screenshotSuspended)closeScreenshot()});
    // Main-process escape hatch: this runs even when selector JavaScript is hung, so
    // Escape can never be swallowed by a stuck commit/OCR/recapture promise.
    current.webContents.on('before-input-event',(_e,input)=>{
      if(input.type==='keyDown'&&input.key==='Escape'&&screenshotWin===current)closeScreenshot();
    });
    current.webContents.on('did-fail-load',(_e,code,description)=>{if(screenshotWin===current){notice('Screenshot failed',description||`Loader error ${code}`);closeScreenshot()}});
    current.webContents.on('render-process-gone',(_e,details)=>{if(screenshotWin===current){console.error('Screenshot window gone:',details);notice('Screenshot failed','The selector window closed unexpectedly.');closeScreenshot()}});
  }catch(e){
    if(current&&!current.isDestroyed())try{current.destroy()}catch{}
    closeScreenshot();
    notice('Screenshot failed',error(e));
  }finally{screenshotBusy=false}
}
function screenshotSource(ev){return screenshotWin&&!screenshotWin.isDestroyed()&&ev.sender===screenshotWin.webContents}
function clampScreenshotRect(rect,width,height){return clampShotRect(rect,width,height)}
function clamp(n,min,max){return Math.max(min,Math.min(max,n))}
async function finishScreenshotPng(png,width,height,copy=true,save=true,opts={}){
  if(!png||!png.length)throw Error('The selected region produced an empty PNG.');
  if(png.length>96*1048576)throw Error('That screenshot is too large to save safely.');
  if(png.length<8||png[0]!==0x89||png[1]!==0x50||png[2]!==0x4e||png[3]!==0x47)throw Error('The selected region did not produce a valid PNG.');
  if(!copy&&!save)throw Error('Choose Copy or Save before confirming.');
  // Trust the encoded image over the requested crop for size reporting.
  const actual=nativeImage.createFromBuffer(png).getSize();
  if(actual.width>0&&actual.height>0){width=actual.width;height=actual.height}
  const format=shotFormat(opts.format,settings.shotFormat);
  const label=sanitizeShotLabel(opts.label??settings.shotLabel);
  let out=null,item=null,copied=false,fileBytes=png;
  if(save&&format==='jpg'){
    fileBytes=nativeImage.createFromBuffer(png).toJPEG(shotQuality(opts.quality,settings.shotJpgQuality));
    if(!fileBytes||!fileBytes.length)throw Error('That screenshot could not be encoded as JPG.');
  }
  if(save){
    out=unique(path.join(outputDir(),shotFileName({label,width,height,format})));
    await fs.promises.writeFile(out,fileBytes);
    item=catalog({id:`${Date.now()}-${Math.random().toString(36).slice(2,8)}`,path:out,name:path.basename(out),size:fileBytes.length,created:Date.now(),duration:0,kind:'still',markers:[],label:label.replace(/_/g,' ')});
    enforceRetention().catch(()=>{});
  }
  if(copy)copied=await writeClipboardPng(png);
  const formatLabel=save?format.toUpperCase():'PNG';
  notice(save?'Screenshot saved':'Screenshot copied',`${width}×${height} ${formatLabel}${save?(copy?(copied?' • copied to clipboard':' • clipboard unavailable'):' • saved to library'):(copied?' • copied to clipboard':' • clipboard unavailable')}`,false);
  return {ok:true,copied,path:out,width,height,clip:item,saved:save,format};
}
async function commitScreenshot(rect,renderedPng,copy=true,save=true,opts={}){
  const shot=screenshotFrame;
  if(!shot)throw Error('The frozen screenshot frame is no longer available.');
  const crop=clampScreenshotRect(rect,shot.width,shot.height);
  const prefix='data:image/png;base64,';
  // An annotated crop arrives pre-composited from the selector canvas; without
  // annotations the untouched nativeImage crop stays pixel-exact.
  if(typeof renderedPng==='string'&&renderedPng.length>128*1048576)throw Error('That screenshot is too large to save safely.');
  const png=typeof renderedPng==='string'&&renderedPng.startsWith(prefix)?Buffer.from(renderedPng.slice(prefix.length),'base64'):shot.image.crop(crop).toPNG();
  return finishScreenshotPng(png,crop.width,crop.height,copy,save,opts);
}
async function screenshotWindowSources(){
  const sources=await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:360,height:220}});
  return sources.filter(s=>s.name&&!isOwnWindowTitle(s.name)&&s.thumbnail&&!s.thumbnail.isEmpty()).map(s=>{
    const size=s.thumbnail.getSize();
    return {id:s.id,name:s.name,width:size.width,height:size.height,dataUrl:'data:image/png;base64,'+s.thumbnail.toPNG().toString('base64')};
  });
}
async function windowShotImage(id){
  // 4K bounding box: a 1920 cap silently downscaled big windows. Aspect is
  // preserved by desktopCapturer; the thumbnail's real size is reported.
  const sources=await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:3840,height:2160}});
  const source=sources.find(s=>s.id===id);
  if(!source||!source.thumbnail||source.thumbnail.isEmpty())throw Error('That window is no longer available.');
  const size=source.thumbnail.getSize();
  return {png:source.thumbnail.toPNG(),width:size.width,height:size.height};
}
async function commitWindowShot(id,copy=true,save=true,opts={}){
  const shot=await windowShotImage(id);
  return finishScreenshotPng(shot.png,shot.width,shot.height,copy,save,opts);
}
// One-tap full-screen from the side panel. Region/Window open the selector;
// Full captures immediately (honoring delay/format/copy settings) unless the
// include-cursor toggle is on — the cursor is drawn in by the selector, so
// that case opens it in Full mode instead of silently dropping the cursor.
// Never starts or depends on the replay buffer (standby-safe).
let quickShotBusy=false;
async function quickScreenshot(mode){
  if(mode==='last'){await openScreenshot('last');return {opened:true,mode:'last'}}
  const m=validShotMode(mode,'region');
  if(m!=='full'||settings.shotCursor){await openScreenshot(m);return {opened:true,mode:m}}
  if(quickShotBusy||screenshotBusy||(screenshotWin&&!screenshotWin.isDestroyed()))return {opened:false,blocked:true,mode:m};
  quickShotBusy=true;
  try{
    hideSideForShot();
    const delay=[0,3,5,10].includes(+settings.shotDelay)?+settings.shotDelay:0;
    if(delay>0)notice(`Screenshot in ${delay}s`,'Panel hidden — set up your shot.',false);
    await new Promise(r=>setTimeout(r,delay>0?delay*1000:(sideRestoreAfterShot?120:0)));
    const frame=await withTimeout(captureScreenshotFrame(),15000,'Screen capture timed out. Please try again.');
    return await finishScreenshotPng(frame.image.toPNG(),frame.width,frame.height,settings.shotCopy!==false,true,{});
  }finally{quickShotBusy=false;restoreSideAfterShot()}
}
// Phase 8 share flow for stills: a screenshot already under the Discord free
// target is handed over as-is; a bigger one gets a resized/compressed JPG
// copy in the library (original untouched) verified under the target.
async function shareDiscordStill(clip){
  if(fitsDiscordFree(clip.size))return {...clip,shareLabel:discordReadyLabel(clip.size)};
  const image=nativeImage.createFromPath(clip.path);
  if(!image||image.isEmpty())throw Error('That screenshot could not be read for sharing.');
  const size=image.getSize();
  const plan=planShotShare({width:size.width,height:size.height,bytes:clip.size,targetBytes:DISCORD_TARGET_BYTES});
  for(const step of plan.steps){
    const scaled=step.scale<1?image.resize({width:step.width,height:step.height,quality:'best'}):image;
    const jpg=scaled.toJPEG(step.quality);
    if(jpg&&jpg.length&&fitsDiscordFree(jpg.length)){
      const out=unique(path.join(outputDir(),path.parse(clip.name).name+'_discord.jpg'));
      await fs.promises.writeFile(out,jpg);
      const item=catalog({id:`${Date.now()}-${Math.random().toString(36).slice(2,8)}`,path:out,name:path.basename(out),size:jpg.length,created:Date.now(),duration:0,kind:'still',markers:[],label:clip.label||''});
      notice('Discord-ready screenshot ready',discordReadyLabel(jpg.length),false);
      return {...item,shareLabel:discordReadyLabel(jpg.length)};
    }
  }
  throw Error('That screenshot could not be shrunk under the Discord free limit. The original is untouched.');
}
let ocrWorkerPromise=null,ocrQueue=Promise.resolve();
// OCR is session-scoped: the WASM worker can hold tens of MB, so tear it down as soon
// as the selector closes instead of leaving an idle thread in the main process.
async function releaseOcrWorker(){
  const pending=ocrWorkerPromise;ocrWorkerPromise=null;
  if(!pending)return;
  try{const worker=await pending;await worker.terminate()}catch{}
}
// tesseract.js spawns a worker thread and loads WASM + traineddata from real files.
// In a packaged build those assets live beside app.asar, so resolve the unpacked
// paths explicitly. Nothing is loaded until the user asks for OCR.
function ocrPaths(){
  const unpacked=__dirname.replace(/app\.asar([\\/]|$)/i,'app.asar.unpacked$1');
  return {
    workerPath:path.join(unpacked,'node_modules','tesseract.js','src','worker-script','node','index.js'),
    corePath:path.join(unpacked,'node_modules','tesseract.js-core'),
    langPath:path.join(unpacked,'tessdata')
  };
}
async function ocrImage(dataUrl){
  try{
    const prefix='data:image/png;base64,';
    if(typeof dataUrl==='string'&&dataUrl.length>128*1048576)throw Error('That image is too large to read.');
    const image=typeof dataUrl==='string'&&dataUrl.startsWith(prefix)?Buffer.from(dataUrl.slice(prefix.length),'base64'):dataUrl;
    if(!image||!image.length)throw Error('No image was available to read.');
    if(!ocrWorkerPromise){
      const {createWorker}=require('tesseract.js');
      ocrWorkerPromise=createWorker('eng',1,{...ocrPaths(),gzip:true}).catch(e=>{ocrWorkerPromise=null;throw e});
    }
    const worker=await ocrWorkerPromise;
    const run=ocrQueue.then(()=>worker.recognize(image));ocrQueue=run.catch(()=>{});
    const {data}=await run;
    return String(data?.text||'').trim();
  }catch(e){throw Error('Text recognition is unavailable: '+error(e))}
}
let toastTimer=null;
function showToast(title,body){const r=screen.getPrimaryDisplay().workArea;const bounds={x:r.x+r.width-385,y:r.y+23,width:365,height:108};
  // Reuse one toast window: spawning a fresh renderer for every notice caused avoidable lag spikes.
  if(!toast||toast.isDestroyed()){toast=new BrowserWindow({...bounds,transparent:true,frame:false,focusable:false,alwaysOnTop:true,skipTaskbar:true,resizable:false,webPreferences:{sandbox:true,nodeIntegration:false}});toast.setIgnoreMouseEvents(true,{forward:true});toast.setContentProtection(true)}
  else toast.setBounds(bounds);
  const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const html=`<html><body style="margin:0;background:transparent;font:14px Segoe UI,Arial;color:#fff"><div style="border:1px solid #9a3445;border-radius:17px;background:#171318ee;padding:15px 19px;box-shadow:0 10px 28px #0008"><b style="color:#ff536a;font-size:11px;letter-spacing:1.4px">● WICKED CLIPS</b><div style="font-weight:700;margin-top:6px">${esc(title)}</div><div style="color:#b9aeb4;font-size:11px;margin-top:6px">${esc(body)}</div></div></body></html>`;
  toast.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));toast.showInactive();
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{if(toast&&!toast.isDestroyed())toast.hide()},3400)}
function keys(){globalShortcut.unregisterAll();const paused=gameModeActive();
  const targets=[['clipHotkey','Save clip',()=>saveReplay().catch(e=>notice('Clip failed',error(e)))],['durationHotkey','Change duration',cycleDuration],['bufferHotkey','Start/stop',()=>requestCaptureToggle()],['overlayHotkey','Side panel',toggleSide],['bookmarkHotkey','Bookmark moment',addBookmark],['screenshotHotkey','Screenshot',()=>openScreenshot().catch(e=>notice('Screenshot failed',error(e)))],['screenshotFallbackHotkey','Screenshot (Alt)',()=>openScreenshot().catch(e=>notice('Screenshot failed',error(e)))],['gameModeHotkey',paused?'Resume from Game Mode':'Game Mode',toggleGameMode]],seen=new Set(),statuses={};
  for(const [prop,name,handler] of targets){
    // Game Mode keeps exactly one global key: the one that gets us back out.
    if(paused&&prop!=='gameModeHotkey'){statuses[name]='Paused in Game Mode';continue}
    const key=settings[prop];if(!validateHotkey(key)){statuses[name]='Invalid accelerator';continue}
    if(seen.has(key.toLowerCase())){statuses[name]='Already assigned';continue}
    seen.add(key.toLowerCase());
    try{statuses[name]=globalShortcut.register(key,handler)?'Active':'Reserved by Windows or another app'}catch(e){statuses[name]=error(e)}
  }
  hotkeyStatuses=statuses;update()}
function requestCaptureToggle(){const want=!captureDesired;captureDesired=want;try{if(want&&(!captureWin||captureWin.isDestroyed()))makeCaptureWindow();dispatchCapture({action:want?'start':'stop'})}catch(e){notice('Capture control failed',error(e))}}
function cycleDuration(){const index=DURATIONS.indexOf(settings.duration);settings.duration=DURATIONS[(index+1)%DURATIONS.length];write(settingsFile(),settings);update();notice('Replay length changed',fmt(settings.duration),false)}
// Bookmarks are stored as absolute timestamps while the rolling buffer runs. When a clip is
// saved they are converted to seconds inside that clip, so a marker always lands on the moment
// it was pressed regardless of which replay window is active.
function addBookmark(){
  if(!recording){notice('Replay is not running','Start the replay buffer before dropping a bookmark.');return}
  const now=Date.now();bookmarks.push(now);bookmarks=bookmarks.filter(t=>now-t<6*60000).slice(-120);
  notice('Bookmark added',settings.bookmarkSavesClip?'Saving this clip now — the bookmark is marked on it.':'It will be marked on the next saved clip.',false);update();
  if(settings.bookmarkSavesClip)saveReplay().catch(e=>notice('Clip failed',error(e)));
}
function addClipMarker(id,seconds){
  const c=safeClip(id);const at=Math.max(0,Math.min(Number(c.duration)||0,Number(seconds)||0));
  c.markers=[...(c.markers||[]),{seconds:+at.toFixed(1),label:'Bookmark'}].sort((a,b)=>a.seconds-b.seconds).slice(0,60);
  write(catalogFile(),clips);send('library',listClips());notice('Moment bookmarked',`Marker added at ${fmt(at)}.`,false);return c.markers;
}
let rebuildTray=()=>{};
function makeTray(){tray=new Tray(icon());tray.setToolTip('Wicked Clips — Standalone instant replays');rebuildTray=()=>tray.setContextMenu(Menu.buildFromTemplate([
  {label:recording?'● Recording — replay buffer ON':'○ Standby — not recording',enabled:false},{label:gameModeActive()?'🎮 Game Mode ON — click to resume':'🎮 Game Mode — pause for gaming',click:toggleGameMode},{label:'Open Wicked Clips',click:()=>openWindow()},{label:'Open Side Panel',click:toggleSide},{label:'Take Screenshot',click:()=>{openScreenshot().catch(e=>notice('Screenshot failed',error(e)))}},{label:'Save Replay',click:()=>saveReplay().catch(e=>notice('Clip failed',error(e)))},{label:recording?'Stop — go to standby':'Start recording',click:()=>{requestCaptureToggle()}},
  {type:'separator'},{label:'Open Clip Folder',click:()=>shell.openPath(outputDir())},{label:'Quit',click:()=>{shouldQuit=true;app.quit()}}
  ]));rebuildTray();tray.on('click',toggleSide);tray.on('double-click',()=>openWindow())}
async function sources(){const raw=await desktopCapturer.getSources({types:['screen','window'],thumbnailSize:{width:0,height:0}});return raw.filter(s=>s.id.startsWith('screen:')||!(/wicked clips/i.test(s.name))).map(s=>({id:s.id,name:s.name,kind:s.id.startsWith('screen:')?'desktop':'game'}))}
function setCaptureHandler(){session.defaultSession.setDisplayMediaRequestHandler(async(_request,callback)=>{try{const sourceList=await desktopCapturer.getSources({types:['screen','window'],thumbnailSize:{width:0,height:0}});
  const desired=sourceList.find(s=>s.id===settings.captureSourceId)||sourceList.find(s=>s.name===settings.captureSourceName)||(settings.captureSourceId?null:sourceList.find(s=>settings.captureMode==='desktop'?s.id.startsWith('screen:'):!s.id.startsWith('screen:')&&!/wicked clips/i.test(s.name)));
  if(!desired)throw Error('Selected capture source is unavailable; choose a different display or game window.');liveSource=desired.name;callback({video:desired,audio:process.platform==='win32'&&['system','both'].includes(settings.audioMode)&&!nativeAudioAvailable()?'loopback':undefined});update();
  }catch(e){console.error('Capture source failure:',error(e));callback(null)}},{useSystemPicker:false})}
function recordDir(){const base=path.join(pathBase(),'buffer');fs.mkdirSync(base,{recursive:true});return base}
// Each recordStart creates a fresh session_N folder. Stopping for a quality/source change,
// an encoder crash or an auto-restart used to strand that folder forever — several hundred
// MB each at normal bitrates. Delete it only after FFmpeg has closed it AND every save
// still reading its segments has released its hold, so in-flight clips are never truncated.
const activeSaveDirs=new Map(),pendingDirCleanup=new Set(),removingDirs=new Map();
function holdSaveDir(dir){
  if(!dir)return;
  activeSaveDirs.set(dir,(activeSaveDirs.get(dir)||0)+1);
  // If an encoder-close cleanup already started, abort it before it can delete
  // segments a newly queued save is about to read. The aborted removal's finally
  // block re-arms cleanup once this hold is released.
  const removing=removingDirs.get(dir);
  if(removing)removing.abort();
}
function cleanupSessionDir(dir){
  if(!dir)return;
  if((activeSaveDirs.get(dir)||0)>0){pendingDirCleanup.add(dir);return}
  if(removingDirs.has(dir))return;
  const controller=new AbortController();removingDirs.set(dir,controller);
  fs.promises.rm(dir,{recursive:true,force:true,signal:controller.signal}).catch(()=>{}).finally(()=>{
    if(removingDirs.get(dir)===controller)removingDirs.delete(dir);
    if(controller.signal.aborted){
      if((activeSaveDirs.get(dir)||0)>0)pendingDirCleanup.add(dir);
      else cleanupSessionDir(dir);
    }else pendingDirCleanup.delete(dir);
  });
}
function releaseSaveDir(dir){
  if(!dir)return;
  const n=(activeSaveDirs.get(dir)||0)-1;
  if(n<=0){activeSaveDirs.delete(dir);if(pendingDirCleanup.has(dir))cleanupSessionDir(dir)}
  else activeSaveDirs.set(dir,n);
}
// Startup sweep: a crash/power loss strands buffer/session_* folders (hundreds of
// MB each) that cleanupSessionDir never got to remove. Runs once, after the
// single-instance lock, before capture starts. planOrphanSweep only removes
// stale, real session dirs — never the active/held session or user clips.
async function sweepOrphanBufferDirs(){
  try{
    const base=recordDir();
    const entries=[];
    for(const e of await fs.promises.readdir(base,{withFileTypes:true})){
      if(!/^session_\d+$/.test(e.name))continue;
      const full=path.join(base,e.name);
      try{const st=await fs.promises.lstat(full);entries.push({name:e.name,path:full,mtimeMs:st.mtimeMs,isDirectory:st.isDirectory(),isSymlink:st.isSymbolicLink()})}catch{}
    }
    const active=[engine?.dir,...activeSaveDirs.keys(),...pendingDirCleanup].filter(Boolean);
    const {remove}=planOrphanSweep(entries,{now:Date.now(),activePaths:active});
    for(const entry of remove){
      try{await fs.promises.rm(entry.path,{recursive:true,force:true});orphanSweepRemoved.push(entry.name);console.log('Wicked Clips: removed orphaned buffer session',entry.name)}
      catch(e){console.warn('Wicked Clips: could not remove orphaned buffer session',entry.name,error(e))}
    }
    if(orphanSweepRemoved.length)console.log(`Wicked Clips: startup sweep removed ${orphanSweepRemoved.length} orphaned buffer session(s): ${orphanSweepRemoved.join(', ')}`);
  }catch(e){console.warn('Wicked Clips: orphan buffer sweep skipped:',error(e))}
  return orphanSweepRemoved;
}

// The WickedAudio helper is bundled inside the main app and only ever run
// by this process (windowsHide, registered in activeChildren, killed on
// stop/quit) — nothing for the user to install or launch separately.
function stopAudioSilence(ctx){if(ctx.audioSilenceTimer){clearInterval(ctx.audioSilenceTimer);ctx.audioSilenceTimer=null}}
// FFmpeg's fd-3 audio pipe died (write EPIPE). This used to be the uncaught-
// exception dialog: try/catch cannot see the async stream error. Now the pipe
// is marked dead once, silence stops, the helper is killed so it cannot pile
// audio into a corpse, and — only if this engine is still the live one and
// not already stopping — the existing bounded restart recovery rebuilds the
// buffer (respawning the helper alone cannot revive a dead FFmpeg pipe).
// The delay lets a dying FFmpeg's own close handler win first: if the encoder
// is gone, engine/alive have already flipped and this does nothing.
function onAudioPipeDead(ctx,e){
  if(ctx.audioPipeDead)return;ctx.audioPipeDead=true;
  lastAudioError='Audio pipe closed: '+error(e);
  lastCrashReason='audio pipe: '+error(e);
  stopAudioSilence(ctx);
  if(ctx.audioChild&&!ctx.audioChild.killed)try{ctx.audioChild.kill()}catch{}
  if(ctx.stopping||shouldQuit||engine!==ctx||!ctx.alive)return;
  audioActive=false;update();
  setTimeout(()=>{
    if(ctx.stopping||shouldQuit||engine!==ctx||!ctx.alive)return;
    if(!shouldAutoRestart({shouldQuit,gameMode:gameModeActive(),captureDesired,wasRecording:recording||captureDesired})){
      notice('Game sound stopped','The audio pipe closed, so this replay continues without game sound. Restart replay to restore it.',false);update();return;
    }
    if(allowRestart()){
      notice('Audio pipe closed','Rebuilding the replay buffer so game sound comes back…',false);
      setTimeout(()=>{if(!ctx.stopping&&!shouldQuit&&engine===ctx&&ctx.alive&&captureDesired){try{dispatchCapture({action:'restart'})}catch(err){notice('Capture restart failed',error(err))}}},lastRestartDelayMs).unref?.();
    }else{
      stopToStandby('The audio pipe kept closing.');
      try{dispatchCapture({action:'stop'})}catch{}
    }
    update();
  },750).unref?.();
}
function startAudioSilence(ctx){
  // Keep FFmpeg's audio pipe fed with silence while the helper recovers, so
  // a device unplug can never stall segment muxing or desync the buffer.
  if(ctx.audioSilenceTimer||ctx.audioPipeDead)return;
  const silence=Buffer.alloc(48000*8/10); // 100 ms of 48 kHz stereo float32
  ctx.audioSilenceTimer=setInterval(()=>{
    if(ctx.stopping||!ctx.alive||engine!==ctx||ctx.audioPipeDead){stopAudioSilence(ctx);return}
    const input=ctx.child.stdio[3];
    if(input?.writable&&input.writableLength<1048576)safeWrite(input,silence,{onError:ctx.audioPipeError});
  },100);
  ctx.audioSilenceTimer.unref?.();
}
function spawnAudioHelper(ctx,deviceId){
  ctx.audioDeviceUsed=deviceId;lastAudioDevice=deviceId;
  const helper=registerChild(spawn(audioPath(),['capture',deviceId],{stdio:['ignore','pipe','pipe'],windowsHide:true}));
  ctx.audioChild=helper;let audioErrors='',settled=false,sawData=false;
  helper.stdout.on('data',chunk=>{
    if(!ctx.alive||ctx.stopping||ctx.audioPipeDead||!ctx.child.stdio[3]?.writable)return;
    if(!sawData){sawData=true;stopAudioSilence(ctx);if(engine===ctx){audioActive=true;update()}}
    const input=ctx.child.stdio[3];
    // Backpressure: pause the helper instead of silently dropping audio.
    if(input.writableLength>1048576){helper.stdout.pause();input.once('drain',()=>{try{helper.stdout.resume()}catch{}});return}
    safeWrite(input,chunk,{onError:ctx.audioPipeError});
  });
  helper.stderr.on('data',b=>{audioErrors=(audioErrors+b.toString()).slice(-1200)});
  const gone=reason=>{
    if(settled)return;settled=true;
    if(ctx.stopping||shouldQuit||engine!==ctx||!ctx.alive||ctx.audioPipeDead)return;
    lastAudioError=reason;audioActive=false;update();
    const plan=planAudioRecovery(ctx.audioRecoveries);
    startAudioSilence(ctx);
    if(plan.action==='respawn-default'&&allowRestart()){
      ctx.audioRecoveries=plan.attempt;audioRecoveriesTotal++;
      backend='wasapi-device-recovering';
      notice('Audio device changed',`${reason} Switching game sound to the Windows default output — recording continues.`,false);
      setTimeout(()=>{if(!ctx.stopping&&!shouldQuit&&engine===ctx&&ctx.alive&&!ctx.audioPipeDead)spawnAudioHelper(ctx,'default')},Math.max(plan.delayMs,lastRestartDelayMs)).unref?.();
    }else{
      backend='wasapi-device-silent';
      notice('Game sound stopped',`${reason} Video keeps recording; check the output device in Settings, then restart replay.`);
    }
    update();
  };
  // Helper pipe errors route into the same bounded recovery as a helper exit.
  guardStream(helper.stdout,e=>gone('Audio helper stream closed: '+error(e)));
  guardStream(helper.stderr);
  helper.on('error',e=>gone('Audio helper could not start: '+error(e)));
  helper.on('close',code=>{if(code!==0)gone((audioErrors.trim().split(/\r?\n/).pop()||`Audio helper exited with code ${code}.`).slice(0,200))});
  return helper;
}
async function recordStart(container='webm'){
  if(engine)throw Error('Replay is already starting or active.');verifyFFmpeg();
  const useNative=nativeAudioAvailable()&&['system','both'].includes(settings.audioMode);
  if(!useNative&&settings.audioDeviceId!=='default'&&['system','both'].includes(settings.audioMode))notice('Using Windows default output','The per-device audio helper is not in this build, so game sound comes from the Windows default output instead of the selected device.');
  const dir=path.join(recordDir(),`session_${Date.now()}`);fs.mkdirSync(dir,{recursive:true});
  backend=useNative?'wasapi-device':'electron-default';
  const inputFormat=container==='mp4'?'mp4':container==='matroska'?'matroska':'webm';
  const args=['-hide_banner','-loglevel','warning','-fflags','+genpts','-f',inputFormat,'-i','pipe:0'];
  if(useNative){args.push('-thread_queue_size','128','-f','f32le','-ar','48000','-ac','2','-i','pipe:3')}
  // Separate tracks (off by default, Settings toggle): Mix + Game + Microphone
  // preserved in the clip so export sliders can remix later. See lib/audio-tracks.
  args.push(...captureAudioArgs({useNative,audioMode:settings.audioMode,
    separate:settings.separateAudioTracks===true,lowResource:settings.lowResource}));
  args.push('-f','segment','-segment_time','2','-reset_timestamps','1','-segment_format','matroska',path.join(dir,'seg_%09d.mkv'));
  const child=registerChild(spawn(ffmpegPath(),args,{stdio:['pipe','ignore','pipe',...(useNative?['pipe']:[])],windowsHide:true}));
  const ctx={child,dir,stderr:'',started:Date.now(),stopping:false,alive:true,audioChild:null,audioRecoveries:0,audioSilenceTimer:null,audioDeviceUsed:useNative?(settings.audioDeviceId||'default'):'',bytesDropped:0,overloaded:false,container,audioPipeDead:false,audioPipeError:null,stdinPipeDead:false,stdinPipeError:null};engine=ctx;ctx.audioPipeError=e=>onAudioPipeDead(ctx,e);ctx.stdinPipeError=e=>{if(!ctx.stopping)console.warn('Chunk write failed:',error(e))};lastAudioDevice=ctx.audioDeviceUsed;
  child.stderr.on('data',b=>{ctx.stderr=(ctx.stderr+b.toString()).slice(-3000)});
  // A stopped/reconfigured engine can close after its replacement is already live.
  // Only the current engine may clear the global recording flags, otherwise the
  // slow close of an old FFmpeg process silently turns a healthy replay buffer off.
  child.on('error',e=>{ctx.alive=false;if(engine===ctx){recording=false;audioActive=false;engine=null}stopAudioSilence(ctx);if(ctx.audioChild&&!ctx.audioChild.killed)ctx.audioChild.kill();cleanupSessionDir(ctx.dir);notice('Capture engine failed',error(e));update()});
  child.on('close',code=>{ctx.alive=false;if(engine===ctx){recording=false;audioActive=false;engine=null}stopAudioSilence(ctx);if(ctx.audioChild&&!ctx.audioChild.killed)ctx.audioChild.kill();cleanupSessionDir(ctx.dir);
    if(!ctx.stopping&&code!==0&&!shouldQuit){
      const why=(ctx.stderr.trim().split(/\r?\n/).pop()||`FFmpeg returned ${code}.`).slice(0,160);
      lastCrashReason=why;
      if(allowRestart()){notice('Encoder restarting',why+' Rebuilding the replay buffer…',false);setTimeout(()=>{try{if(!shouldAutoRestart({shouldQuit,gameMode:gameModeActive(),captureDesired,wasRecording:true})){update();return}dispatchCapture({action:'restart'});update()}catch(e){notice('Encoder restart failed',error(e))}},lastRestartDelayMs)}
      else stopToStandby(why);
    }
    update()});
  guardStream(child.stdin,e=>{ctx.stdinPipeDead=true;lastCrashReason='capture stdin pipe: '+error(e);if(!ctx.stopping)console.warn('Wicked capture stdin:',error(e))});
  if(useNative)guardStream(child.stdio[3],ctx.audioPipeError);
  if(useNative)spawnAudioHelper(ctx,settings.audioDeviceId||'default');
  update();return {started:true,source:liveSource};
}
function recordChunk(data){const ctx=engine;if(!ctx||ctx.stopping||!ctx.alive||ctx.stdinPipeDead)return;if(!data)return;
  // Zero-copy view: the IPC ArrayBuffer is written straight to FFmpeg without an extra alloc/copy.
  const buf=ArrayBuffer.isView(data)?Buffer.from(data.buffer,data.byteOffset,data.byteLength):data instanceof ArrayBuffer?Buffer.from(data):Buffer.from(data);
  if(!buf.length)return;
  if(ctx.child.stdin.writableLength>16*1048576){
    if(!ctx.overloaded){
      ctx.overloaded=true;ctx.stopping=true;
      if(allowRestart()){
        notice('Capture overloaded','The encoder is falling behind. Rebuilding the replay buffer — lower the resolution or quality if it keeps happening.');
        setTimeout(()=>{if(captureDesired){try{dispatchCapture({action:'restart'})}catch(e){notice('Capture restart failed',error(e))}}},lastRestartDelayMs).unref?.();
      }else stopToStandby('The encoder kept falling behind.');
    }
    safeEnd(ctx.child.stdin);
    // The worker restart normally stops this encoder via recordStop; if the
    // worker is dead too, do not leak a hung FFmpeg holding the session dir.
    setTimeout(()=>{if(ctx.alive)stopChild(ctx.child,{graceMs:1000}).then(r=>{if(r.forced)notice('Capture engine stopped','The overloaded encoder did not exit and was force-stopped.')}).catch(()=>{})},6000).unref?.();
    return;
  }
  safeWrite(ctx.child.stdin,buf,{onError:ctx.stdinPipeError})}
function recordReady(meta={}){if(!engine)throw Error('Recorder did not start');recording=true;
  // Intent (captureDesired) is owned by main: set only by Start/toggle, the
  // start-on-open opt-in, or Game Mode resume. A start finishing after a
  // manual stop must never flip it back on and resurrect capture later.
  liveSource=settings.captureSourceName||(settings.captureMode==='desktop'?'Full Desktop':'Game Window');audioActive=!!meta.audioActive;update();const actual=captureHealth.width&&captureHealth.height?`${captureHealth.width}×${captureHealth.height}`:settings.resolution;notice('Instant replay is live',`${settings.fps} FPS • ${actual} • up to 5m rolling buffer`,false);return true}
async function recordStop(){const ctx=engine;if(!ctx)return true;ctx.stopping=true;stopAudioSilence(ctx);recording=false;audioActive=false;engine=null;update();
  // End stdin AND wait: returning immediately leaked a hung segment FFmpeg that
  // kept its session folder (and CPU) through restarts and quit. stopChild
  // escalates kill -> SIGKILL on a bounded timer and reports what happened.
  const [seg]=await Promise.all([stopChild(ctx.child,{graceMs:3000,killMs:1500}),ctx.audioChild?stopChild(ctx.audioChild,{graceMs:500,killMs:500}):Promise.resolve(null)]);
  if(seg.error){lastCrashReason='encoder stop: '+seg.error;notice('Capture engine stop problem',seg.error)}
  else if(seg.forced){lastCrashReason='encoder force-stopped after stdin EOF timeout';notice('Capture engine force-stopped','The encoder did not exit after its input closed, so it was killed. The replay buffer can restart cleanly.')}
  update();return true}
// Non-blocking rolling-buffer cleanup. The original synchronous version walked
// every segment with statSync/unlinkSync on the main thread every 3 seconds,
// which could stutter the dashboard during long sessions.
let pruning=false,lastPruneAt=0;
async function prune(){
  const ctx=engine;if(!ctx||pruning)return;
  if(settings.lowResource&&Date.now()-lastPruneAt<9000)return;
  pruning=true;lastPruneAt=Date.now();
  try{
    const names=(await fs.promises.readdir(ctx.dir)).filter(n=>/^seg_\d{9}\.mkv$/.test(n)).sort();
    const newestIndex=names.length?parseInt(names[names.length-1].slice(4,13),10):0;
    const candidates=names.filter(n=>parseInt(n.slice(4,13),10)<newestIndex-150);
    const segments=await Promise.all(candidates.map(async name=>{
      const file=path.join(ctx.dir,name);
      try{const st=await fs.promises.stat(file);return {path:file,mtime:st.mtimeMs,size:st.size}}catch{return null}
    }));
    // staleSegments protects the newest entry; candidates are all far from newest,
    // so append a synthetic newest marker to keep that contract exact.
    if(names.length)segments.push({path:path.join(ctx.dir,names[names.length-1]),mtime:Date.now(),size:1});
    for(const s of staleSegments(segments.filter(Boolean),Date.now(),335000,savedLocks)){
      try{await fs.promises.unlink(s.path)}catch{}
    }
  }catch{}finally{pruning=false}
}
function sanitizeCatalog(raw){
  if(!Array.isArray(raw))return [];
  const seen=new Set(),out=[];
  for(const c of raw){
    if(!c||typeof c.path!=='string'||!c.path)continue;
    const id=String(c.id||c.path);if(seen.has(id))continue;seen.add(id);
    out.push({id,path:c.path,name:typeof c.name==='string'&&c.name?c.name:path.basename(c.path),
      size:Number.isFinite(+c.size)?Math.max(0,+c.size):0,created:Number.isFinite(+c.created)?+c.created:0,
      duration:Number.isFinite(+c.duration)?Math.max(0,+c.duration):0,
      kind:['original','discord','vertical','gif','still','raw'].includes(c.kind)?c.kind:'original',
      markers:Array.isArray(c.markers)?c.markers.filter(m=>m&&Number.isFinite(+m.seconds)).slice(0,60).map(m=>({seconds:+m.seconds,label:String(m.label||'Bookmark').slice(0,40)})):[],source:typeof c.source==='string'?c.source.slice(0,120):'',label:sanitizeClipLabel(c.label),tags:sanitizeClipTags(c.tags),cloudUrl:typeof c.cloudUrl==='string'?c.cloudUrl.slice(0,300):''});
  }
  return out;
}
function catalog(item){clips.unshift(item);write(catalogFile(),clips);send('library',listClips());return item}

function listClips(){clips=clips.filter(c=>fs.existsSync(c.path));return clips.map(({id,name,size,created,duration,kind,markers,source,cloudUrl,label,tags})=>({id,name,size,created,duration,kind,markers:markers||[],source:source||'',cloudUrl:cloudUrl||'',label:label||'',tags:tags||[]}))}
function safeClip(id){const c=clips.find(x=>x.id===String(id));if(!c||!fs.existsSync(c.path))throw Error('Clip file is missing. Refresh your clip library.');return c}

// Recently Deleted: trashing a saved clip moves its file into a hidden subfolder and keeps
// a small catalog so it can be restored. Nothing is permanently removed until the user
// empties the bin; startup self-heals stale entries whose file disappeared. All work is
// on-demand user action — there is no sweeper or background timer.
const trashDir=()=>path.join(outputDir(),'.wicked-trash');
const trashLog=()=>path.join(pathBase(),'trash.json');
let trash=[];
function loadTrash(){try{trash=JSON.parse(fs.readFileSync(trashLog(),'utf8'));if(!Array.isArray(trash))trash=[]}
  catch{trash=[]}let changed=false;
  trash=trash.filter(entry=>{if(entry&&fs.existsSync(entry.path))return true;changed=true;return false});
  if(changed)saveTrash();return trash}
function saveTrash(){try{fs.mkdirSync(path.dirname(trashLog()),{recursive:true});fs.writeFileSync(trashLog(),JSON.stringify(trash),'utf8')}catch(e){console.warn('Wicked trash catalog:',error(e))}}
function trashSnapshot(){loadTrash();return trash.map(t=>({...t,ageDays:Math.max(0,Math.floor((Date.now()-(+t.deletedAt||0))/86400000))}))}
const movingClipIds=new Set();
function moveProgress(label){let last=-1;return (done,total)=>{const pct=total?Math.min(100,Math.floor(done/total*100)):100;if(pct!==last){last=pct;send('progress',{value:pct,label})}}}
async function trashClip(id){const c=safeClip(id);if(activeClipPaths.has(c.path))throw Error('That clip is exporting right now. Wait for the export to finish.');
  if(movingClipIds.has(String(id)))throw Error('That clip is already being moved. Wait for it to finish.');
  movingClipIds.add(String(id));
  try{loadTrash();try{await fs.promises.mkdir(trashDir(),{recursive:true})}
  catch(e){throw Error('Could not prepare the recycle folder: '+error(e))}
  const stamped=`${Date.now()}-${c.name}`,dest=path.join(trashDir(),stamped);
  // Async streamed move: copyFileSync of a multi-GB clip froze the main process
  // (dashboard, hotkeys, tray) for the whole copy. moveFile renames when it can
  // and otherwise copies to a temp file, verifies size, then renames into place.
  try{await moveFile(c.path,dest,{onProgress:moveProgress('Moving clip to Recently Deleted…')})}
  catch(e){throw Error('Could not move the clip to Recently Deleted: '+error(e))}
  // Keep the full clip record in the bin. Restoring used to rebuild only name/path/size,
  // which silently dropped duration, kind and every bookmark marker on the clip.
  const entry={id:String(c.id),name:c.name,path:dest,originalPath:c.path,deletedAt:Date.now(),size:(await fs.promises.stat(dest)).size,
    created:+c.created||Date.now(),duration:+c.duration||0,kind:c.kind||'original',markers:Array.isArray(c.markers)?c.markers:[],source:c.source||'',label:c.label||'',tags:c.tags||[],cloudUrl:c.cloudUrl||''};
  trash.unshift(entry);clips=clips.filter(x=>x!==c);saveTrash();write(catalogFile(),clips);send('library',listClips());send('trash',trashSnapshot());
  // Favorites live in renderer localStorage, keyed by clip id. Keeping the same id in the
  // bin means a restored clip keeps its favorite state; the renderer prunes stale ids itself.
  return trashSnapshot()}finally{movingClipIds.delete(String(id))}}
async function restoreClip(id){loadTrash();const i=trash.findIndex(t=>String(t.id)===String(id));if(i<0)throw Error('That clip is no longer in Recently Deleted.');
  const entry=trash[i];if(!fs.existsSync(entry.path)){trash.splice(i,1);saveTrash();throw Error('The deleted clip file is missing.')}
  if(activeClipPaths.has(entry.path))throw Error('That clip is exporting right now. Wait for the export to finish.');
  if(movingClipIds.has(String(id)))throw Error('That clip is already being moved. Wait for it to finish.');
  movingClipIds.add(String(id));
  try{
  let dest=entry.originalPath||path.join(outputDir(),entry.name);
  if(fs.existsSync(dest)){const ext=path.extname(dest),base=dest.slice(0,-ext.length);dest=`${base}-restored-${Date.now()}${ext}`}
  try{await moveFile(entry.path,dest,{onProgress:moveProgress('Restoring clip…')})}
  catch(e){throw Error('Could not restore the clip: '+error(e))}
  trash.splice(trash.indexOf(entry),1);saveTrash();
  // Reuse the original id and metadata so bookmarks, duration, kind and favorites
  // survive the trash to restore round trip exactly.
  clips.unshift({id:String(entry.id||Date.now()),name:path.basename(dest),path:dest,size:(await fs.promises.stat(dest)).size,
    created:+entry.created||Date.now(),duration:+entry.duration||0,kind:entry.kind||(dest.endsWith('.mp4')?'discord':'raw'),
    markers:Array.isArray(entry.markers)?entry.markers:[],source:entry.source||'',label:entry.label||'',tags:entry.tags||[],cloudUrl:entry.cloudUrl||''});
  write(catalogFile(),clips);send('library',listClips());send('trash',trashSnapshot());
  return {clip:clips[0],trash:trashSnapshot()}}finally{movingClipIds.delete(String(id))}}
async function purgeTrash(id){loadTrash();const i=id?trash.findIndex(t=>String(t.id)===String(id)):0;
  if(i<0)throw Error('That clip is no longer in Recently Deleted.');
  const [entry]=trash.splice(i,1);try{await fs.promises.unlink(entry.path)}catch{}
  saveTrash();return trashSnapshot()}
// On-demand read of the output folder and its subfolders. refreshLibrary() already reads
// the same files every time the user opens the library, so this adds no watcher or polling.
async function storageStats(){const dir=outputDir();const groups={'Saved clips':0,'Discord exports':0,'Screenshots':0,'Recently Deleted':0,'Segments & other':0};let files=0;
  const walk=async(d,depth)=>{if(depth>4)return;let entries=[];try{entries=await fs.promises.readdir(d,{withFileTypes:true})}catch{return}
    for(const e of entries){const p=path.join(d,e.name);if(e.isDirectory()){await walk(p,depth+1);continue}
      if(!e.isFile())continue;let size=0;try{size=(await fs.promises.stat(p)).size}catch{continue}
      files++;
      if(p.startsWith(trashDir()+path.sep))groups['Recently Deleted']+=size;
      else if(/\.(png|jpe?g)$/i.test(e.name))groups['Screenshots']+=size;
      else if(/\.(webm|mkv|mp4)$/i.test(e.name))groups[/\.mp4$/i.test(e.name)?'Discord exports':'Saved clips']+=size;
      else groups['Segments & other']+=size;
    }};
  await walk(dir,0);
  const total=Object.values(groups).reduce((a,b)=>a+b,0);
  return {total,files,groups,freeMB:metrics().diskFreeMB}}
// Electron 45 replaced clipboard.writeImage with the W3C ClipboardItem API. Both video
// stills and screenshots share this path so PNG bytes are copied the same way everywhere.
async function writeClipboardPng(png){
  if(!png||!png.length)throw Error('There are no PNG bytes to copy.');
  try{await clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(png)],{type:'image/png'})})]);return true}
  catch(e){console.warn('Wicked Clips clipboard PNG:',error(e));return false}
}
// Copy the clip's H.264 Matroska source to the clipboard as PNG bytes via the bundled FFmpeg.
// A short, bounded helper invocation only on explicit user action; no dependency added.
async function copyClipImage(id){const c=safeClip(id);
  if(c.kind==='still'){
    const raw=await fs.promises.readFile(c.path);
    const png=/\.png$/i.test(c.path)?raw:nativeImage.createFromBuffer(raw).toPNG();
    if(!png||!png.length)throw Error('That screenshot could not be read.');
    const copied=await writeClipboardPng(png);
    if(!copied)throw Error('Clipboard access was unavailable.');
    return {ok:true};
  }
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'wicked-copy-'));
  try{const out=path.join(tmp,'clip.png');
    await new Promise((resolve,reject)=>{const p=registerChild(spawn(ffmpegPath(),['-hide_banner','-loglevel','error','-ss','1','-i',c.path,'-frames:v','1','-vf','scale=1280:-2','-y',out],{windowsHide:true}));
      const timer=setTimeout(()=>p.kill(),12000);let err='';p.stderr.on('data',b=>err=(err+b.toString()).slice(-800));
      p.on('error',reject);p.on('close',code=>{clearTimeout(timer);if(code!==0)reject(Error(err||`FFmpeg exited ${code}`));else resolve()})});
    const png=nativeImage.createFromPath(out).toPNG();
    if(!png||!png.length)throw Error('FFmpeg produced an empty frame.');
    if(!await writeClipboardPng(png))throw Error('Clipboard access was unavailable.');
    return {ok:true};
  }finally{try{await fs.promises.rm(tmp,{recursive:true,force:true})}catch{}}}
// Saved-clip retention. The rolling buffer prunes its own segments every 3 seconds, but
// saved clips used to accumulate forever. Keep only the newest N (settings.maxClips,
// 0 = unlimited). Sources actively feeding an export are never deleted, and pruning is
// deferred for the whole duration of a batch so queued clips stay available.
const activeClipPaths=new Set();
let batching=false,pruningClips=false,retentionAgain=false;
async function enforceRetention(){
  if(batching)return;
  if(pruningClips){retentionAgain=true;return}
  pruningClips=true;
  try{
    const limit=Number(settings.maxClips)||0;
    const capGB=Number(settings.storageCapGB)||0;
    const byCount=clipsToPrune(clips,limit);
    const byBytes=capGB>0?clipsToPruneBytes(clips,capGB*1073741824):[];
    const doomed=[...new Map([...byCount,...byBytes].map(c=>[c.id,c])).values()].filter(c=>!activeClipPaths.has(c.path));
    if(!doomed.length)return;
    // Drop pruned clips from the in-memory catalog AND tell the renderer first, then
    // delete the files. This closes the window where a clip is still addressable by
    // clip-url but its file has already been unlinked (which threw "Clip file is missing").
    const gone=new Set(doomed.map(c=>c.id));
    clips=clips.filter(c=>!gone.has(c.id));
    write(catalogFile(),clips);
    send('library',listClips());
    for(const c of doomed){try{await fs.promises.unlink(c.path)}catch{}}
    notice('Clip library trimmed',`Removed ${doomed.length} oldest clip${doomed.length===1?'':'s'}${limit?` (keeping the newest ${limit})`:''}${capGB>0?` to stay under ${capGB} GB`:''}.`);
  }finally{
    pruningClips=false;
    if(retentionAgain){retentionAgain=false;setImmediate(()=>{enforceRetention().catch(()=>{})})}
  }
}
const activeFfmpeg=new Set();
function ffmpeg(args,{progress,timeoutMs=15*60*1000}={}){verifyFFmpeg();return new Promise((resolve,reject)=>{const cmd=registerChild(spawn(ffmpegPath(),['-hide_banner','-nostdin',...args],{windowsHide:true})),lines=[];let settled=false;
    activeFfmpeg.add(cmd);
    const timer=setTimeout(()=>{try{cmd.kill()}catch{}setTimeout(()=>{try{cmd.kill('SIGKILL')}catch{}},3000).unref?.();
      if(!settled){settled=true;activeFfmpeg.delete(cmd);reject(Error('FFmpeg timed out after '+Math.round(timeoutMs/1000)+'s and was stopped. Try a shorter clip or lower quality.'))}},timeoutMs);
    if(timer.unref)timer.unref();
    cmd.stderr.on('data',d=>{const t=d.toString();lines.push(t);if(lines.length>30)lines.shift();if(progress)progress(t)});
    cmd.on('error',e=>{clearTimeout(timer);activeFfmpeg.delete(cmd);if(!settled){settled=true;reject(Error('Cannot start bundled FFmpeg: '+error(e)))}});
    cmd.on('close',code=>{clearTimeout(timer);activeFfmpeg.delete(cmd);if(settled)return;settled=true;code===0?resolve(lines.join('')):reject(Error('FFmpeg exited with code '+code+': '+lines.join('').slice(-850)))})})}
async function durationOf(file){try{await ffmpeg(['-i',file],{timeoutMs:30000});}catch(e){const m=error(e).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);if(m)return +m[1]*3600+ +m[2]*60+ +m[3]}return 0}
async function saveReplay(){
  const ctx=engine;if(!ctx||!recording)throw Error('Start the replay buffer before saving a clip.');
  // Refuse to start a save on a nearly full drive: a truncated clip is worse
  // than a clear warning, and the rolling buffer keeps recording meanwhile.
  const target=path.join(outputDir(),'.space-probe');const free=freeBytes(target);
  if(free!==null&&free<512*1048576)throw Error('Less than 512 MB free in the clip folder. Free some space, then save again.');
  // Freeze the replay window at request time. The job may wait behind another save; using
  // its execution time would pull in later segments and misattribute bookmarks.
  const requestedAt=Date.now();
  // excludeLatest=true while recording to avoid a segment FFmpeg is still writing.
  // If that leaves nothing (very short buffer), fall back to including the latest segment.
  let segments=selectSegments(listSegments(ctx.dir),settings.duration,requestedAt,recording);
  if(!segments.length)segments=selectSegments(listSegments(ctx.dir),settings.duration,requestedAt,false);
  if(!segments.length)throw Error('Replay is warming up. Record for 4–6 seconds, then try again.');
  if(saveTasks>=3)throw Error('Three clips are already saving. Wait a few seconds, then save again.');
  const wanted=settings.duration;saveTasks++;update();notice('Replay captured',`Saving up to ${fmt(wanted)} in the background…`,false);
  const ext=ctx.container==='webm'?'webm':'mkv',muxer=ctx.container==='webm'?'webm':'matroska';
  // Hold the session before queueing. If the hold is only taken inside the job, a
  // reconfigure/stop between queueing and execution can delete the segment dir
  // while the queued save is still waiting its turn.
  holdSaveDir(ctx.dir);
  const job=async()=>{let paths=[];const manifest=path.join(ctx.dir,`clip_${Date.now()}_${Math.floor(Math.random()*10000)}.txt`),out=unique(path.join(outputDir(),`${sanitizeClipPrefix(settings.clipNamePrefix)||'Wicked'}_${new Date().toISOString().replace(/[:.]/g,'-')}_${wanted}s.${ext}`));
    try{
      // Prefer completed segments; fall back only when no completed segment exists.
      let picked=selectSegments(listSegments(ctx.dir),wanted,requestedAt,recording);
      if(!picked.length)picked=selectSegments(listSegments(ctx.dir),wanted,requestedAt,false);
      paths=picked.map(x=>x.path);if(!paths.length)throw Error('No complete replay segments yet. Try saving again in a few seconds.');for(const p of paths)savedLocks.add(p);fs.writeFileSync(manifest,concatListContent(paths),'utf8');
      // Fast stream copy. A few seconds of segment-boundary tolerance may remain; never re-encode gameplay while capturing.
      await ffmpeg(['-y','-f','concat','-safe','0','-i',manifest,'-map','0:v:0','-map','0:a?','-c','copy','-f',muxer,out],{timeoutMs:180000});
      if(!fs.existsSync(out)||fs.statSync(out).size<1500)throw Error('Replay result is empty');
      // Stream-copy only the last requested seconds; keyframe boundaries can add ~1–2 seconds.
      const measured=await durationOf(out);const trimmed=out+'.short.'+ext;
      if(measured>wanted+2){try{
        await ffmpeg(['-y','-sseof',`-${wanted}`,'-i',out,'-map','0:v:0','-map','0:a?','-c','copy','-f',muxer,trimmed],{timeoutMs:180000});
        if(fs.existsSync(trimmed)&&fs.statSync(trimmed).size>1500){fs.unlinkSync(out);fs.renameSync(trimmed,out)}
      }catch(e){console.warn('Wicked Clips: unable to trim exactly to replay length:',error(e))}finally{try{fs.unlinkSync(trimmed)}catch{}}}
      const seconds=Math.min(wanted,measured)||Math.min(wanted,Math.max(1,Math.round((Date.now()-ctx.started)/1000)));
      // Convert bookmarks from the requested replay window, not from job execution time.
      const clipStart=requestedAt-seconds*1000,now=Date.now();
      const markers=bookmarks.filter(t=>t>=clipStart&&t<=requestedAt+2000).map(t=>({seconds:+Math.max(0,Math.min(seconds,(t-clipStart)/1000)).toFixed(1),label:'Bookmark'}));
      bookmarks=bookmarks.filter(t=>now-t<6*60000).slice(-120);
      const st=fs.statSync(out),item=catalog({id:`${Date.now()}-${Math.random().toString(36).slice(2,8)}`,path:out,name:path.basename(out),size:st.size,created:requestedAt,duration:seconds,kind:'original',markers,source:(liveSource||settings.captureSourceName||'').slice(0,120)});
      notice('Clip saved!',`${item.name} • ${fmt(seconds)} • ${human(st.size)} • Full quality — it is in Recent Clips now.`);
      lastSaveError='';
      if(settings.soundAlerts)captureCommand({action:'chime'});return item;
    }catch(e){try{fs.unlinkSync(out)}catch{};lastSaveError=error(e).slice(0,300);notice('Replay save failed',error(e).slice(0,180));throw e}
    finally{try{fs.unlinkSync(manifest)}catch{}for(const p of paths)savedLocks.delete(p);releaseSaveDir(ctx.dir);saveTasks--;update();enforceRetention().catch(()=>{})}};
  // Do not block hotkey events or gameplay while another save is finishing.
  const next=queue.then(job);queue=next.catch(()=>{});return {queued:true,segments:segments.length,requestedDuration:wanted}
}

async function findAudioHighlights(id){
  const c=safeClip(id);if(processing)throw Error('Finish your Discord export first.');processing=true;update();
  let timestamp=0,last=-12;const marks=[];let tail='';
  try{await ffmpeg(['-i',c.path,'-vn','-ac','1','-af','astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.Peak_level','-f','null','-'],{timeoutMs:10*60*1000,progress:chunk=>{
      const lines=(tail+chunk).split(/\r?\n/);tail=lines.pop()||'';
      for(const line of lines){
        const t=line.match(/pts_time:([\d.]+)/);if(t)timestamp=+t[1];
        const peak=line.match(/lavfi\.astats\.Overall\.Peak_level=(-?[\d.]+)/);
        if(peak&&+peak[1]>=-2.5&&timestamp-last>=11&&timestamp>3&&marks.length<40){marks.push({seconds:Math.round(timestamp),label:'Audio peak'});last=timestamp}
      }
    }});
    c.markers=marks;write(catalogFile(),clips);send('library',listClips());notice('Highlight scan complete',`${c.markers.length} loud moments flagged. Check the timestamps manually.`,false);return c.markers;
  }catch(e){throw Error('Audio highlight scan failed: '+error(e))}finally{processing=false;update()}
}
// Detect one working hardware H.264 encoder once and reuse it for every Discord export.
// AMF/NVENC/QSV accept the same bitrate controls we already use, so output quality and the
// target-size guarantee are unchanged — but the GPU encode is several times faster than
// libx264 and frees the CPU for gameplay. Falls back to software if no GPU encoder initialises.
let encoderPromise=null,exportEncoder='GPU auto-detect';
function preferredEncoder(){
  if(encoderPromise)return encoderPromise;
  encoderPromise=(async()=>{let chosen='libx264';
    for(const enc of ['h264_amf','h264_nvenc','h264_qsv']){
      try{await ffmpeg(['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc=size=320x180:rate=30:duration=0.2','-frames:v','4','-c:v',enc,'-pix_fmt','yuv420p','-f','null','-'],{timeoutMs:30000});chosen=enc;break}catch{}
    }
    exportEncoder=chosen==='libx264'?'CPU (x264)':chosen.replace('h264_','').toUpperCase()+' GPU';
    try{update()}catch{}
    return chosen;
  })().catch(()=>{exportEncoder='CPU (x264)';return 'libx264'});
  return encoderPromise;
}
// AMF's rate control overshoots the requested bitrate by ~20%; pre-scale it so a single pass
// lands at the intended size (and keeps the quality budget). Other encoders track the target.
function codecArgs(enc,kbps){const tuned=enc==='h264_amf'?Math.floor(kbps*0.82):kbps;const rate=['-b:v',`${tuned}k`,'-maxrate',`${Math.round(tuned*1.07)}k`,'-bufsize',`${tuned*2}k`];return enc==='libx264'?['-c:v','libx264','-preset',settings.lowResource?'superfast':(shareQualityPass?'slow':'veryfast'),'-threads',settings.lowResource?'1':'2',...rate]:['-c:v',enc,...rate]}
// Shared encode loop: pick one working encoder, honour the attachment-size target,
// and fall back to software automatically. Used by every video export format.
let lastProgressAt=0,lastProgressValue=-1,shareQualityPass=false;
function sendProgress(value,label){const now=Date.now();if(value<100&&value===lastProgressValue&&now-lastProgressAt<500)return;if(value<100&&now-lastProgressAt<200)return;lastProgressAt=now;lastProgressValue=value;send('progress',{value,label})}
async function encodeToTarget({clip,dur,o,out,kind,label,build}){
  const chosen=await preferredEncoder(),encoders=chosen==='libx264'?['libx264']:[chosen,'libx264'];
  let kbps=Math.max(75,Math.floor(o.videoKbps)),lastErr=null;
  for(let i=0;i<4;i++){
    let done=false;
    for(const enc of encoders){lastErr=null;
      try{await ffmpeg(build(enc,kbps),{progress:line=>{const match=[...line.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();if(match){const sec=+match[1]*3600+ +match[2]*60+ +match[3];sendProgress(Math.min(99,Math.floor(sec/Math.max(1,dur)*100)),label)}}});done=true;break}
      catch(e){lastErr=e;console.warn('Wicked Clips: '+enc+' export failed, trying fallback:',error(e).slice(0,160))}
    }
    if(!done)throw lastErr||Error('No video encoder succeeded');
    const size=fs.statSync(out).size;
    if(size<=o.targetBytes){
      const st=fs.statSync(out),item=catalog({id:`${Date.now()}-${Math.random().toString(36).slice(2,8)}`,path:out,name:path.basename(out),size:st.size,created:Date.now(),duration:await durationOf(out)||dur,kind,label:clip.label||'',tags:clip.tags||[],source:clip.source||''});
      send('progress',{value:100,label:kind==='vertical'?'Vertical video is ready':'MP4 is ready'});
      notice(kind==='vertical'?'Vertical video ready':'Discord MP4 ready',`${human(st.size)} • ${fmt(item.duration)}`);return item;
    }
    // Correct proportionally to the measured overshoot instead of a fixed step. This keeps
    // more of the attachment budget (better quality) and adapts to any encoder's rate control.
    kbps=nextRetryKbps(kbps,size,o.targetBytes);
    send('progress',{value:0,label:'Reducing bitrate to meet attachment limit…'});
  }
  throw Error(`Export exceeds ${Math.round(o.targetBytes/1048576)} MB even after compression; select a larger limit or shorten the clip.`)
}
// Input seeking is fast; output seeking decodes from the start for exact in/out points.
function exportInput(clip,trim,accurate){
  if(!trim)return ['-i',clip.path];
  return accurate?['-i',clip.path,'-ss',String(trim.start),'-t',String(trim.duration)]:['-ss',String(trim.start),'-t',String(trim.duration),'-i',clip.path];
}
const audioTrackCache=new Map();
async function clipAudioStreams(clip){
  try{
    const st=fs.statSync(clip.path),key=clip.path+'|'+st.size+'|'+Math.round(st.mtimeMs);
    if(audioTrackCache.has(key))return audioTrackCache.get(key);
    let text='';
    try{text=await ffmpeg(['-i',clip.path],{timeoutMs:30000})}catch(e){text=error(e)}
    const streams=parseAudioStreams(text);
    if(audioTrackCache.size>64)audioTrackCache.clear();
    audioTrackCache.set(key,streams);
    return streams;
  }catch{return []}
}
// Export remix plan from the preserved Game/Microphone tracks. Null means
// the plain first-track (Mix) map is already correct.
async function exportMixPlan(clip,mixInput){
  const mix=sanitizeMix(mixInput,settings);
  if(mixIsDefault(mix))return null;
  return exportAudioPlan(await clipAudioStreams(clip),mix);
}
async function runDiscordMp4(clip,mb,trim,accurate,caption,mixInput){
  const trimmed=normalizeTrim(clip.duration,trim&&trim.start,trim&&trim.end),dur=trimmed?trimmed.duration:(clip.duration||60),o=estimateOutput(dur,mb);
  if(o.feasible===false)notice('Export target is very tight',`A ${fmt(dur)} clip may not fit ${mb} MB even at minimum quality. Trim it or raise the limit if this fails.`,false);
  const out=unique(path.join(outputDir(),path.parse(clip.name).name+(trimmed?'_trim':'')+'_discord.mp4'));
  const plan=await exportMixPlan(clip,mixInput);
  try{return await encodeToTarget({clip,dur,o,out,kind:'discord',label:'Compressing Discord MP4…',build:(enc,kbps)=>[
    '-y',...exportInput(clip,trimmed,accurate),...(plan?['-filter_complex',plan.filter,'-map','0:v:0','-map',plan.label]:['-map','0:v:0','-map','0:a?']),'-vf',`scale=w='min(${o.width},iw)':h=-2:flags=bicubic`+(caption?`,drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='${String(caption).replace(/\\/g,'\\\\').replace(/:/g,'\\:').replace(/'/g,"\\'").replace(/%/g,'%%')}':fontsize=42:fontcolor=white:borderw=3:bordercolor=black:x=(w-text_w)/2:y=h-text_h-36`:''),'-r',String(o.fps),
    ...codecArgs(enc,kbps),'-pix_fmt','yuv420p','-c:a','aac','-b:a',`${o.audioKbps}k`,'-ac','2','-movflags','+faststart',out
  ]})}
  catch(e){try{fs.unlinkSync(out)}catch{};throw Error('Discord export failed: '+error(e))}
}
async function runVertical(clip,mb,trim,accurate,mixInput){
  const trimmed=normalizeTrim(clip.duration,trim&&trim.start,trim&&trim.end),dur=trimmed?trimmed.duration:(clip.duration||60),o=estimateOutput(dur,mb);
  const out=unique(path.join(outputDir(),path.parse(clip.name).name+(trimmed?'_trim':'')+'_vertical.mp4'));
  // Crisp foreground over a blurred fill — avoids black bars and keeps the full frame's context.
  const vw=settings.lowResource?720:1080,vh=settings.lowResource?1280:1920;
  const vfilter=`[0:v]scale=${vw}:${vh}:force_original_aspect_ratio=increase,crop=${vw}:${vh},setsar=1[bg];[0:v]scale=${vw}:${vh}:force_original_aspect_ratio=decrease,setsar=1[fg];[bg]gblur=sigma=18[blur];[blur][fg]overlay=(W-w)/2:(H-h)/2[v]`;
  const plan=await exportMixPlan(clip,mixInput);
  const filter=plan?vfilter+';'+plan.filter:vfilter;
  try{return await encodeToTarget({clip,dur,o,out,kind:'vertical',label:'Rendering 9:16 vertical video…',build:(enc,kbps)=>[
    '-y',...exportInput(clip,trimmed,accurate),'-filter_complex',filter,'-map','[v]','-map',plan?plan.label:'0:a?','-r',String(o.fps),
    ...codecArgs(enc,kbps),'-pix_fmt','yuv420p','-c:a','aac','-b:a',`${o.audioKbps}k`,'-ac','2','-movflags','+faststart',out
  ]})}
  catch(e){try{fs.unlinkSync(out)}catch{};throw Error('Vertical export failed: '+error(e))}
}
async function runGif(clip,trim){
  const trimmed=normalizeTrim(clip.duration,trim&&trim.start,trim&&trim.end),full=trimmed?trimmed.duration:(clip.duration||60),dur=Math.min(12,full);
  const out=unique(path.join(outputDir(),path.parse(clip.name).name+(trimmed?'_trim':'')+'_clip.gif'));
  if(full>12)notice('GIF shortened','GIFs are capped at 12 seconds to keep them usable.',false);
  const input=trimmed?['-ss',String(trimmed.start),'-t',String(dur),'-i',clip.path]:['-t',String(dur),'-i',clip.path];
  try{
    for(const [fps,width] of [[15,480],[10,360]]){
      const filter=`[0:v]fps=${fps},scale=w=${width}:h=-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a[v]`;
      await ffmpeg(['-y',...input,'-filter_complex',filter,'-map','[v]','-loop','0',out],{progress:line=>{const match=[...line.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();if(match){const sec=+match[1]*3600+ +match[2]*60+ +match[3];sendProgress(Math.min(99,Math.floor(sec/Math.max(1,dur)*100)),'Building animated GIF…')}}});
      const size=fs.statSync(out).size;
      if(size<=30*1048576){const st=fs.statSync(out),item=catalog({id:`${Date.now()}-${Math.random().toString(36).slice(2,8)}`,path:out,name:path.basename(out),size:st.size,created:Date.now(),duration:dur,kind:'gif'});send('progress',{value:100,label:'GIF is ready'});notice('Animated GIF ready',`${human(st.size)} • ${fmt(dur)}`);return item}
      send('progress',{value:0,label:'GIF too large — rebuilding smaller…'});
    }
    throw Error('GIF exceeds 30 MB even at reduced settings; trim the clip shorter.')
  }catch(e){try{fs.unlinkSync(out)}catch{};throw Error('GIF export failed: '+error(e))}
}
async function runSlowMo(clip,mb,trim,opts={}){
  const speed=normalizeSpeed(opts.speed);
  if(!speed)throw Error('Pick a slow-mo speed: 25%, 50% or 75%.');
  const trimmed=normalizeTrim(clip.duration,trim&&trim.start,trim&&trim.end),baseDur=trimmed?trimmed.duration:(clip.duration||60);
  const dur=slowDuration(baseDur,speed),o=estimateOutput(dur,mb);
  const out=unique(path.join(outputDir(),path.parse(clip.name).name+(trimmed?'_trim':'')+`_slow${Math.round(speed*100)}.mp4`));
  const mixPlan=await exportMixPlan(clip,opts.mix);
  const streams=await clipAudioStreams(clip);
  const plan=slowMoPlan({speed,pitchCorrect:opts.pitchCorrect!==false,
    audioSource:mixPlan?'[aout]':(streams.length?'0:a:0':null),mixFilter:mixPlan?mixPlan.filter:null,width:o.width,fps:o.fps});
  try{return await encodeToTarget({clip,dur,o,out,kind:'discord',label:`Rendering slow-mo ${Math.round(speed*100)}%…`,build:(enc,kbps)=>[
    '-y',...exportInput(clip,trimmed,opts.accurate),'-filter_complex',plan.filter,'-map',plan.videoLabel,...(plan.audioLabel?['-map',plan.audioLabel]:[]),'-r',String(o.fps),
    ...codecArgs(enc,kbps),'-pix_fmt','yuv420p',...(plan.audioLabel?['-c:a','aac','-b:a',`${o.audioKbps}k`,'-ac','2']:[]),'-movflags','+faststart',out
  ]})}
  catch(e){try{fs.unlinkSync(out)}catch{};throw Error('Slow-mo export failed: '+error(e))}
}
async function runMontage(ids,mb,opts={}){
  if(processing)throw Error('Another export is already running.');
  const list=(Array.isArray(ids)?ids:[]).map(id=>safeClip(id));
  if(list.length<2)throw Error('Pick at least 2 clips for a montage.');
  if(list.some(c=>c.kind==='still'))throw Error('Screenshots cannot go in a video montage.');
  processing=true;for(const c of list)activeClipPaths.add(c.path);update();
  try{
    const items=[];
    for(const c of list)items.push({duration:c.duration||await durationOf(c.path),hasAudio:(await clipAudioStreams(c)).length>0,
      trim:opts.trims&&opts.trims[c.id]?normalizeTrim(c.duration,opts.trims[c.id].start,opts.trims[c.id].end):null});
    const width=settings.lowResource?1280:1920,height=settings.lowResource?720:1080;
    const plan=montagePlan(items,{transition:opts.transition==='fade'?'fade':'cut',width,height,fps:60});
    const dur=plan.totalDuration,o=estimateOutput(dur,mb);
    const out=unique(path.join(outputDir(),`Wicked-Montage-${list.length}clips.mp4`));
    const pseudo={label:'Montage',tags:[],source:''};
    return await encodeToTarget({clip:pseudo,dur,o,out,kind:'discord',label:`Building montage (${list.length} clips)…`,build:(enc,kbps)=>[
      '-y',...list.flatMap(c=>['-i',c.path]),'-filter_complex',plan.filter,'-map',plan.videoLabel,'-map',plan.audioLabel,'-r',String(o.fps),
      ...codecArgs(enc,kbps),'-pix_fmt','yuv420p','-c:a','aac','-b:a',`${o.audioKbps}k`,'-ac','2','-movflags','+faststart',out
    ]});
  }catch(e){throw Error('Montage failed: '+error(e))}
  finally{processing=false;for(const c of list)activeClipPaths.delete(c.path);update();enforceRetention().catch(()=>{})}
}
function runExport(clip,target,trim,opts={}){
  if(clip.kind==='still')throw Error('Screenshots are PNG files already. Copy or open them directly.');
  if(processing)throw Error('Another export is already running.');
  const task=async()=>{processing=true;activeClipPaths.add(clip.path);update();
    try{const format=opts.format||'mp4';
      if(format==='gif')return await runGif(clip,trim);
      if(format==='vertical')return await runVertical(clip,target,trim,opts.accurate,opts.mix);
      if(format==='slowmo')return await runSlowMo(clip,target,trim,opts);
      return await runDiscordMp4(clip,target,trim,opts.accurate,sanitizeClipLabel(opts.caption),opts.mix);
    }finally{processing=false;activeClipPaths.delete(clip.path);update();if(!batching)enforceRetention().catch(()=>{})}};
  return task()
}
async function runBatch(ids,mb,format,accurate){
  if(processing)throw Error('Another export is already running.');
  const results=[],failed=[],total=ids.length;
  batching=true;
  try{
    for(let i=0;i<total;i++){
      send('progress',{value:Math.round(i/total*100),label:`Batch export ${i+1}/${total}…`});
      try{results.push(await runExport(safeClip(ids[i]),mb,null,{format,accurate}))}
      catch(e){failed.push(`${ids[i]}: ${error(e)}`)}
    }
  }finally{batching=false}
  send('progress',{value:100,label:'Batch complete'});
  notice('Batch export complete',`${results.length} exported${failed.length?', '+failed.length+' failed':''}.`);
  enforceRetention().catch(()=>{});
  return {results,failed};
}

// Cloud sharing: explicit click only, toggle off by default, one upload at a
// time, cancelable, no silent retries. Catbox is free with no account; the
// link is public to anyone who has it and anonymous uploads cannot be
// deleted later — the Settings label says so in plain words.
let activeCloudUpload=null;
function uploadToCatbox(filePath,name,size){
  return new Promise((resolve,reject)=>{
    const boundary='wicked-'+Date.now().toString(36)+Math.random().toString(36).slice(2,10);
    const {head,tail}=multipartParts(boundary,name);
    const url=new URL(CATBOX_ENDPOINT);
    const req=https.request({hostname:url.hostname,path:url.pathname,method:'POST',headers:{
      'Content-Type':'multipart/form-data; boundary='+boundary,
      'Content-Length':head.length+size+tail.length,
      'User-Agent':'WickedClips/1.4 (+https://github.com/Tone730/WickedKlipz)'
    }},res=>{
      let body='';res.setEncoding('utf8');
      res.on('data',d=>{body=(body+d).slice(-2000)});
      // A reset response stream is the same async pipe error as EPIPE on
      // write: route it to the upload rejection, never uncaught.
      res.on('error',e=>fail(e));
      res.on('end',()=>{
        activeCloudUpload=null;
        const parsed=parseCatboxResponse(res.statusCode,body);
        if(parsed.url)resolve(parsed.url);else reject(Error(parsed.error));
      });
    });
    activeCloudUpload=req;
    let stream=null,failed=false;
    const fail=e=>{if(failed)return;failed=true;activeCloudUpload=null;try{stream?.destroy()}catch{}reject(Error('Cloud upload failed: '+error(e)+'. Your clip is untouched.'))};
    req.setTimeout(30*60*1000,()=>req.destroy(Error('Upload timed out after 30 minutes. Your clip is untouched — check your connection and try again.')));
    // safeWrite guards the socket: a reset mid-upload reports through fail()
    // exactly once instead of an uncaught write EPIPE dialog.
    guardStream(req,fail);
    safeWrite(req,head,{onError:fail});
    stream=fs.createReadStream(filePath);
    guardStream(stream,e=>{try{req.destroy(e)}catch{}fail(e)});
    let sent=0,lastPct=-1;
    stream.on('data',chunk=>{
      if(failed)return;
      sent+=chunk.length;
      const pct=size?Math.min(99,Math.floor(sent/size*100)):0;
      if(pct!==lastPct){lastPct=pct;sendProgress(pct,`Uploading to cloud… ${pct}%`)}
      if(!safeWrite(req,chunk,{onError:fail})&&!failed){stream.pause();req.once('drain',()=>{if(!failed)stream.resume()})}
    });
    stream.on('end',()=>{if(!failed)safeEnd(req,tail,{onError:fail})});
  });
}
async function runCloudUpload(id,format){
  if(activeCloudUpload)throw Error('A cloud upload is already running. Cancel it or wait for it to finish.');
  let clip=safeClip(id);
  const early=validateCloudUpload({enabled:settings.cloudUpload,size:clip.size,name:clip.name});
  if(early&&format!=='discord')throw Error(early);
  if(!settings.cloudUpload)throw Error(validateCloudUpload({enabled:false}));
  if(format==='discord'&&clip.kind!=='discord'&&clip.kind!=='still'){
    sendProgress(0,'Compressing Discord version for upload…');
    clip=await runExport(clip,DISCORD_TARGET_MB,null,{format:'mp4'});
  }
  const st=fs.statSync(clip.path);
  const problem=validateCloudUpload({enabled:true,size:st.size,name:clip.name});
  if(problem)throw Error(problem);
  sendProgress(0,'Uploading to cloud… 0%');
  const url=await uploadToCatbox(clip.path,clip.name,st.size);
  clip.cloudUrl=url;
  write(catalogFile(),clips);send('library',listClips());
  sendProgress(100,'Cloud link ready');
  notice('Cloud link ready',`${clip.name} uploaded — anyone with the link can view it.`);
  return {url,id:clip.id,name:clip.name,size:st.size};
}
const captureRequests=new Map();let captureSequence=0;
function captureRequest(action,payload={},options={}){
  if(!captureWin||captureWin.isDestroyed())return Promise.reject(Error('Capture worker is not available.'));
  return new Promise((resolve,reject)=>{
    const id=String(++captureSequence);
    // Keep one stable object identity: if captureReady is late, dispatchCapture
    // queues this exact object, so a timeout can remove it from that queue.
    const command={action,id,...payload};
    const timer=setTimeout(()=>{
      captureRequests.delete(id);
      const at=pendingCaptureCommands.indexOf(command);if(at>=0)pendingCaptureCommands.splice(at,1);
      reject(Error(options.timeoutMessage||'Capture update timed out. Check the recorder state.'));
    },options.timeout||30000);
    captureRequests.set(id,{resolve,reject,timer,returnValue:!!options.returnValue});
    try{dispatchCapture(command)}
    catch(e){clearTimeout(timer);captureRequests.delete(id);reject(e)}
  });
}
ipcMain.on('capture-reconfigure-done',(event,response)=>{
  if(!captureWin||event.sender!==captureWin.webContents)return;
  const req=captureRequests.get(String(response?.id));if(!req)return;
  clearTimeout(req.timer);captureRequests.delete(String(response.id));
  if(response.ok){if(!req.returnValue)update();req.resolve(req.returnValue?response.value:state())}
  else req.reject(Error(response.error||'Capture settings could not be applied'));
});
let updater=null,lastUpdateNotified='';
function startUpdates(){
  updater=createUpdater({
    autoCheck:settings.autoUpdateCheck!==false,
    onStatus:status=>send('update',status),
    onAvailable:status=>{
      if(status.version&&status.version!==lastUpdateNotified){lastUpdateNotified=status.version;
        notice('Update available',`Wicked Clips v${status.version} is ready — click Update now in the app to download it. Nothing installs until you click.`,true)}
    },
    onReady:async status=>{
      const options={type:'info',title:'Wicked Clips update ready',message:`Wicked Clips ${status.version} is ready to install.`,detail:(status.notes||'Restart to finish updating. Your clips, settings and hotkeys are kept.').slice(0,1400),buttons:['Restart & install','Later'],defaultId:0,cancelId:1,noLink:true};
      try{
        const answer=win&&!win.isDestroyed()?await dialog.showMessageBox(win,options):await dialog.showMessageBox(options);
        if(answer.response===0&&updater)updater.install().catch(e=>console.warn('Update install failed:',error(e)));
      }catch(e){console.warn('Update prompt failed:',error(e))}
    }
  });
  updater.start();
}
app.whenReady().then(()=>{
  if(process.platform!=='win32')console.warn('Wicked Clips is intended for Windows; video capture/audio loopback needs Windows validation.');
  if(!app.requestSingleInstanceLock()){app.quit();return}
  app.on('second-instance',()=>openWindow());settings=normalizeSettings(DEFAULT_SETTINGS,read(settingsFile(),{}));captureDesired=shouldStartCaptureOnOpen(settings);clips=sanitizeCatalog(read(catalogFile(),[]));loadTrash();
  setCaptureHandler();sweepOrphanBufferDirs().catch(()=>{});makeCaptureWindow();if(!process.argv.includes('--hidden'))makeWindow();
  session.defaultSession.setPermissionRequestHandler((contents,permission,callback)=>{
    // Only the bundled local capture view gets display / microphone permission.
    const trusted=!!captureWin&&!captureWin.isDestroyed()&&contents.id===captureWin.webContents.id;
    callback(trusted&&['display-capture','media'].includes(permission));
  });
  makeTray();keys();setInterval(prune,3000).unref();setInterval(()=>{enforceRetention().catch(()=>{})},5*60*1000).unref();setImmediate(()=>{enforceRetention().catch(()=>{})});setInterval(()=>{const anyVisible=[win,side].some(w=>w&&!w.isDestroyed()&&w.isVisible());if(anyVisible)send('health',captureHealth)},2000).unref();app.on('activate',()=>openWindow());startUpdates();
}).catch(e=>{dialog.showErrorBox('Wicked Clips',error(e));app.quit()});
app.on('before-quit',()=>{shouldQuit=true;releaseOcrWorker().catch(()=>{});if(engine){safeEnd(engine.child.stdio[3]);safeEnd(engine.child.stdin)}for(const cmd of activeChildren){try{cmd.kill()}catch{}}setTimeout(()=>{for(const cmd of activeChildren){try{cmd.kill('SIGKILL')}catch{}}},2500).unref?.()});app.on('will-quit',()=>globalShortcut.unregisterAll());
// Hiding to tray closes the last window but must not quit the app. Tray Quit sets
// shouldQuit first, so an explicit quit still proceeds normally.
app.on('window-all-closed',e=>{if(!shouldQuit)e.preventDefault()});
function outputDevices(){return new Promise(resolve=>{
  const fallback=note=>resolve({available:false,devices:[{id:'default',name:'Follow Windows default playback output',default:true}],note});
  if(!nativeAudioAvailable()){fallback('Per-device capture is unavailable in this build; Windows default output still records.');return}
  const proc=registerChild(spawn(audioPath(),['devices'],{windowsHide:true,stdio:['ignore','pipe','pipe']}));let data='',err='',done=false;
  const finish=fn=>{if(done)return;done=true;clearTimeout(timeout);fn()};
  const timeout=setTimeout(()=>{proc.kill();finish(()=>fallback('Audio device lookup timed out; Windows default output still records.'))},5000);
  proc.stdout.on('data',b=>{data=(data+b.toString()).slice(0,100000)});proc.stderr.on('data',b=>{err=(err+b.toString()).slice(-500)});
  proc.on('error',e=>finish(()=>fallback(error(e))));
  proc.on('close',code=>finish(()=>{try{const parsed=JSON.parse(data);if(code!==0||!Array.isArray(parsed.devices))throw Error(err.trim()||'Invalid audio device response');resolve({available:true,devices:[{id:'default',name:'Follow Windows default playback output',default:true},...sanitizeAudioDevices(parsed.devices)],note:'Included in Wicked Clips — captures playback from the selected output device. Nothing to install or run separately.'})}catch(e){fallback(error(e))}}));
})}
// Read-only snapshot for the Diagnostics panel. Everything here is collected
// from data Wicked Clips already owns — no extra background work is added.
function ffmpegVersion(){try{const out=require('node:child_process').execFileSync(ffmpegPath(),['-version'],{encoding:'utf8',windowsHide:true,timeout:4000});return String(out).split(/\r?\n/)[0]}catch(e){return 'unavailable: '+error(e)}}
function diagnostics(){const m=metrics();return {
  app:'Wicked Clips '+app.getVersion(),electron:process.versions.electron,chrome:process.versions.chrome,node:process.versions.node,
  os:`${os.type()} ${os.release()} (${os.arch()})`,ffmpeg:ffmpegVersion(),encoder:exportEncoder,
  audioBackend:backend,nativeAudio:nativeAudioAvailable(),audioHelper:{bundled:true,present:nativeAudioAvailable(),path:audioPath(),lastDevice:lastAudioDevice,lastError:lastAudioError,recoveries:audioRecoveriesTotal},captureHealth,restartCount,lastCrashReason,lastSaveError,
  captureDesired,recording,standby:!recording&&!captureDesired,startCaptureOnOpen:settings.startCaptureOnOpen===true,suppressedNotices:noticeThrottle.suppressed,lastSuppressedNotice:noticeThrottle.lastSuppressed,restartBudget:{used:restartBudget.used(),max:restartBudget.max,windowMs:restartBudget.windowMs},gameMode:!!settings.gameMode,
  userData:pathBase(),output:outputDir(),clips:clips.length,memoryMB:m.memoryMB,diskFreeMB:m.diskFreeMB,maxClips:Number(settings.maxClips)||0,storageCapGB:Number(settings.storageCapGB)||0,lowResource:!!settings.lowResource,
  packaged:app.isPackaged,update:updater?updater.status():null,autoUpdateCheck:settings.autoUpdateCheck!==false,hotkeys:hotkeyStatuses,bookmarks:bookmarks.length,orphanSweepRemoved:[...orphanSweepRemoved],activeChildren:activeChildren.size
}}
async function testExport(){
  if(processing)throw Error('Wait for the current export to finish before running a test.');
  processing=true;update();
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wc-diag-'));const src=path.join(dir,'src.mp4'),out=path.join(dir,'out.mp4');
  try{
    const t0=Date.now();
    await ffmpeg(['-y','-loglevel','error','-f','lavfi','-i','testsrc2=size=1280x720:rate=60:duration=2','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-b:a','96k','-shortest',src]);
    const enc=await preferredEncoder(),o=estimateOutput(2,8);
    await ffmpeg(['-y','-i',src,'-map','0:v:0','-map','0:a?','-vf',`scale=w='min(${o.width},iw)':h=-2:flags=bicubic`,'-r',String(o.fps),...codecArgs(enc,Math.max(75,Math.floor(o.videoKbps))),'-pix_fmt','yuv420p','-c:a','aac','-b:a',`${o.audioKbps}k`,'-ac','2','-movflags','+faststart',out]);
    const size=fs.statSync(out).size;
    return {ok:true,encoder:enc,ms:Date.now()-t0,bytes:size,targetBytes:o.targetBytes,withinLimit:size<=o.targetBytes};
  }finally{processing=false;update();try{await fs.promises.rm(dir,{recursive:true,force:true})}catch{}}
}
ipcMain.on('capture-health',(ev,details)=>{if(captureWin&&!captureWin.isDestroyed()&&ev.sender===captureWin.webContents)captureHealth=details||{}});
// The worker announces readiness only after its capture-command listener is installed.
// Everything sent earlier is replayed in order instead of being lost to a 30s timeout.
ipcMain.on('capture-ready',ev=>{
  if(!captureWin||captureWin.isDestroyed()||ev.sender!==captureWin.webContents||captureReady)return;
  captureReady=true;
  const queued=pendingCaptureCommands.splice(0);
  for(const payload of queued)dispatchCapture(payload);
  update();
});
ipcMain.handle('cloud-upload',(_e,id,format)=>runCloudUpload(id,format==='discord'?'discord':'original'));
ipcMain.handle('cloud-cancel',()=>{if(!activeCloudUpload)return false;activeCloudUpload.destroy(Error('Upload cancelled. Your clip is untouched.'));return true});
ipcMain.handle('share-discord',async(_e,id,caption,mixInput)=>{const clip=safeClip(id);if(clip.kind==='still')return shareDiscordStill(clip);const cap=sanitizeClipLabel(caption);const mix=sanitizeMix(mixInput,settings);if(!cap&&mixIsDefault(mix)&&clip.kind==='discord'&&fitsDiscordFree(clip.size))return {...clip,shareLabel:discordReadyLabel(clip.size)};shareQualityPass=true;let out;try{out=await runExport(clip,DISCORD_TARGET_MB,null,{format:'mp4',caption:cap,mix})}finally{shareQualityPass=false}if(!fitsDiscordFree(out.size))throw Error('Discord-ready file came out '+human(out.size)+', over the safe limit. It was not handed to you as Discord-ready — trim the clip and try again.');return {...out,shareLabel:discordReadyLabel(out.size)}});
ipcMain.handle('share-zip',async(_e,id)=>{const clip=safeClip(id);const data=await fs.promises.readFile(clip.path);const zipName=(sanitizeClipLabel(clip.label)||path.parse(clip.name).name)+'.zip';const zip=zipStored(clip.name,data);const parts=splitParts(zip,DISCORD_TARGET_BYTES);const dir=path.join(outputDir(),'Share');await fs.promises.mkdir(dir,{recursive:true});const files=[];for(let i=0;i<parts.length;i++){const name=partName(zipName,i,parts.length);const dest=unique(path.join(dir,name));await fs.promises.writeFile(dest,parts[i]);files.push({name:path.basename(dest),path:dest,size:parts[i].length})}let note='';if(parts.length>1){note=path.join(dir,zipName+'-HOW-TO-REJOIN.txt');await fs.promises.writeFile(note,rejoinNote(zipName,parts.length),'utf8')}notice('Full-quality ZIP ready',parts.length>1?files.length+' parts, each fits Discord free. Send every part.':'One ZIP file, exact original.');return {parts:files,note,totalBytes:zip.length,originalBytes:data.length}});
ipcMain.handle('set-clip-label',(_e,id,label,tags)=>{const c=safeClip(id);c.label=sanitizeClipLabel(label);c.tags=sanitizeClipTags(tags);write(catalogFile(),clips);send('library',listClips());return {id:c.id,label:c.label,tags:c.tags}});
ipcMain.handle('copy-clip-file',(_e,id)=>{const c=safeClip(id);try{clipboard.writeBuffer('FileNameW',Buffer.from(c.path+'\0','ucs2'));return {mode:'file',name:c.name,size:c.size}}catch{clipboard.writeText(c.path);return {mode:'path',name:c.name,size:c.size}}});
ipcMain.handle('cancel-export',()=>{if(!processing)return false;let killed=0;for(const cmd of activeFfmpeg){try{cmd.kill();killed++}catch{}}if(killed)notice('Export cancelled','The export was stopped. Your original clip is untouched.',false);return killed>0});
ipcMain.handle('diagnostics',()=>diagnostics());
ipcMain.handle('test-export',()=>testExport());
ipcMain.handle('copy-text',(_e,text)=>{clipboard.writeText(String(text||''));return true});
ipcMain.handle('bookmark',()=>{addBookmark();return bookmarks.length});
ipcMain.handle('bookmark-clip',(_e,id,seconds)=>addClipMarker(id,seconds));
ipcMain.handle('state',()=>state());ipcMain.handle('sources',()=>sources());
ipcMain.handle('audio-devices',()=>outputDevices());
ipcMain.handle('audio-backend',(_e,mode,id)=>{if(!['system','both'].includes(mode))return 'browser';return nativeAudioAvailable()?'native':'browser'});
ipcMain.on('capture-warning',(ev,details)=>{if(captureWin&&!captureWin.isDestroyed()&&ev.sender===captureWin.webContents)notice('Wicked Clips capture',String(details).slice(0,280))});

ipcMain.handle('capture-reconfigure',(_ev,patch)=>captureRequest('reconfigure',{patch:patch||{}}));
ipcMain.handle('settings',(_ev,patch)=>{const changes=patch||{};const captureKeys=['fps','quality','resolution','audioMode','audioDeviceId','captureMode','captureSourceId','captureSourceName'];const captureChanged=recording&&captureKeys.some(k=>k in changes&&String(changes[k]??'')!==String(settings[k]??''));if(captureChanged)throw Error('Stop recording before changing capture quality or the source.');const rebind=['clipHotkey','durationHotkey','bufferHotkey','overlayHotkey','bookmarkHotkey','screenshotHotkey','screenshotFallbackHotkey','gameModeHotkey'].some(key=>key in changes&&changes[key]!==settings[key]);const gameChanged='gameMode'in changes&&!!changes.gameMode!==gameModeActive();settings=normalizeSettings(settings,changes);write(settingsFile(),settings);if(app.isPackaged)app.setLoginItemSettings({openAtLogin:settings.launchAtLogin,args:settings.launchAtLogin?['--hidden']:[]});if('autoUpdateCheck'in changes&&updater)updater.setAutoCheck(settings.autoUpdateCheck!==false);if(gameChanged)applyGameMode();else if(rebind)keys();else update();return state()});
ipcMain.handle('record-start',(_e,container)=>recordStart(container||'webm'));ipcMain.on('record-chunk',(ev,data)=>{if(captureWin&&!captureWin.isDestroyed()&&ev.sender===captureWin.webContents)recordChunk(data)});ipcMain.handle('record-ready',(_e,meta)=>recordReady(meta));ipcMain.handle('record-stop',()=>recordStop());ipcMain.handle('save',()=>saveReplay());
ipcMain.handle('clips',()=>listClips());
// Preview URLs are requested speculatively as the library re-renders. A clip can be
// trimmed by retention between render and this call, so answer null instead of throwing
// an unhandled IPC error for a stale id; the renderer simply skips that preview.
ipcMain.handle('clip-url',(_e,id)=>{const c=clips.find(x=>x.id===String(id));return c&&fs.existsSync(c.path)?pathToFileURL(c.path).href:null});
ipcMain.handle('open-clip',(_e,id)=>shell.showItemInFolder(safeClip(id).path));
// opts: {format:'mp4'|'gif'|'vertical', accurate:boolean}. GIF ignores the size target.
ipcMain.handle('export',(_e,id,mb,trim,opts)=>runExport(safeClip(id),Math.max(8,Math.min(500,+mb||settings.discordMB)),trim,opts||{}));
ipcMain.handle('montage',(_e,ids,mb,opts)=>{const list=Array.isArray(ids)?[...new Set(ids.filter(x=>typeof x==='string'))]:[];return runMontage(list,Math.max(8,Math.min(500,+mb||settings.discordMB)),opts||{})});
ipcMain.handle('batch-export',(_e,ids,mb,format,accurate)=>{const list=Array.isArray(ids)?[...new Set(ids.filter(x=>typeof x==='string'))]:[];if(!list.length)throw Error('Select at least one clip.');if(list.length>50)throw Error('Select 50 clips or fewer per batch.');return runBatch(list,Math.max(8,Math.min(500,+mb||settings.discordMB)),format||'mp4',!!accurate)});
ipcMain.handle('highlights',(_e,id)=>findAudioHighlights(id));
// Rename a saved clip on disk and in the catalog. Illegal path characters are
// stripped and collisions get a _2 suffix, so a rename can never overwrite
// another clip or escape the output folder.
ipcMain.handle('rename-clip',async(_e,id,name)=>{
  const c=safeClip(id);if(activeClipPaths.has(c.path))throw Error('That clip is exporting right now. Wait for the export to finish.');
  const base=String(name??'').trim().replace(/[<>:"\/\\|?*\x00-\x1f]/g,'').replace(/\s+/g,' ').slice(0,120);
  const cleaned=base.replace(/[. ]+$/,'');if(!cleaned||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned))throw Error('That name is reserved by Windows. Choose another name.');
  const target=unique(path.join(path.dirname(c.path),cleaned+path.extname(c.path)));
  // A no-op rename must not create a "_2" duplicate of the same file.
  if(path.resolve(target)!==path.resolve(c.path)){await fs.promises.rename(c.path,target);c.path=target;c.name=path.basename(target)}
  write(catalogFile(),clips);send('library',listClips());
  return {id:c.id,name:c.name};
});
ipcMain.handle('delete-clip',async(_e,id)=>{const c=safeClip(id);if(activeClipPaths.has(c.path))throw Error('That clip is exporting right now. Wait for the export to finish.');const opts={message:'Delete this clip permanently?',detail:c.name,buttons:['Cancel','Delete'],defaultId:0,cancelId:0};const response=win&&!win.isDestroyed()?await dialog.showMessageBox(win,opts):await dialog.showMessageBox(opts);if(response.response!==1)return false;await fs.promises.unlink(c.path);clips=clips.filter(x=>x.id!==id);write(catalogFile(),clips);send('library',listClips());return true});
// Recently Deleted is a recoverable middle ground between "remove from list" and
// permanent delete. The file is moved into the output folder's hidden trash folder.
ipcMain.handle('trash-clip',(_e,id)=>trashClip(id));
ipcMain.handle('trash-list',()=>trashSnapshot());
ipcMain.handle('trash-restore',(_e,id)=>restoreClip(id));
ipcMain.handle('trash-delete',(_e,id)=>purgeTrash(id));
ipcMain.handle('trash-empty',async()=>{loadTrash();for(const t of trash.slice())await purgeTrash(t.id);return trashSnapshot()});
ipcMain.handle('storage-stats',()=>storageStats());
ipcMain.handle('copy-clip-path',(_e,id)=>{clipboard.writeText(safeClip(id).path);return true});
ipcMain.handle('copy-clip-image',(_e,id)=>copyClipImage(id));
// The settings dropdown lists playback devices; the mic test always uses the
// default input that capture uses, because Windows input IDs are a different namespace.
ipcMain.handle('mic-test',()=>captureRequest('mic-test',{},{returnValue:true,timeout:15000,timeoutMessage:'Microphone test timed out.'}));
ipcMain.handle('choose-folder',async()=>{const p=await dialog.showOpenDialog(side?.isVisible()?side:win,{properties:['openDirectory','createDirectory']});return p.canceled?null:p.filePaths[0]});ipcMain.handle('open-folder',()=>shell.openPath(outputDir()));
ipcMain.handle('open-user-data',()=>shell.openPath(pathBase()));
ipcMain.handle('side',()=>toggleSide());ipcMain.handle('side-hide',()=>slide(false));ipcMain.handle('toggle-capture',()=>{requestCaptureToggle();return true});
ipcMain.handle('window',(_e,action)=>{
  // State probes let the smoke test prove this is a real minimize, not hide/no-op.
  if(action==='isMinimized')return !!(win&&!win.isDestroyed()&&win.isMinimized());
  if(action==='isVisible')return !!(win&&!win.isDestroyed()&&win.isVisible());
  if(!win||win.isDestroyed())return true;
  if(action==='minimize')win.minimize();
  else if(action==='hide'){const target=win;win=null;target.destroy()}
  else if(action==='maximize')win.isMaximized()?win.unmaximize():win.maximize();
  else if(action==='show')openWindow();
  else if(action==='library')openWindow('library');
  else if(action==='settings')openWindow('settings');
  return true;
});
// Screenshot surface: every message is bound to the one live selector window.
ipcMain.handle('screenshot',()=>{openScreenshot().catch(e=>notice('Screenshot failed',error(e)));return true});
ipcMain.handle('screenshot-mode',(_e,mode)=>{openScreenshot(mode).catch(e=>notice('Screenshot failed',error(e)));return true});
ipcMain.handle('screenshot-quick',async(_e,mode)=>{try{return await quickScreenshot(mode)}catch(e){notice('Screenshot failed',error(e));throw e}});
ipcMain.handle('screenshot-frame',ev=>{
  if(!screenshotSource(ev)||!screenshotFrame)throw Error('Screenshot frame is no longer available.');
  return {dataUrl:screenshotFrame.dataUrl,width:screenshotFrame.width,height:screenshotFrame.height,mode:screenshotInitialMode,cursor:screenshotFrame.cursor||null};
});
ipcMain.on('screenshot-ready',ev=>{
  if(!screenshotSource(ev)||!screenshotWin)return;
  clearTimeout(screenshotReadyTimer);screenshotReadyTimer=null;
  screenshotWin.show();screenshotWin.focus();screenshotWin.setAlwaysOnTop(true,'screen-saver');
});
// Always honour a cancel from the selector, even mid-commit or after an IPC identity
// race — closing an already-closed selector is harmless, a refused one is not.
ipcMain.on('screenshot-cancel',ev=>{if(!screenshotSource(ev))return;screenshotCommitting=false;closeScreenshot()});
// A delayed screenshot freezes the frame later. Hide the selector first so it cannot
// appear in its own capture, and suspend the blur-close guard while it is hidden.
ipcMain.handle('screenshot-recapture',async ev=>{
  const current=screenshotWin;
  if(!screenshotSource(ev)||!current)throw Error('Screenshot selector is no longer active.');
  screenshotSuspended=true;
  try{
    current.hide();
    await new Promise(r=>setTimeout(r,250));
    const frame=await withTimeout(captureScreenshotFrame(),15000,'Screen capture timed out. The selector was closed.');
    if(screenshotWin!==current)throw Error('Screenshot selector was closed.');
    screenshotFrame=frame;
    return {dataUrl:frame.dataUrl,width:frame.width,height:frame.height,cursor:frame.cursor||null};
  }finally{
    screenshotSuspended=false;
    if(screenshotWin===current&&!current.isDestroyed()){current.show();current.focus();current.setAlwaysOnTop(true,'screen-saver')}
  }
});
ipcMain.handle('screenshot-windows',ev=>{if(!screenshotSource(ev))throw Error('Screenshot selector is no longer active.');return withTimeout(screenshotWindowSources(),15000,'Window list timed out.')});
// Timer countdown hides the selector so the desktop can actually be set up;
// the blur-close guard is suspended while hidden, same as recapture.
ipcMain.handle('screenshot-set-visible',async(ev,visible)=>{
  const current=screenshotWin;
  if(!screenshotSource(ev)||!current)throw Error('Screenshot selector is no longer active.');
  if(visible){screenshotSuspended=false;current.show();current.focus();current.setAlwaysOnTop(true,'screen-saver')}
  else{screenshotSuspended=true;current.hide();await new Promise(r=>setTimeout(r,120))}
  return true;
});
// Full-resolution window image for OCR (picker thumbnails are too small to read).
ipcMain.handle('screenshot-window-image',async(ev,id)=>guardedShot(ev,async()=>{
  const shot=await withTimeout(windowShotImage(id),15000,'Window capture timed out.');
  return {dataUrl:'data:image/png;base64,'+shot.png.toString('base64'),width:shot.width,height:shot.height};
},20000));
async function guardedShot(ev,fn,ms=30000){
  if(!screenshotSource(ev))throw Error('Screenshot selector is no longer active.');
  screenshotCommitting=true;
  let timer=null;
  try{
    return await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>{
      notice('Screenshot timed out','The operation took too long, so the selector was closed.');
      closeScreenshot();reject(Error('Screenshot operation timed out.'));
    },ms)})]);
  }finally{clearTimeout(timer);screenshotCommitting=false}
}
ipcMain.handle('screenshot-commit',async(ev,rect,renderedPng,copy,save,opts)=>guardedShot(ev,()=>commitScreenshot(rect,renderedPng,copy!==false,save!==false,opts&&typeof opts==='object'?opts:{}),20000));
ipcMain.handle('screenshot-commit-window',async(ev,id,copy,save,opts)=>guardedShot(ev,()=>commitWindowShot(id,copy!==false,save!==false,opts&&typeof opts==='object'?opts:{}),20000));
ipcMain.handle('screenshot-ocr',async(ev,file)=>guardedShot(ev,()=>ocrImage(file),30000));
ipcMain.handle('update-status',()=>updater?updater.status():{state:app.isPackaged?'unconfigured':'dev',currentVersion:app.getVersion()});
ipcMain.handle('update-check',()=>updater?updater.check():{state:app.isPackaged?'unconfigured':'dev',currentVersion:app.getVersion()});
ipcMain.handle('update-download',()=>updater?updater.download():{state:app.isPackaged?'unconfigured':'dev',currentVersion:app.getVersion()});
ipcMain.handle('update-install',()=>updater?updater.install():false);
// Public GitHub download counts only — no telemetry, nothing about the user leaves the PC.
const downloadCounter=createDownloadCounter();
ipcMain.handle('download-stats',(_e,force)=>downloadCounter.get({force:!!force}));
ipcMain.handle('open-url',async(_e,url)=>{let parsed;try{parsed=new URL(String(url||''))}catch{throw Error('Invalid link.')}if(parsed.protocol!=='https:'||!['discord.gg','discord.com','www.discord.com'].includes(parsed.hostname))throw Error('Only Discord invite links can be opened.');await shell.openExternal(parsed.href);return true});
