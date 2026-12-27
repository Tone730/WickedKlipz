'use strict';
const $=id=>document.getElementById(id);
const fmt=s=>{s=Math.max(0,Math.round(Number(s)||0));return s>=60?`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`:`${s}s`};
const human=n=>(Number(n||0)/1048576).toFixed(1)+' MB';
const keyLabel=s=>String(s||'').replace(/CommandOrControl/g,'Ctrl').replace(/\+/g,' + ').toUpperCase();
const msg=e=>e instanceof Error?e.message:String(e);
const isStill=c=>c?.kind==='still';
const stillExt=c=>/\.jpe?g$/i.test(c?.name||'')?'JPG':'PNG';
const kindLabel=c=>isStill(c)?'Screenshot '+stillExt(c):c?.kind==='discord'?'Discord MP4':c?.kind==='vertical'?'Vertical MP4':c?.kind==='gif'?'Animated GIF':'Original';
let state=null,clips=[],clipId=null,activeTab='replay',sources=[],configDirty=false,exportBusy=false,latestExportClip=null;
function inform(s){$('statusMessage').textContent=String(s).slice(0,180)}
function changeTab(page){activeTab=page;for(const button of document.querySelectorAll('.tab-btn'))button.classList.toggle('active',button.dataset.panel===page);for(const pane of document.querySelectorAll('.pane'))pane.classList.toggle('active',pane.id===`pane-${page}`);if(page==='clips'||page==='shots')refreshClips().catch(e=>inform(msg(e)));if(page==='settings'){refreshSources().catch(e=>inform(msg(e)));refreshAudioDevices().catch(e=>inform(msg(e)))}}
for(const button of document.querySelectorAll('.tab-btn'))button.onclick=()=>changeTab(button.dataset.panel);
function render(s){if(!s?.settings)return;state=s;const ready=!!s.recording;
  $('liveStatus').classList.toggle('on',ready);$('liveText').textContent=ready?'INSTANT REPLAY • RECORDING':'REPLAY BUFFER • STANDBY';
  $('duration').textContent=fmt(s.settings.duration);$('currentGame').textContent=s.liveSource||s.settings.captureSourceName||'Full Desktop';$('captureQuality').textContent=`${s.settings.resolution} ${s.settings.fps}FPS`;
  $('save').disabled=!ready;$('toggle').textContent=ready?'■  PAUSE REPLAY BUFFER':'▶  START REPLAY BUFFER';
  $('memoryUsage').textContent=Number.isFinite(s.memoryMB)?`${s.memoryMB} MB Electron · v1.0`:'V1.0';
  $('clipKey').textContent=keyLabel(s.settings.clipHotkey);$('panelKey').textContent=keyLabel(s.settings.overlayHotkey);
  for(const b of $('lengths').querySelectorAll('button'))b.classList.toggle('active',Number(b.dataset.s)===s.settings.duration);
  paintSidePresets();
  syncShotOptions(s.settings);
  if(!configDirty)syncConfig(s.settings);
}
// Live capture telemetry, pushed from the worker through the main process once a second.
function renderHealth(h){const on=!!h?.active;
  $('sideFps').textContent=on&&h.fps?String(h.fps):'—';
  $('sideBitrate').textContent=on&&h.kbps!=null?h.kbps+'k':'—';
  $('sideEncoder').textContent=on?(h.encoder||'—'):'—';
  $('sideLag').textContent=on?`${h.backlogMB||0}M/${h.dropped||0}`:'—';
  $('sideHealth').classList.toggle('idle',!on);
}
function activeSidePreset(){const s=state?.settings;if(!s)return '';for(const [key,p] of Object.entries(state?.presets||{}))if(s.resolution===p.resolution&&s.fps===p.fps&&s.quality===p.quality)return key;return ''}
function paintSidePresets(){for(const b of $('sidePresets').querySelectorAll('button'))b.classList.toggle('active',b.dataset.preset===activeSidePreset())}
async function applySidePreset(name){const preset=state?.presets?.[name];if(!preset)return;
  try{render(await window.wicked.reconfigure({resolution:preset.resolution,fps:preset.fps,quality:preset.quality}));inform('Quality: '+preset.label+' · '+preset.resolution+' '+preset.fps+' FPS')}
  catch(e){inform('Preset failed: '+msg(e))}
}
function syncConfig(s){for(const [id,v] of [['sideMode',s.captureMode],['sideResolution',s.resolution],['sideFpsSelect',String(s.fps)],['sideQuality',s.quality],['sideAudio',s.audioMode],['sideAudioDevice',s.audioDeviceId||'default'],['exportMB',String(s.discordMB)]])if(document.activeElement!==$(id))$(id).value=v;
  $('sideAuto').checked=!!s.startCaptureOnOpen;$('sideToasts').checked=s.toastOverlay;$('sideLaunch').checked=s.launchAtLogin;
  for(const [id,k] of [['sideClipHotkey','clipHotkey'],['sideOverlayHotkey','overlayHotkey'],['sideDurationHotkey','durationHotkey'],['sideBufferHotkey','bufferHotkey'],['sideBookmarkHotkey','bookmarkHotkey']])if(document.activeElement!==$(id))$(id).value=keyLabel(s[k]);
  $('folderName').textContent=s.output||'Default Videos / Wicked Clips';
  syncShotOptions(s);
}
function syncShotOptions(s){
  for(const [id,v] of [['shotDelaySide',String(s.shotDelay??0)],['shotFormatSide',s.shotFormat||'png'],['shotQualitySide',String(s.shotJpgQuality??90)],['shotLabelSide',s.shotLabel||'']])
    if(document.activeElement!==$(id))$(id).value=v;
  $('shotCopySide').checked=s.shotCopy!==false;
  $('shotCursorSide').checked=!!s.shotCursor;
  $('shotMagnifierSide').checked=!!s.shotMagnifier;
  $('shotLastRegion').disabled=!s.shotLastRegion;
}
async function refreshSources(){sources=await window.wicked.sources();const mode=$('sideMode').value||state?.settings.captureMode||'desktop';const list=sources.filter(x=>x.kind===(mode==='desktop'?'desktop':'game'));const select=$('sideSource'),previous=select.value;select.replaceChildren();if(!list.length){select.add(new Option(mode==='game'?'No game window detected':'No display detected',''));return}
  for(const item of list)select.add(new Option(item.name,item.id));const chosen=list.find(x=>x.id===previous)||list.find(x=>x.id===state?.settings.captureSourceId)||list.find(x=>x.name===state?.settings.captureSourceName)||list[0];select.value=chosen.id;
}
async function refreshAudioDevices(){
  const result=await window.wicked.audioDevices();const select=$('sideAudioDevice');
  const previous=select.value||state?.settings.audioDeviceId||'default';select.replaceChildren();
  for(const item of result.devices||[])select.add(new Option(item.name+(item.default&&item.id!=='default'?' • system default':''),item.id));
  if(!select.options.length)select.add(new Option('No output device detected','default'));
  select.value=[...select.options].some(x=>x.value===previous)?previous:'default';
  $('audioDeviceHint').textContent=result.available?'Included in Wicked Clips: captures audio from the selected headphones/speakers. Nothing to install or run separately.':'Windows default audio only in this build.';
}
async function refreshClips(){clips=await window.wicked.clips();renderClips()}
function renderClips(){const list=$('sideClipList');list.replaceChildren();$('clipCount').textContent=clips.length+' CLIPS';if(!clips.length){const p=document.createElement('p');p.className='empty-list';p.textContent='No clips yet. Save a replay without leaving your game.';list.appendChild(p)}
  for(const c of clips.slice(0,30)){const row=document.createElement('button');row.className='clip-row'+(c.id===clipId?' selected':'');const ico=document.createElement('span');ico.className='thumb'+(isStill(c)?' still':'');ico.textContent=isStill(c)?'▣':'▶';const desc=document.createElement('span');desc.className='clip-desc';const title=document.createElement('strong');title.textContent=c.name;const subtitle=document.createElement('small');subtitle.textContent=`${kindLabel(c)} • ${human(c.size)}`;desc.append(title,subtitle);const len=document.createElement('span');len.className='length';len.textContent=isStill(c)?stillExt(c):fmt(c.duration);row.append(ico,desc,len);row.onclick=()=>selectClip(c.id);list.appendChild(row)}
  if(!clipId||!clips.some(c=>c.id===clipId)){clipId=clips[0]?.id||null;if(clipId)selectClip(clipId);else clearPreview()}
  const latest=clips.find(c=>c.kind!=='discord'&&!isStill(c))||clips.find(c=>!isStill(c));latestExportClip=latest||null;
  renderShots().catch(()=>{});
  $('lastClip').textContent=latest?.name||(clips[0]?.name||'No clips yet');$('lastMeta').textContent=latest?`${fmt(latest.duration)} • ${human(latest.size)}`:'Save your first replay';$('exportRecent').disabled=!latest;
}
const shotUrlCache=new Map();
async function renderShots(){
  const grid=$('shotRecent');if(!grid)return;
  const stills=clips.filter(isStill).slice(0,6);
  $('shotCount').textContent=clips.filter(isStill).length+' SHOTS';
  grid.replaceChildren();
  if(!stills.length){const p=document.createElement('p');p.className='empty-list';p.textContent='No screenshots yet. Take one above.';grid.appendChild(p);return}
  for(const c of stills){
    const card=document.createElement('div');card.className='shot-card';
    const thumb=document.createElement('button');thumb.className='shot-thumb';thumb.title='Click to copy this screenshot';
    const img=document.createElement('img');img.alt=c.label||c.name;thumb.appendChild(img);
    thumb.onclick=async()=>{try{await window.wicked.copyClipImage(c.id);inform('Screenshot copied — paste it anywhere.')}catch(e){inform('Copy failed: '+msg(e))}};
    const name=document.createElement('div');name.className='shot-name';name.textContent=c.label||c.name;name.title=c.name;
    const meta=document.createElement('div');meta.className='shot-meta';meta.textContent=`${stillExt(c)} • ${human(c.size)}`;
    const actions=document.createElement('div');actions.className='shot-actions';
    const copy=document.createElement('button');copy.textContent='COPY';copy.onclick=thumb.onclick;
    const open=document.createElement('button');open.textContent='SHOW';open.onclick=()=>window.wicked.showClip(c.id).catch(e=>inform(msg(e)));
    const share=document.createElement('button');share.textContent='DISCORD';share.title='Discord-ready copy (under 20 MB), copied so you can paste it';
    share.onclick=async()=>{share.disabled=true;try{const out=await window.wicked.shareDiscord(c.id,'');const r=await window.wicked.copyClipFile(out.id);inform((out.shareLabel||'Discord-ready screenshot ready')+(r.mode==='file'?' — paste it into Discord.':' — file path copied.'));await refreshClips()}catch(e){inform('Share failed: '+msg(e))}finally{share.disabled=false}};
    actions.append(copy,open,share);
    card.append(thumb,name,meta,actions);grid.appendChild(card);
    if(shotUrlCache.has(c.id))img.src=shotUrlCache.get(c.id);
    else window.wicked.clipUrl(c.id).then(url=>{if(url){shotUrlCache.set(c.id,url);img.src=url}}).catch(()=>{});
  }
}
function clearPreview(){$('sideVideo').pause();$('sideVideo').removeAttribute('src');$('sideVideo').load();$('sideVideo').style.display='';$('sideImage').classList.add('hidden');$('sideImage').removeAttribute('src');$('previewEmpty').classList.remove('hidden');$('selectedName').textContent='No clip selected';$('selectedMeta').textContent='Full quality original footage remains untouched.';$('showSelected').disabled=$('exportSide').disabled=true;$('trimEnable').disabled=false;syncTrim()}
async function selectClip(id){const c=clips.find(x=>x.id===id);if(!c)return;const still=isStill(c),changed=clipId!==id;clipId=id;if(changed)syncTrim();for(const el of document.querySelectorAll('.clip-row'))el.classList.toggle('selected',el.querySelector('strong')?.textContent===c.name);$('selectedName').textContent=c.name;$('selectedMeta').textContent=`${still?stillExt(c):fmt(c.duration)} • ${human(c.size)} • ${kindLabel(c)}`;$('showSelected').disabled=false;$('exportSide').disabled=exportBusy||still;$('trimEnable').disabled=still;try{const uri=await window.wicked.clipUrl(id);if(!uri||clipId!==id)return;$('sideVideo').style.display=still?'none':'';$('sideImage').classList.toggle('hidden',!still);if(still){$('sideVideo').pause();$('sideVideo').removeAttribute('src');$('sideVideo').load();$('sideImage').src=uri}else{$('sideImage').removeAttribute('src');$('sideVideo').src=uri;$('sideVideo').load()}$('previewEmpty').classList.add('hidden')}catch(e){inform('Cannot preview clip: '+msg(e))}}
const trimTime=t=>{const v=Math.round(Math.max(0,t)*10)/10,m=Math.floor(v/60),s=v-m*60;return `${m}:${s.toFixed(1).padStart(4,'0')}`};
function trimClip(){return clips.find(c=>c.id===clipId)}
function trimTotal(){return Number(trimClip()?.duration)||0}
function paintTrim(){const total=trimTotal(),clip=trimClip(),ok=total>=1,on=$('trimEnable').checked;let a=Number($('trimStart').value),b=Number($('trimEnd').value);if(!Number.isFinite(a))a=0;if(!Number.isFinite(b))b=total;if(ok){a=Math.max(0,Math.min(a,total));b=Math.max(0,Math.min(b,total));if(b-a<.5){b=Math.min(total,a+.5);if(b-a<.5)a=Math.max(0,b-.5)}}$('trimStart').value=String(a);$('trimEnd').value=String(b);const pct=total>0?100/total:0;$('trimFill').style.left=(a*pct)+'%';$('trimFill').style.width=(Math.max(0,b-a)*pct)+'%';$('trimStartLabel').textContent=trimTime(a);$('trimEndLabel').textContent=trimTime(b);$('trimSlide').classList.toggle('off',!on||!ok);$('trimSummary').classList.toggle('bad',!clip||!ok);$('trimSummary').textContent=!clip?'Select a clip to trim.':!ok?'This clip is too short to trim.':on?`Trimmed to ${trimTime(b-a)} · ${trimTime(a)} → ${trimTime(b)}`:`Full clip (${trimTime(total)}) · drag the handles to trim`}
function syncTrim(){const total=trimTotal(),max=String(total>=1?+total.toFixed(2):1);for(const id of['trimStart','trimEnd']){$(id).max=max;$(id).disabled=!(total>=1)}$('trimEnable').checked=false;$('trimStart').value='0';$('trimEnd').value=String(total>=1?+total.toFixed(2):0);paintTrim()}
function readTrim(){if(!$('trimEnable').checked)return null;const c=trimClip();if(!c)throw Error('Select a clip first.');const total=Number(c.duration)||0;if(total<1)throw Error('This clip is too short to trim.');const start=Number($('trimStart').value),end=Number($('trimEnd').value);if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>total+.05||end-start<.5)throw Error('Drag the handles to a range of at least 0.5 seconds.');return {start:Math.max(0,start),end:Math.min(total,end)}}
async function exportNow(id){if(exportBusy||!id)return;if(isStill(clips.find(c=>c.id===id))){inform('Screenshots are image files. Copy, open or share them directly.');return}
  // Trim controls belong to the selected clip only. Export Recent may target a different
  // clip, so never apply that range to an unrelated export.
  let trim=null;if(id===clipId){try{trim=readTrim()}catch(e){inform('Trim range problem: '+msg(e));return}}
  exportBusy=true;$('exportSide').disabled=true;$('exportRecent').disabled=true;$('exportFeedback').classList.remove('hidden');$('exportBar').style.width='0%';$('exportLabel').textContent='Preparing Discord MP4…';inform('Exporting in the panel. The replay buffer will keep recording.');try{const output=await window.wicked.exportClip(id,Number($('exportMB').value),trim);inform(`Discord MP4 ready: ${human(output.size)} • ${fmt(output.duration)}`);await refreshClips();await selectClip(output.id)}catch(e){inform('MP4 export failed: '+msg(e))}finally{exportBusy=false;$('exportSide').disabled=!clipId;$('exportRecent').disabled=!latestExportClip}}
$('close').onclick=()=>window.wicked.hideSide();$('save').onclick=async()=>{try{await window.wicked.save();inform('Clip queued! Replay continues recording while it saves.')}catch(e){inform('Save failed: '+msg(e))}};
$('toggle').onclick=async()=>{try{await window.wicked.toggleCapture();inform(state?.recording?'Stopping replay…':'Starting replay without opening the main window…')}catch(e){inform('Recorder control failed: '+msg(e))}};
for(const b of $('lengths').querySelectorAll('button'))b.onclick=async()=>{try{render(await window.wicked.settings({duration:Number(b.dataset.s)}));inform('Next clip saves the last '+fmt(+b.dataset.s)+'.')}catch(e){inform(msg(e))}};
$('seeClips').onclick=()=>changeTab('clips');$('exportRecent').onclick=()=>{const c=latestExportClip;changeTab('clips');if(c)exportNow(c.id)};
$('openFolder').onclick=$('openClipsFolder').onclick=$('sideOpenFolder').onclick=()=>window.wicked.openFolder().catch(e=>inform(msg(e)));$('joinDiscordSide').onclick=()=>window.wicked.openUrl('https://discord.gg/YwNQdu5pyh').catch(e=>inform('Could not open Discord: '+msg(e)));
for(const b of $('sidePresets').querySelectorAll('button'))b.onclick=()=>applySidePreset(b.dataset.preset);
$('sideBookmark').onclick=async()=>{try{await window.wicked.bookmark();inform('Bookmark dropped — it will be marked on your next saved clip.')}catch(e){inform('Bookmark failed: '+msg(e))}};
// Screenshots never start or need the replay buffer: these call the same
// frozen-frame path as the hotkey, which works in capture standby. Main
// hides this panel before capturing and restores it afterwards.
let shotBusy=false;
async function takeShot(mode){
  if(shotBusy)return;shotBusy=true;
  for(const id of ['shotFull','shotRegion','shotFreeform','shotWindow','shotLastRegion'])$(id).disabled=true;
  try{
    const r=await window.wicked.screenshotQuick(mode);
    if(r?.blocked)inform('Screenshot tool is already open.')
    else if(r?.opened)inform(mode==='window'?'Pick a window in the screenshot tool.':mode==='full'?'Press Enter in the screenshot tool to save the full screen.':mode==='freeform'?'Draw around what you want to cut out, then let go.':mode==='last'?'Your last region is selected — Enter confirms, or drag a new one.':'Drag a rectangle to cut out exactly what you want.');
    else{inform('Screenshot saved'+(r?.copied?' and copied — paste it anywhere.':'.'));await refreshClips()}
  }catch(e){inform('Screenshot failed: '+msg(e))}
  finally{shotBusy=false;for(const id of ['shotFull','shotRegion','shotFreeform','shotWindow','shotLastRegion'])$(id).disabled=false}
}
$('shotFull').onclick=()=>takeShot('full');
$('shotRegion').onclick=()=>takeShot('region');
$('shotFreeform').onclick=()=>takeShot('freeform');
$('shotWindow').onclick=()=>takeShot('window');
$('shotLastRegion').onclick=()=>takeShot('last');
async function shotSetting(patch,label){try{render(await window.wicked.settings(patch));inform(label)}catch(e){inform('Could not save screenshot option: '+msg(e))}}
$('shotDelaySide').onchange=e=>shotSetting({shotDelay:Number(e.target.value)},Number(e.target.value)?`Capture delay: ${e.target.value} seconds.`:'Capture delay off.');
$('shotFormatSide').onchange=e=>shotSetting({shotFormat:e.target.value},e.target.value==='jpg'?'Screenshots will save as JPG (smaller files).':'Screenshots will save as PNG (sharpest).');
$('shotQualitySide').onchange=e=>shotSetting({shotJpgQuality:Number(e.target.value)},'JPG quality '+e.target.value+'.');
$('shotLabelSide').onchange=e=>shotSetting({shotLabel:e.target.value.trim()},e.target.value.trim()?'File names will include your label.':'Screenshot label cleared.');
$('shotCopySide').onchange=e=>shotSetting({shotCopy:e.target.checked},e.target.checked?'Saved screenshots will also copy to the clipboard.':'Screenshots will save without copying.');
$('shotMagnifierSide').onchange=e=>shotSetting({shotMagnifier:e.target.checked},e.target.checked?'Magnifier loupe on while snipping.':'Magnifier loupe off.');
$('shotCursorSide').onchange=e=>shotSetting({shotCursor:e.target.checked},e.target.checked?'Mouse cursor will be included in screenshots.':'Mouse cursor stays out of screenshots.');
window.wicked.on('health',renderHealth);
$('exportSide').onclick=()=>exportNow(clipId);$('showSelected').onclick=()=>clipId&&window.wicked.showClip(clipId);$('trimEnable').onchange=paintTrim;$('trimStart').oninput=()=>{$('trimEnable').checked=true;paintTrim()};$('trimEnd').oninput=()=>{$('trimEnable').checked=true;paintTrim()};
$('sideMode').onchange=()=>{configDirty=true;refreshSources().catch(e=>inform(msg(e)))};
$('refreshSideSources').onclick=()=>refreshSources().catch(e=>inform(msg(e)));
$('refreshAudioDevices').onclick=()=>refreshAudioDevices().catch(e=>inform(msg(e)));
for(const id of ['sideSource','sideResolution','sideFpsSelect','sideQuality','sideAudio','sideAudioDevice'])$(id).onchange=()=>{configDirty=true};
$('applyCapture').onclick=async()=>{const button=$('applyCapture');button.disabled=true;inform('Applying quality and source settings without opening the main app…');try{const option=$('sideSource').selectedOptions[0];const patch={captureMode:$('sideMode').value,captureSourceId:$('sideSource').value,captureSourceName:$('sideSource').value?(option?.textContent||''):'',resolution:$('sideResolution').value,fps:Number($('sideFpsSelect').value),quality:$('sideQuality').value,audioMode:$('sideAudio').value,audioDeviceId:$('sideAudioDevice').value};render(await window.wicked.reconfigure(patch));configDirty=false;inform('Capture settings applied. Instant replay is '+(state.recording?'active.':'ready.'))}catch(e){inform('Capture change failed: '+msg(e))}finally{button.disabled=false}};
async function simpleSetting(patch){try{render(await window.wicked.settings(patch));inform('Preference saved.')}catch(e){inform('Could not update preference: '+msg(e))}}
$('sideAuto').onchange=e=>simpleSetting({startCaptureOnOpen:e.target.checked});$('sideToasts').onchange=e=>simpleSetting({toastOverlay:e.target.checked});$('sideLaunch').onchange=e=>simpleSetting({launchAtLogin:e.target.checked});
$('exportMB').onchange=e=>simpleSetting({discordMB:Number(e.target.value)});
$('sideChooseFolder').onclick=async()=>{try{const folder=await window.wicked.chooseFolder();if(folder)await simpleSetting({output:folder})}catch(e){inform(msg(e))}};
function fromKeyEvent(e){if(['Control','Shift','Alt','Meta'].includes(e.key))return null;const map={' ':'Space','ArrowUp':'Up','ArrowDown':'Down','ArrowLeft':'Left','ArrowRight':'Right','Escape':'Esc','/':'Slash','\\':'Backslash','.':'Period',',':'Comma','-':'Minus','=':'Plus',';':'Semicolon',"'":'Quote'};let key=map[e.key]||e.key;if(/^F\d{1,2}$/.test(e.code))key=e.code;if(key.length===1)key=key.toUpperCase();const mods=[];if(e.ctrlKey)mods.push('Control');if(e.altKey)mods.push('Alt');if(e.shiftKey)mods.push('Shift');if(e.metaKey)mods.push('Super');return [...mods,key].join('+')}
for(const [id,setting] of [['sideClipHotkey','clipHotkey'],['sideOverlayHotkey','overlayHotkey'],['sideDurationHotkey','durationHotkey'],['sideBufferHotkey','bufferHotkey'],['sideBookmarkHotkey','bookmarkHotkey']]){const input=$(id);input.onfocus=()=>{input.classList.add('listening');input.value='PRESS A KEY COMBINATION…'};input.onblur=()=>{input.classList.remove('listening');if(state)input.value=keyLabel(state.settings[setting])};input.onkeydown=async e=>{e.preventDefault();e.stopPropagation();if(e.key==='Escape'){input.blur();return}const key=fromKeyEvent(e);if(!key)return;if(!key.includes('+')&&!/^F(?:[1-9]|1\d|2[0-4])$/.test(key)){inform('Add Ctrl, Alt, Shift or Win — a bare key would hijack typing everywhere.');return}try{render(await window.wicked.settings({[setting]:key}));input.blur();inform('Hotkey updated: '+keyLabel(key))}catch(err){inform('Hotkey change failed: '+msg(err))}}}
window.wicked.on('state',render);
window.wicked.on('notice',x=>{if(!x.quiet)inform(x.title+' — '+x.body);if(/clip saved|MP4 ready|screenshot saved/i.test(x.title))refreshClips().catch(()=>{})});
window.wicked.on('library',items=>{clips=items;renderClips()});
window.wicked.on('progress',x=>{$('exportFeedback').classList.remove('hidden');$('exportLabel').textContent=x.label||'Exporting…';$('exportBar').style.width=`${x.value||0}%`});
(async()=>{try{render(await window.wicked.state());await refreshClips();await refreshAudioDevices()}catch(e){inform('Panel start error: '+msg(e))}})();

setInterval(async()=>{if(document.visibilityState==='visible')try{render(await window.wicked.state())}catch{}},15000);
