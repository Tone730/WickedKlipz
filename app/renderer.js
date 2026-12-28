'use strict';
const $ = id => document.getElementById(id);
const views = ['dashboard','library','trash','favorites','settings','hotkeys','guide','diagnostics'];
let state=null,clips=[],selectedId=null,exportBusy=false,toastTimer=null,previewRequest=0,previewKind='';
const batchSelected=new Set();
let libraryQuery='',librarySort='newest',libraryType='all';
// Unsaved Settings edits: state pushes (health/recording/library updates) used to
// repaint every Settings field from saved state, silently reverting edits the user
// had not saved yet — only the focused field was protected. Dirty fields now win
// until Save succeeds; a rejected save keeps them and says exactly why.
const dirtySettings=new Set();let savingSettings=false;
const SETTINGS_FIELD_IDS=['settingsResolution','settingsFps','settingsQuality','settingsAudio','settingsAudioDevice','settingsMB','settingsMaxClips','settingsStorageCap','settingsShotMode','settingsShotDelay','settingsShotFormat','settingsShotQuality','settingsShotLabel','settingsClipPrefix','notifications','toastOverlay','soundAlerts','launchAtLogin','autoStart','gameModeToggle','shotCopy','shotCursor','shotMagnifier','separateAudioTracks','lowResource','micNoiseSuppression','bookmarkSavesClip','autoUpdateCheck','cloudUpload'];
const settingsFieldDirty=id=>dirtySettings.has(id)||document.activeElement===$(id);
function paintSaveSettings(){const btn=$('saveSettings');if(!btn)return;btn.disabled=savingSettings;btn.textContent=savingSettings?'Saving…':dirtySettings.size?'Save Settings • Unsaved changes':'Save Settings'}
function persistFavorites(){try{localStorage.setItem('wicked-clip-favorites',JSON.stringify([...favorites]))}catch{}}
const fmt = s => {s=Math.max(0,Math.round(+s||0));return s>=60?`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`:`${s}s`};
const clock = s => {s=Math.max(0,Math.floor(+s||0));return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`};
const human=n=>(Number(n||0)/1048576).toFixed(1)+' MB';
// Relative timestamps make a freshly saved clip easy to spot, while older clips keep
// a readable calendar date. Updated whenever the library repaints — no ticking timer.
function relative(t){const ms=Date.now()-(+t||0);if(!Number.isFinite(ms)||ms<0)return 'just now';const min=Math.floor(ms/60000);
  if(min<1)return 'just now';if(min<60)return min+'m ago';const hr=Math.floor(min/60);if(hr<24)return hr+'h ago';const d=Math.floor(hr/24);
  if(d<7)return d+'d ago';return new Date(+t).toLocaleDateString()}
const keyLabel=s=>String(s||'').replace(/CommandOrControl/g,'Ctrl').replace(/\+/g,' + ').toUpperCase();
const msg=e=>e instanceof Error?e.message:String(e);
// Never paint an error toast into a saved clip; while recording, the main process
// already suppresses notices and the error is still written to the renderer console.
function errorToast(title,message){if(!state?.recording&&!state?.settings?.gameMode)showToast(title,message)}
window.addEventListener('error',ev=>{try{console.error('Renderer error:',ev.error||ev.message);errorToast('Wicked Clips error',msg(ev.error||ev.message||'Unexpected error').slice(0,180))}catch{}});
window.addEventListener('unhandledrejection',ev=>{try{console.error('Renderer rejection:',ev.reason);errorToast('Wicked Clips error',msg(ev.reason||'Unexpected error').slice(0,180))}catch{}});
const icon=id=>`<svg class="ico"><use href="#i-${id}"/></svg>`;
const isStill=c=>c?.kind==='still';
const stillExt=c=>/\.jpe?g$/i.test(c?.name||'')?'JPG':'PNG';
const kindLabel=c=>isStill(c)?'Screenshot '+stillExt(c):c?.kind==='discord'?'Discord MP4':c?.kind==='vertical'?'Vertical MP4':c?.kind==='gif'?'Animated GIF':'Original';
const clipGlyph=c=>isStill(c)?'▣':c?.kind==='discord'?'↓':'▶';
const clipLength=c=>isStill(c)?stillExt(c):fmt(c?.duration);
let favorites=new Set();try{favorites=new Set(JSON.parse(localStorage.getItem('wicked-clip-favorites')||'[]'))}catch{}
function showToast(title,body=''){$('toastTitle').textContent=title;$('toastText').textContent=body;$('toast').classList.remove('invisible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.add('invisible'),5800)}
function switchTab(id){if(!views.includes(id))return;for(const name of views)$(name).classList.toggle('hidden',name!==id);for(const nav of document.querySelectorAll('.nav'))nav.classList.toggle('active',nav.dataset.tab===id);const sc=document.querySelector('.scroll-area');if(sc)sc.scrollTop=0;if(id==='library')refreshLibrary();if(id==='trash'){refreshTrash();refreshStorage()}if(id==='favorites')renderFavorites();if(id==='settings')refreshAudioDevices().catch(e=>showToast('Audio devices',msg(e)));if(id==='diagnostics')openDiagnostics().catch(e=>showToast('Diagnostics',msg(e)))}
function audioVisualState(s){if(!s?.settings)return;const capturing=!!s.recording;
  $('headerStatus').innerHTML='<i></i> '+(capturing?'INSTANT REPLAY ACTIVE':'REPLAY STANDBY');$('headerStatus').classList.toggle('online',capturing);
  $('sidebarEngine').textContent=capturing?'Replay active':'Ready to clip';$('sidebarDot').classList.toggle('online',capturing);$('bottomLed').classList.toggle('online',capturing);
  $('liveBadge').innerHTML=`<i class="record-dot"></i> ${capturing?'REC • REPLAY ACTIVE':'REPLAY STANDBY'}`;$('liveBadge').classList.toggle('off',!capturing);
  $('bufferBtn').innerHTML=icon(capturing?'stop':'record')+`<span id="bufferText">${capturing?'Stop (no save)':'Start Capture'}</span>`;$('saveBtn').disabled=!capturing;const ss=$('saveStopBtn');if(ss)ss.disabled=!capturing;
  $('engineStatus').textContent=capturing?'ACTIVE':'OFFLINE';$('engineStatus').classList.toggle('on',capturing);$('sourceGreen').classList.toggle('on',capturing);
  $('engineCapture').textContent=s.liveSource||s.settings.captureSourceName||(s.settings.captureMode==='game'?'Choose game window':'Full Desktop');
  $('statQuality').textContent=s.settings.resolution==='native'?'Native':s.settings.resolution;$('statFps').textContent=s.settings.fps+' FPS';$('videoQuality').innerHTML=icon('monitor')+` ${s.settings.resolution==='native'?'Native':s.settings.resolution} · ${s.settings.fps} FPS`;
  $('audioState').textContent=capturing?(s.audioActive?'Audio recording':'Video only'):'Audio: '+({none:'Off',system:'System',mic:'Mic',both:'System + Mic'}[s.settings.audioMode]||'System');
  $('footerStatus').textContent=s.settings.gameMode?'GAME MODE • REPLAY PAUSED':(capturing?'RECORDING — REPLAY BUFFER ACTIVE':'STANDBY — NOT RECORDING');$('rangeState').textContent=capturing?'REPLAY BUFFER RUNNING':'START CAPTURE TO BEGIN BUFFERING';
  $('durationDisplay').textContent=fmt(s.settings.duration);$('rangeLabel').textContent='Last '+fmt(s.settings.duration)+' selected';$('durationNote').textContent=`The next saved clip will include up to ${fmt(s.settings.duration)} of buffered footage.`;
  if(document.activeElement!==$('replayRange'))$('replayRange').value=s.settings.duration;
  for(const b of $('durationButtons').querySelectorAll('button'))b.classList.toggle('selected',+b.dataset.seconds===s.settings.duration);
  $('keyTip').textContent=keyLabel(s.settings.clipHotkey);$('sideKeyTip').textContent=keyLabel(s.settings.overlayHotkey);
  $('guideSave').textContent=keyLabel(s.settings.clipHotkey);$('guideDuration').textContent=keyLabel(s.settings.durationHotkey);$('guideToggle').textContent=keyLabel(s.settings.bufferHotkey);$('guideSide').textContent=keyLabel(s.settings.overlayHotkey);
  $('gameMode').classList.toggle('selected',s.settings.captureMode==='game');$('desktopMode').classList.toggle('selected',s.settings.captureMode==='desktop');
  // Capture source changes go through the coordinated restart path instead of requiring manual stop.
  for(const key of ['captureSource','refreshSources','desktopMode','gameMode'])$(key).disabled=false;
  for(const [id,val] of [['settingsResolution',s.settings.resolution],['settingsFps',String(s.settings.fps)],['settingsQuality',s.settings.quality],['settingsAudio',s.settings.audioMode],['settingsAudioDevice',s.settings.audioDeviceId||'default'],['settingsMB',String(s.settings.discordMB)],['settingsMaxClips',String(s.settings.maxClips??50)],['settingsStorageCap',String(s.settings.storageCapGB??0)],['settingsShotMode',s.settings.shotMode||'region'],['settingsShotDelay',String(s.settings.shotDelay??0)],['settingsShotFormat',s.settings.shotFormat||'png'],['settingsShotQuality',String(s.settings.shotJpgQuality??90)],['settingsShotLabel',s.settings.shotLabel||'']])if(!settingsFieldDirty(id))$(id).value=val;
  $('outputPath').value=s.settings.output||'Default Videos / Wicked Clips';if(!settingsFieldDirty('settingsClipPrefix'))$('settingsClipPrefix').value=s.settings.clipNamePrefix||'Wicked';
  for(const key of ['clipHotkey','durationHotkey','bufferHotkey','overlayHotkey','bookmarkHotkey','screenshotHotkey','screenshotFallbackHotkey','gameModeHotkey'])if(document.activeElement!==$(key))$(key).value=keyLabel(s.settings[key]);
  // The capture-source button owns #gameMode; the Settings toggle has a distinct id.
  for(const [id,key] of [['notifications','notifications'],['toastOverlay','toastOverlay'],['soundAlerts','soundAlerts'],['launchAtLogin','launchAtLogin'],['autoStart','startCaptureOnOpen'],['gameModeToggle','gameMode'],['shotCopy','shotCopy'],['shotCursor','shotCursor'],['shotMagnifier','shotMagnifier'],['separateAudioTracks','separateAudioTracks'],['lowResource','lowResource'],['micNoiseSuppression','micNoiseSuppression'],['bookmarkSavesClip','bookmarkSavesClip'],['autoUpdateCheck','autoUpdateCheck'],['cloudUpload','cloudUpload']])if(!settingsFieldDirty(id)&&$(id))$(id).checked=!!s.settings[key];
  const statuses=$('shortcutStatus');statuses.replaceChildren();for(const [label,status] of Object.entries(s.hotkeyStatuses||{})){const node=document.createElement('div');node.className=status==='Active'?'good':'bad';node.textContent=`${label}: ${status}`;statuses.appendChild(node)}
}
function updateState(s){state=s;audioVisualState(s);paintPresets();paintMixFromSettings(s);const ver=$('appVersion');if(ver&&s.version)ver.textContent='Wicked Clips v'+s.version;const dv=$('dashVersion');if(dv&&s.version)dv.textContent='VERSION '+s.version;const ucv=$('updateCurrentVersion');if(ucv&&s.version)ucv.textContent='Wicked Clips v'+s.version;const el=$('diskStatus');if(el&&s){const free=s.diskFreeMB,cap=Number(s.settings?.maxClips)||0;const base=free==null?'LOCAL CAPTURE • NO OBS REQUIRED':`LOCAL CAPTURE • ${free>=1024?(free/1024).toFixed(0)+' GB':free+' MB'} FREE • ${s.libraryMB||0} MB CLIPS`;el.textContent=base+(cap?` • KEEPS NEWEST ${cap} CLIPS`:' • KEEPS ALL CLIPS');el.classList.toggle('low',free!=null&&free<2048)}}

// Live capture health — fed by the capture worker once a second through the main process.
let lastHealth=null;
function renderHealth(h){lastHealth=h||{};const on=!!lastHealth.active;
  $('healthFps').textContent=on&&lastHealth.fps?String(lastHealth.fps):'—';
  $('healthBitrate').textContent=on&&lastHealth.kbps!=null?lastHealth.kbps+' kbps':'—';
  $('healthEncoder').textContent=on?(lastHealth.encoder||'—'):'—';
  $('healthLag').textContent=on?`${lastHealth.backlogMB||0} MB / ${lastHealth.dropped||0}`:'—';
  $('healthGrid').classList.toggle('idle',!on);
}

// One-click quality presets reuse the coordinated reconfigure path, so applying
// one while recording briefly restarts the buffer just like changing a dropdown.
function activePreset(){const s=state?.settings;if(!s)return '';for(const [key,p] of Object.entries(state?.presets||{}))if(s.resolution===p.resolution&&s.fps===p.fps&&s.quality===p.quality)return key;return ''}
function paintPresets(){const row=$('qualityPresets');if(!row)return;for(const b of row.querySelectorAll('button'))b.classList.toggle('active',b.dataset.preset===activePreset())}
async function applyPreset(name){const preset=state?.presets?.[name];if(!preset)return;
  try{updateState(await window.wicked.reconfigure({resolution:preset.resolution,fps:preset.fps,quality:preset.quality}));showToast('Quality preset applied',`${preset.label} · ${preset.resolution==='native'?'Native':preset.resolution} ${preset.fps} FPS`)}
  catch(e){showToast('Preset could not be applied',msg(e))}}

// Diagnostics collects data Wicked Clips already has; the export test exercises
// the exact FFmpeg/encoder pipeline used for real Discord exports.
async function openDiagnostics(){try{await refreshDiagnostics()}catch(e){const el=document.createElement('p');el.className='hint';el.textContent='Diagnostics unavailable: '+msg(e);$('diagList').replaceChildren(el)}}
async function refreshDiagnostics(){const d=await window.wicked.diagnostics();
  const rows=[['App',d.app],['Electron / Chromium',`${d.electron} / ${d.chrome}`],['OS',d.os],['FFmpeg',d.ffmpeg],['Export encoder',d.encoder],['Capture audio backend',d.audioBackend+(d.nativeAudio?' (native helper)':' (browser)')],['Audio helper',d.audioHelper?(d.audioHelper.present?'Included in app · ready':'Included in app · not found')+(d.audioHelper.lastDevice?' · device: '+d.audioHelper.lastDevice:'')+(d.audioHelper.recoveries?' · recoveries: '+d.audioHelper.recoveries:'')+(d.audioHelper.lastError?' · last error: '+d.audioHelper.lastError:''):'—'],['Capture encoder',d.captureHealth?.encoder||'—'],['Live capture',d.captureHealth?.active?`${d.captureHealth.fps||'?'} FPS · ${d.captureHealth.kbps??'?'} kbps`:'standby'],['Auto-restarts',`${d.restartCount}${d.lastCrashReason?' · last: '+d.lastCrashReason:''}`],['Capture state',d.captureDesired?'Wanted / '+(d.recording?'recording':'starting'):'Stopped'+(d.gameMode?' (Game Mode)':'')],
    ['Last save error',d.lastSaveError||'-'],['Bookmarks this session',d.bookmarks],['Clips in library',d.clips],['Retention',d.maxClips?`Keep newest ${d.maxClips}`:'Unlimited'],['Memory',d.memoryMB!=null?d.memoryMB+' MB':'—'],['Disk free',d.diskFreeMB!=null?d.diskFreeMB+' MB':'—'],['Output folder',d.output],['User data',d.userData],['Build',d.packaged?'Installed':'Development']];
  $('diagList').replaceChildren();for(const [k,v] of rows){const row=document.createElement('div');row.className='diag-row';const key=document.createElement('span');key.textContent=k;const val=document.createElement('b');val.textContent=String(v??'—');row.append(key,val);$('diagList').appendChild(row)}
}
async function runDiagTest(){const btn=$('runDiagTest'),box=$('diagResult');btn.disabled=true;box.classList.remove('hidden','bad','good');box.textContent='Running export test…';
  try{const r=await window.wicked.testExport();box.classList.add('good');box.textContent=`PASS · ${r.encoder} · ${r.ms} ms · ${human(r.bytes)} (target ${human(r.targetBytes)})${r.withinLimit?' · within limit':' · over target'}`;await refreshDiagnostics()}
  catch(e){box.classList.add('bad');box.textContent='FAIL · '+msg(e)}finally{btn.disabled=false}}
async function copyDiagnostics(){try{const d=await window.wicked.diagnostics();await window.wicked.copyText(JSON.stringify(d,null,2));showToast('Diagnostics copied','Paste the report into your Discord support message.')}catch(e){showToast('Copy failed',msg(e))}}
async function refreshSources(){try{let list=(await window.wicked.sources()).filter(x=>state.settings.captureMode==='desktop'?x.kind==='desktop':x.kind==='game');const picker=$('captureSource');picker.replaceChildren();if(!list.length){picker.add(new Option('No matching source available',''));if(state.settings.captureMode==='game'){if(state.recording){showToast('Game not available','Stop replay capture before switching back to Full Desktop.');return}showToast('Game not available','Using Full Desktop so instant replay can keep running.');updateState(await window.wicked.settings({captureMode:'desktop',captureSourceId:'',captureSourceName:''}));return refreshSources()}return}for(const source of list)picker.add(new Option(source.name,source.id));const choice=list.find(x=>x.id===state.settings.captureSourceId)||list.find(x=>x.name===state.settings.captureSourceName)||list[0];picker.value=choice.id;if(!state.recording)updateState(await window.wicked.settings({captureSourceId:choice.id,captureSourceName:choice.name}))}catch(e){showToast('Source list problem',msg(e))}}
async function refreshAudioDevices(){try{const r=await window.wicked.audioDevices();const picker=$('settingsAudioDevice');const chosen=state?.settings.audioDeviceId||'default';picker.replaceChildren();for(const device of r.devices||[])picker.add(new Option(device.name,device.id));if(!picker.length)picker.add(new Option('Default output (helper missing)','default'));if(!settingsFieldDirty('settingsAudioDevice'))picker.value=[...picker.options].some(o=>o.value===chosen)?chosen:'default';if(!r.available)picker.title=r.note||'Use Windows default output'}catch(e){showToast('Playback device detection',msg(e))}}
async function sourceMode(mode){try{const list=(await window.wicked.sources()).filter(x=>x.kind===(mode==='desktop'?'desktop':'game'));if(!list.length)throw Error('No '+(mode==='game'?'game windows':'displays')+' are available right now.');const choice=list[0];updateState(await window.wicked.reconfigure({captureMode:mode,captureSourceId:choice.id,captureSourceName:choice.name}));await refreshSources();showToast('Capture source changed',choice.name)}catch(e){showToast('Capture source error',msg(e))}}
// Recording runs in an isolated lightweight hidden capture window.
async function toggle(){try{await window.wicked.toggleCapture()}catch(e){showToast('Recorder control failed',msg(e))}}
async function save(){try{const result=await window.wicked.save();showToast('Clip queued',`Saving up to ${fmt(result.requestedDuration)} in the background. You can keep playing.`)}catch(e){showToast('Could not save clip',msg(e))}}
async function duration(seconds){try{const s=+seconds;if(!Number.isInteger(s)||s<15||s>300)throw Error('Choose 15–300 seconds.');updateState(await window.wicked.settings({duration:s}));showToast('Replay window updated','Saving the last '+fmt(s)+' with the next hotkey.')}catch(e){showToast('Duration change failed',msg(e))}}
async function refreshLibrary(){try{clips=await window.wicked.clips();renderLibrary()}catch(e){showToast('Clip library error',msg(e))}}
function titleOf(c){if(!c)return 'Your next great clip starts here';if(c.label)return c.label;const bare=c.name.replace(/\.(webm|mp4|mkv|png)$/i,'').replace(/_/g,' ');return isStill(c)?bare.replace(/^Wicked Shot /,'Screenshot · '):bare.replace(/^Wicked /,'Wicked Clip · ')}
function visibleClips(){const q=libraryQuery.trim().toLowerCase();let list=q?clips.filter(c=>String(c.name||'').toLowerCase().includes(q)||String(c.source||'').toLowerCase().includes(q)||String(c.label||'').toLowerCase().includes(q)||(c.tags||[]).join(' ').toLowerCase().includes(q)||(c.kind==='discord'&&'mp4'.includes(q))||(isStill(c)&&'png screenshot shot'.includes(q))):clips.slice();
  if(libraryType==='still') list=list.filter(c=>isStill(c));
  else if(libraryType==='discord') list=list.filter(c=>c.kind==='discord');
  else if(libraryType==='clip') list=list.filter(c=>!isStill(c)&&c.kind!=='discord');
  const by={newest:(a,b)=>(+b.created||0)-(+a.created||0),oldest:(a,b)=>(+a.created||0)-(+b.created||0),largest:(a,b)=>(+b.size||0)-(+a.size||0),longest:(a,b)=>(+b.duration||0)-(+a.duration||0),name:(a,b)=>String(a.name).localeCompare(String(b.name))};
  return list.sort(by[librarySort]||by.newest)}
function renderLibrary(){const shown=visibleClips();const total=clips.reduce((acc,c)=>acc+(+c.size||0),0);$('libraryCount').textContent=String(clips.length);$('libraryTag').textContent=clips.length+' CLIPS • '+human(total);const fc=$('clipFilterCount');if(fc)fc.textContent=shown.length===clips.length?'':shown.length+' / '+clips.length+' SHOWN';$('clipList').replaceChildren();
  if(!shown.length){const el=document.createElement('div');el.className='empty';el.innerHTML=libraryQuery.trim()?'<b>No clips match that search</b><span>Try a different name or clear the search box.</span>':'<b>No clips saved yet</b><span>Start recording and save your first replay.</span>';$('clipList').appendChild(el)}
  // Drop batch selections for clips that no longer exist, then repaint the bar.
  for(const id of [...batchSelected])if(!clips.some(c=>c.id===id))batchSelected.delete(id);
  const RENDER_CAP=250;for(const clip of shown.slice(0,RENDER_CAP)){const row=document.createElement('button');row.className='clip-row'+(clip.id===selectedId?' selected':'');const check=document.createElement('span');check.className='batch-check'+(batchSelected.has(clip.id)?' on':'');check.dataset.id=clip.id;check.textContent=batchSelected.has(clip.id)?'✓':'';check.title='Toggle for batch export';check.onclick=e=>{e.stopPropagation();if(isStill(clip)){showToast('Screenshots are image files','Copy, open or share them directly — video export does not apply.');return}toggleBatch(clip.id)};if(isStill(clip))check.style.visibility='hidden';const glyph=document.createElement('span');glyph.className='clip-glyph'+(isStill(clip)?' still':'');glyph.textContent=clipGlyph(clip);const info=document.createElement('span');info.className='clip-info';const name=document.createElement('b');name.textContent=clip.label||clip.name;const sub=document.createElement('small');sub.textContent=`${relative(clip.created)} • ${human(clip.size)} • ${kindLabel(clip)}${clip.source?' • '+clip.source:''}${clip.tags?.length?' • #'+clip.tags.join(' #'):''}`;info.append(name,sub);const len=document.createElement('span');len.className='clip-length';len.textContent=clipLength(clip);row.append(check,glyph,info,len);row.onclick=()=>selectClip(clip.id);$('clipList').appendChild(row)}
  if(shown.length>250){const note=document.createElement('div');note.className='empty';note.innerHTML='<b>Showing first 250 clips</b><span>Search or sort to narrow the list — batch select still covers everything shown by your filters.</span>';$('clipList').appendChild(note)}paintBatchBar();renderRecent();renderFavorites();if(!clips.some(c=>c.id===selectedId))selectedId=null;if(!selectedId&&shown.length)selectClip(shown[0].id);else selectedData()}
function toggleBatch(id){if(batchSelected.has(id))batchSelected.delete(id);else batchSelected.add(id);paintBatchBar();
  for(const row of document.querySelectorAll('.clip-row')){const check=row.querySelector('.batch-check');if(check){const on=batchSelected.has(check.dataset.id);check.classList.toggle('on',on);check.textContent=on?'✓':''}}}
function paintBatchBar(){const n=batchSelected.size,vis=visibleClips(),picked=vis.filter(c=>batchSelected.has(c.id)).length;$('batchCount').textContent=n+' selected'+(n>=2?' — montage uses tick order':'');$('batchExportBtn').disabled=!n;const mb=$('montageBtn');if(mb)mb.disabled=n<2;const trashBtn=$('batchTrashBtn');if(trashBtn)trashBtn.disabled=!n;const clearBtn=$('batchClearBtn');if(clearBtn)clearBtn.disabled=!n;const all=$('selectAllClips');all.checked=vis.length>0&&picked===vis.length;all.indeterminate=picked>0&&picked<vis.length}
async function batchExport(){if(exportBusy||!batchSelected.size)return;exportBusy=true;$('batchExportBtn').disabled=true;showExportProgress('Starting batch export…',0);
  try{const r=await window.wicked.batchExport([...batchSelected],Number($('discordSize').value),$('batchFormat').value,$('accurateTrim').checked);showToast('Batch export complete',`${r.results.length} exported${r.failed.length?', '+r.failed.length+' failed':''}`);await refreshLibrary()}
  catch(e){showToast('Batch export failed',msg(e))}finally{exportBusy=false;paintBatchBar()}}

async function batchTrash(){if(exportBusy||!batchSelected.size)return;const ids=[...batchSelected];if(!confirm('Move '+ids.length+' selected item(s) to Recently Deleted?'))return;exportBusy=true;paintBatchBar();let ok=0,failed=0;
  try{for(const id of ids){try{await window.wicked.trashClip(id);batchSelected.delete(id);ok++}catch{failed++}} showToast('Moved to trash',ok+' moved'+(failed?', '+failed+' failed':''));await refreshTrash();await refreshLibrary();await refreshStorage()}finally{exportBusy=false;paintBatchBar()}}
async function createMontage(){if(exportBusy||batchSelected.size<2)return;exportBusy=true;paintBatchBar();showExportProgress('Building montage…',0);
  try{const c=await window.wicked.montage([...batchSelected],Number($('discordSize').value),{transition:$('montageTransition').value});showToast('Montage is ready',`${human(c.size)} • ${fmt(c.duration)} · originals preserved`);await refreshLibrary();await selectClip(c.id)}
  catch(e){showToast('Montage failed',msg(e))}finally{exportBusy=false;paintBatchBar()}}
function clearBatchSelection(){batchSelected.clear();paintBatchBar();renderLibrary()}
function showExportProgress(label,value){$('exportProgress').classList.remove('hidden');$('progressLabel').textContent=label;$('progressBar').style.width=(value||0)+'%'}
function decorateThumbnail(media,id){window.wicked.clipUrl(id).then(src=>{if(!src||!media.isConnected)return;if(media.tagName==='IMG'){media.src=src;return}media.src=src;media.addEventListener('loadedmetadata',()=>{try{media.currentTime=Math.min(0.6,Math.max(0,media.duration/8))}catch{}},{once:true})}).catch(()=>{})}
function renderRecent(){$('recentClips').replaceChildren();const first=clips.slice(0,5);if(!first.length){const node=document.createElement('div');node.className='recent-empty';node.innerHTML=icon('clips')+'<div><b>Your saved clips will show here</b><p>Start capture, save a replay, and it will be ready to view.</p></div>';$('recentClips').appendChild(node);return}
  for(const c of first){const btn=document.createElement('button');btn.className='recent-clip'+(c.id===selectedId?' selected':'');btn.title=c.name;const media=isStill(c)?document.createElement('img'):document.createElement('video');if(!isStill(c)){media.muted=true;media.playsInline=true;media.preload='metadata'}const label=document.createElement('span');label.className='clip-name';label.textContent=isStill(c)?stillExt(c)+' • '+titleOf(c):c.kind==='discord'?'MP4 • '+titleOf(c):titleOf(c);const play=document.createElement('span');play.className='clip-play';play.innerHTML=icon(isStill(c)?'camera':'play');const len=document.createElement('span');len.className='clip-time';len.textContent=clipLength(c);btn.append(media,label,play,len);btn.onclick=()=>selectClip(c.id);$('recentClips').appendChild(btn);decorateThumbnail(media,c.id)}}
function renderFavorites(){let stale=false;for(const id of [...favorites])if(!clips.some(c=>c.id===id)){favorites.delete(id);stale=true}if(stale)persistFavorites();$('favoriteClips').replaceChildren();const list=clips.filter(c=>favorites.has(c.id));if(!list.length){const node=document.createElement('div');node.className='panel empty';node.innerHTML='<b>No favorites yet</b><span>Choose any saved clip and press the star to add it here.</span>';$('favoriteClips').appendChild(node);return}
  for(const c of list){const slot=document.createElement('div');slot.className='favorite-slot';const btn=document.createElement('button');btn.className='favorite-card';const media=isStill(c)?document.createElement('img'):document.createElement('video');if(!isStill(c)){media.muted=true;media.playsInline=true;media.preload='metadata'}const title=document.createElement('b');title.className='favorite-title';title.textContent=titleOf(c);const meta=document.createElement('div');meta.className='favorite-meta';meta.textContent=`${clipLength(c)} • ${human(c.size)}`;btn.append(media,title,meta);btn.onclick=()=>{selectClip(c.id);switchTab('dashboard')};const rm=document.createElement('button');rm.className='fav-remove';rm.title='Remove from favorites';rm.textContent='★';rm.onclick=()=>{favorites.delete(c.id);persistFavorites();renderFavorites();selectedData();showToast('Removed from favorites',titleOf(c))};slot.append(btn,rm);$('favoriteClips').appendChild(slot);if($('favoriteClips').children.length<=(state?.settings?.lowResource?6:24))decorateThumbnail(media,c.id)}}
// Recently Deleted and Storage are read-only until the user clicks a button. The main
// process owns the catalog and the file moves, so the renderer never guesses a path.
let trashItems=[];
async function refreshTrash(){try{trashItems=await window.wicked.trashList();renderTrash()}catch(e){showToast('Recently Deleted error',msg(e))}}
function renderTrash(){const tag=$('trashTag');if(tag)tag.textContent=trashItems.length+' ITEM'+(trashItems.length===1?'':'S');const count=$('trashCount');if(count)count.textContent=String(trashItems.length);
  const box=$('trashList');if(!box)return;box.replaceChildren();
  if(!trashItems.length){const el=document.createElement('div');el.className='empty';el.innerHTML='<b>Nothing in the bin</b><span>Clips you move to trash appear here until you restore or delete them.</span>';box.appendChild(el);
    const empty=$('emptyTrash');if(empty)empty.disabled=true;return}
  const empty=$('emptyTrash');if(empty)empty.disabled=false;
  for(const item of trashItems){const row=document.createElement('div');row.className='trash-row';
    const glyph=document.createElement('span');glyph.className='clip-glyph';glyph.textContent=item.name?.endsWith('.mp4')?'↓':'▶';
    const info=document.createElement('span');info.className='clip-info';const name=document.createElement('b');name.textContent=item.name||'Clip';const sub=document.createElement('small');sub.textContent=`Deleted ${relative(item.deletedAt)} • ${human(item.size)}`;info.append(name,sub);
    const ops=document.createElement('span');ops.className='clip-ops';
    const restore=document.createElement('button');restore.className='btn';restore.textContent='Restore';restore.onclick=async()=>{try{await window.wicked.trashRestore(item.id);showToast('Clip restored',name.textContent);await refreshTrash();await refreshLibrary()}catch(e){showToast('Restore failed',msg(e))}};
    const forever=document.createElement('button');forever.className='btn btn-danger';forever.textContent='Delete forever';forever.onclick=async()=>{try{await window.wicked.trashDelete(item.id);showToast('Clip permanently deleted',name.textContent);await refreshTrash();await refreshStorage()}catch(e){showToast('Delete failed',msg(e))}};
    ops.append(restore,forever);row.append(glyph,info,ops);box.appendChild(row)}}
async function refreshStorage(){try{const s=await window.wicked.storageStats();const box=$('storageList');if(!box)return;box.replaceChildren();
  for(const [label,bytes] of Object.entries(s.groups||{})){const row=document.createElement('div');row.className='diag-row';const b=document.createElement('b');b.textContent=label;const span=document.createElement('span');span.textContent=human(bytes);row.append(b,span);box.appendChild(row)}
  const total=document.createElement('div');total.className='diag-row';const b=document.createElement('b');b.textContent='Total used';const span=document.createElement('span');span.textContent=human(s.total)+(s.files!=null?` · ${s.files} files`:'');total.append(b,span);box.appendChild(total);
  if(s.freeMB!=null){const free=document.createElement('div');free.className='diag-row';const fb=document.createElement('b');fb.textContent='Free on drive';const fs=document.createElement('span');fs.textContent=s.freeMB>=1024?(s.freeMB/1024).toFixed(1)+' GB':s.freeMB+' MB';free.append(fb,fs);box.appendChild(free)}
}catch(e){const box=$('storageList');if(box){const el=document.createElement('p');el.className='hint';el.textContent='Storage stats unavailable: '+msg(e);box.replaceChildren(el)}}}
async function copyClipLink(){if(!selectedId)return;try{const url=await window.wicked.clipUrl(selectedId);if(!url)throw Error('This clip is no longer available.');
  if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(url);else await window.wicked.copyClipPath(selectedId);
  showToast('Link copied','The local clip link is on your clipboard.')}catch(e){showToast('Copy link failed',msg(e))}}
async function copyClipImage(){if(!selectedId)return;try{await window.wicked.copyClipImage(selectedId);const c=clips.find(x=>x.id===selectedId);showToast('Image copied',isStill(c)?'This screenshot is on your clipboard.':'A still frame from this clip is on your clipboard.')}catch(e){showToast('Copy image failed',msg(e))}}
async function testMic(){const btn=$('micTestBtn'),out=$('micTestResult');if(!btn||!out)return;btn.disabled=true;out.textContent='Listening for 2 seconds…';
  try{const r=await window.wicked.micTest();
    out.textContent=r.ok?`Default mic detected · peak ${Math.round(r.peak*100)}%`:`No signal from the default mic (peak ${Math.round(r.peak*100)}%). Check your microphone.`;
  }catch(e){out.textContent='Test failed: '+msg(e)}finally{btn.disabled=false}}
function selectedData(){const c=clips.find(clip=>clip.id===selectedId),still=isStill(c);
  $('heroTitle').textContent=titleOf(c);$('heroSub').textContent=c?`${relative(c.created)} · ${clipLength(c)} · ${human(c.size)}`:'Save a replay and it will appear here for instant playback.';
  $('selectedQuickTitle').textContent=c?titleOf(c):'No clips saved yet';$('selectedQuickMeta').textContent=c?`${clipLength(c)} • ${human(c.size)}`:'Your latest clip will appear here.';
  $('selectedClipName').textContent=c?(c.label||c.name):'Select a clip';if(c&&$('clipLabel').dataset.clipId!==c.id){$('clipLabel').dataset.clipId=c.id;$('clipLabel').value=c.label||'';$('clipTags').value=(c.tags||[]).join(', ')}$('selectedClipMeta').textContent=c?`${clipLength(c)} • ${human(c.size)} • ${relative(c.created)}`:'Select a saved clip to preview it.';
  $('selectedClipType').textContent=c?(still?'SCREENSHOT '+stillExt(c):c.kind==='discord'?'DISCORD MP4':c.kind==='vertical'?'VERTICAL MP4':c.kind==='gif'?'ANIMATED GIF':'FULL ORIGINAL'):'NO SELECTION';
  for(const id of ['heroPlay','heroFullscreen','heroFavorite','quickShare','exportBtn','exportGifBtn','exportVerticalBtn','exportSlowBtn','openSelected','renameSelected','bookmarkClipBtn','highlightsBtn','deleteSelected','deleteForever','copyImage','copyLink','cloudUploadBtn','shareDiscordBtn','shareCopyBtn','shareZipBtn','saveLabelBtn'])$(id).disabled=!c;paintCloudLink();
  if(still)for(const id of ['heroPlay','heroFullscreen','quickShare','exportBtn','exportGifBtn','exportVerticalBtn','exportSlowBtn','bookmarkClipBtn','highlightsBtn','shareZipBtn'])$(id).disabled=true;
  $('trimEnable').disabled=!!still;
  $('heroFavorite').classList.toggle('active',!!c&&favorites.has(c.id));const box=$('highlightList');box.replaceChildren();
  for(const marker of c?.markers||[]){const b=document.createElement('button');b.textContent=(marker.label==='Bookmark'?'⚑ ':'♪ ')+fmt(marker.seconds);b.title=marker.label||'Marker';b.onclick=()=>{const v=$('videoPreview');v.currentTime=Math.max(0,marker.seconds-2);v.play().catch(()=>{})};box.appendChild(b)}
  for(const row of document.querySelectorAll('.clip-row'))row.classList.toggle('selected',row.querySelector('.clip-info b')?.textContent===c?.name);
  for(const card of document.querySelectorAll('.recent-clip'))card.classList.toggle('selected',card.title===c?.name);
  if(!c){previewKind='';$('demoScene').style.display='block';for(const id of ['homePreview','videoPreview','selectedMiniVideo']){const v=$(id);v.pause();v.removeAttribute('src');v.load();v.classList.remove('has-source');v.style.display=''}for(const id of ['homeStill','libraryStill','selectedMiniStill'])$(id).classList.add('hidden');$('conceptCaption').classList.remove('hidden');$('miniOverlay').classList.remove('hidden');$('homeTime').textContent='00:00 / 00:00';$('heroScrub').disabled=true;syncTrim()}
}
async function selectClip(id){const c=clips.find(c=>c.id===id);if(!c)return;const isNew=selectedId!==id,still=isStill(c);selectedId=id;selectedData();if(isNew)syncTrim();
  const kind=still?'still':'video',target=$(still?'homeStill':'homePreview');
  if(!isNew&&previewKind===kind&&target.getAttribute('src'))return;
  const request=++previewRequest;
  try{const url=await window.wicked.clipUrl(id);if(!url||request!==previewRequest||selectedId!==id)return;
    for(const vid of [$('homePreview'),$('videoPreview'),$('selectedMiniVideo')]){vid.pause();if(still){vid.removeAttribute('src')}else{vid.preload='metadata';vid.src=url}vid.load();vid.classList.toggle('has-source',!still);vid.style.display=still?'none':''}
    for(const img of [$('homeStill'),$('libraryStill'),$('selectedMiniStill')]){img.classList.toggle('hidden',!still);if(still)img.src=url;else img.removeAttribute('src')}
    previewKind=kind;
    $('demoScene').style.display='none';$('conceptCaption').classList.add('hidden');$('miniOverlay').classList.add('hidden');$('heroScrub').disabled=still;
    $('heroPlay').innerHTML=icon('play');$('homeTime').textContent=still?stillExt(c)+' • still image':`00:00 / ${clock(c.duration)}`;
  }catch(e){showToast(still?'Screenshot preview unavailable':'Video preview unavailable',msg(e))}}
function toggleFavorite(){if(!selectedId)return;if(favorites.has(selectedId))favorites.delete(selectedId);else favorites.add(selectedId);persistFavorites();selectedData();renderFavorites();showToast(favorites.has(selectedId)?'Added to favorites':'Removed from favorites',titleOf(clips.find(c=>c.id===selectedId)))}
async function renameClip(){if(!selectedId)return;const c=clips.find(x=>x.id===selectedId);if(!c)return;const bare=c.name.replace(/\.[^.]+$/,'');const name=prompt('Rename this clip (the file extension is kept):',bare);if(name===null)return;
  try{const result=await window.wicked.renameClip(selectedId,name);showToast('Clip renamed',result.name);
    // The file on disk now has a new URL. Drop the cached preview before reselecting,
    // otherwise selectClip() sees the same id/kind/src and keeps playing the old path.
    previewRequest++;previewKind='';for(const id of ['homePreview','videoPreview','selectedMiniVideo']){const v=$(id);v.pause();v.removeAttribute('src');v.load()}
    for(const id of ['homeStill','libraryStill','selectedMiniStill'])$(id).removeAttribute('src');
    await refreshLibrary();await selectClip(selectedId)}catch(e){showToast('Rename failed',msg(e))}}
const trimTime=t=>{const v=Math.round(Math.max(0,t)*10)/10,m=Math.floor(v/60),s=v-m*60;return `${m}:${s.toFixed(1).padStart(4,'0')}`};
function trimClip(){return clips.find(c=>c.id===selectedId)}
function trimTotal(){return Number(trimClip()?.duration)||0}
function paintTrim(){const total=trimTotal(),clip=trimClip(),ok=total>=1,on=$('trimEnable').checked;let a=Number($('trimStart').value),b=Number($('trimEnd').value);if(!Number.isFinite(a))a=0;if(!Number.isFinite(b))b=total;if(ok){a=Math.max(0,Math.min(a,total));b=Math.max(0,Math.min(b,total));if(b-a<.5){b=Math.min(total,a+.5);if(b-a<.5)a=Math.max(0,b-.5)}}$('trimStart').value=String(a);$('trimEnd').value=String(b);const pct=total>0?100/total:0;$('trimFill').style.left=(a*pct)+'%';$('trimFill').style.width=(Math.max(0,b-a)*pct)+'%';$('trimStartLabel').textContent=trimTime(a);$('trimEndLabel').textContent=trimTime(b);$('trimSlide').classList.toggle('off',!on||!ok);$('trimSummary').classList.toggle('bad',!clip||!ok);$('trimSummary').textContent=!clip?'Select a clip to trim.':!ok?'This clip is too short to trim.':on?`Trimmed to ${trimTime(b-a)} · ${trimTime(a)} → ${trimTime(b)}`:`Full clip (${trimTime(total)}) · drag the handles to trim`}
function syncTrim(){const total=trimTotal(),max=String(total>=1?+total.toFixed(2):1);for(const id of['trimStart','trimEnd']){$(id).max=max;$(id).disabled=!(total>=1)}$('trimEnable').checked=false;$('trimStart').value='0';$('trimEnd').value=String(total>=1?+total.toFixed(2):0);paintTrim()}
function readTrim(){if(!$('trimEnable').checked)return null;const c=trimClip();if(!c)throw Error('Select a clip first.');const total=Number(c.duration)||0;if(total<1)throw Error('This clip is too short to trim.');const start=Number($('trimStart').value),end=Number($('trimEnd').value);if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>total+.05||end-start<.5)throw Error('Drag the handles to a range of at least 0.5 seconds.');return {start:Math.max(0,start),end:Math.min(total,end)}}
const UPDATE_LABELS={dev:'CHECK FOR UPDATES',unconfigured:'CHECK FOR UPDATES',idle:'CHECK FOR UPDATES',checking:'CHECKING…',current:'UP TO DATE',available:'UPDATE AVAILABLE',downloading:'DOWNLOADING',ready:'RESTART TO UPDATE',empty:'NO UPDATE YET',error:'CHECK FAILED'};
let updateSnapshot={state:'idle'};
function updateStatusText(u){
  if(u.message)return u.message;
  const cur=u.currentVersion||state?.version||'';
  switch(u.state){
    case 'dev':return 'Updates work in the installed app. This development build cannot update itself.';
    case 'unconfigured':return 'This build has no update feed configured, so it cannot check for updates.';
    case 'checking':return 'Checking for updates…';
    case 'current':return `You are up to date${cur?` (v${cur})`:''}.`;
    case 'available':return `Wicked Clips v${u.version} is available. Click Update now to download it here in the app.`;
    case 'downloading':return `Downloading Wicked Clips v${u.version||''}… ${u.percent||0}%`;
    case 'ready':return `Wicked Clips v${u.version} is downloaded. Click Restart & install to finish — your clips and settings are kept.`;
    case 'empty':return u.error||'No update has been published yet.';
    case 'error':return u.error||'Update check failed. Try again later.';
    default:return cur?`You are running v${cur}. Click Check for updates any time.`:'Click Check for updates any time.';
  }
}
function dismissedUpdateVersion(){try{return localStorage.getItem('wicked-update-dismissed')||''}catch{return ''}}
function paintUpdate(status){
  if(status)updateSnapshot=status;
  const u=updateSnapshot,st=u.state||'idle',btn=$('updateBtn');
  $('updateLabel').textContent=st==='downloading'?`DOWNLOADING ${u.percent||0}%`:(UPDATE_LABELS[st]||'CHECK FOR UPDATES');
  btn.disabled=st==='checking'||st==='downloading';
  btn.classList.toggle('has-update',st==='available'||st==='ready');
  btn.title=updateStatusText(u);
  const pill=$('updatePill');
  if(pill){const cur=u.currentVersion||state?.version||'';
    $('updatePillLabel').textContent=st==='current'?`UP TO DATE${cur?' v'+cur:''}`:st==='available'?`UPDATE v${u.version} — CLICK TO GET IT`:st==='downloading'?`DOWNLOADING ${u.percent||0}%`:st==='ready'?'RESTART TO INSTALL':st==='checking'?'CHECKING…':'CHECK FOR UPDATES';
    pill.disabled=st==='checking'||st==='downloading';
    pill.classList.toggle('has-update',st==='available'||st==='ready');
    pill.title=updateStatusText(u)}
  const line=$('updateStatusLine');if(line)line.textContent=updateStatusText(u);
  const checkBtn=$('checkUpdatesBtn');
  if(checkBtn){checkBtn.disabled=st==='checking'||st==='downloading';
    checkBtn.textContent=st==='available'?`Update now to v${u.version}`:st==='ready'?'Restart & install':st==='downloading'?`Downloading… ${u.percent||0}%`:st==='checking'?'Checking…':'Check for updates'}
  const banner=$('updateBanner');
  if(banner){
    const show=(st==='available'||st==='ready')&&dismissedUpdateVersion()!==String(u.version||'');
    banner.classList.toggle('hidden',!show);
    if(show){$('updateBannerTitle').textContent=st==='ready'?`Wicked Clips v${u.version} is ready to install`:`Update available: Wicked Clips v${u.version}`;
      $('updateBannerBody').textContent=u.message||(st==='ready'?'Restart to finish updating. Your clips, settings and hotkeys are kept.':'Download it right here in the app — no repos or links. Nothing installs until you click.');
      $('updateBannerAction').textContent=st==='ready'?'Restart & install':'Update now'}
  }
}
async function updateAction(){
  const st=updateSnapshot.state;
  try{
    if(st==='ready'){await window.wicked.installUpdate();return}
    if(st==='available'){paintUpdate(await window.wicked.downloadUpdate());return}
    const status=await window.wicked.checkUpdates();paintUpdate(status);
    if(status.state==='current')showToast('Wicked Clips is up to date',updateStatusText(status));
    else if(status.state==='available')showToast('Update available',updateStatusText(status));
    else if(status.state==='dev'||status.state==='unconfigured')showToast('Updates need the installed app',updateStatusText(status));
    else if(status.state==='empty')showToast('No update yet',updateStatusText(status));
    else if(status.state==='error')showToast('Update check failed',updateStatusText(status));
  }catch(e){showToast('Update problem',msg(e))}
}
const FORMAT_LABELS={mp4:'Discord MP4',gif:'Animated GIF',vertical:'9:16 vertical video'};

let cloudBusy=false;
function paintCloudLink(){
  const c=clips.find(x=>x.id===selectedId);
  const row=$('cloudLinkRow'),input=$('cloudLink');
  if(!row||!input)return;
  const url=c?.cloudUrl||'';
  row.classList.toggle('hidden',!url);input.value=url;
}
async function cloudUpload(){
  if(!selectedId){showToast('No clip selected','Save or pick a clip first.');return}
  if(cloudBusy)return;
  if(!state?.settings?.cloudUpload){showToast('Cloud sharing is off','Turn on Settings → Cloud Sharing first. Nothing ever uploads by itself — only when you click Upload.');switchTab('settings');return}
  cloudBusy=true;$('cloudUploadBtn').disabled=true;$('cloudCancelBtn').classList.remove('hidden');
  showExportProgress('Uploading to cloud… 0%',0);
  try{
    const r=await window.wicked.cloudUpload(selectedId,$('cloudFormat').value);
    await refreshLibrary();await selectClip(r.id);paintCloudLink();
    try{await window.wicked.copyText(r.url)}catch{}
    showToast('Cloud link ready — copied',r.url+' • Anyone with this link can view the clip.');
  }catch(e){showToast('Cloud upload failed',msg(e))}
  finally{cloudBusy=false;$('cloudUploadBtn').disabled=false;$('cloudCancelBtn').classList.add('hidden');$('exportProgress').classList.add('hidden')}
}
$('cloudUploadBtn').onclick=cloudUpload;$('cloudCancelBtn').onclick=async()=>{try{await window.wicked.cancelCloudUpload()}catch{}};$('cloudCopyBtn').onclick=async()=>{const v=$('cloudLink').value;if(!v)return;try{await window.wicked.copyText(v);showToast('Cloud link copied',v)}catch(e){showToast('Copy failed',msg(e))}};

let shareBusy=false;
function paintShareStatus(text){const el=$('shareStatus');if(el)el.textContent=text}
let mixPainted=false;
function paintMixFromSettings(s){if(mixPainted||!s?.settings)return;mixPainted=true;
  if($('gameVolume'))$('gameVolume').value=String(s.settings.gameVolume??100);
  if($('micVolume'))$('micVolume').value=String(s.settings.micVolume??100);
  if($('gameMuted'))$('gameMuted').checked=!!s.settings.gameMuted;
  if($('micMuted'))$('micMuted').checked=!!s.settings.micMuted;
  paintMix()}
function currentMix(){return {gameVolume:Number($('gameVolume')?.value??100),micVolume:Number($('micVolume')?.value??100),gameMuted:!!$('gameMuted')?.checked,micMuted:!!$('micMuted')?.checked}}
function paintMix(){const m=currentMix();if($('gameVolumeLabel'))$('gameVolumeLabel').textContent=m.gameMuted?'Muted':m.gameVolume+'%';if($('micVolumeLabel'))$('micVolumeLabel').textContent=m.micMuted?'Muted':m.micVolume+'%'}
for(const id of ['gameVolume','micVolume','gameMuted','micMuted']){const el=$(id);if(el)el.addEventListener('change',()=>{paintMix();window.wicked.settings(currentMix()).catch(()=>{})})}
async function shareDiscord(){if(!selectedId||shareBusy)return;shareBusy=true;$('shareDiscordBtn').disabled=true;showExportProgress('Compressing for Discord…',0);paintShareStatus(isStill(clips.find(x=>x.id===selectedId))?'Preparing a Discord-ready screenshot (under 20 MB)…':'Compressing a Discord-ready copy (under 20 MB)…');
  try{const c=await window.wicked.shareDiscord(selectedId,$('shareCaption').value,currentMix());await refreshLibrary();await selectClip(c.id);let copied='';try{const r=await window.wicked.copyClipFile(c.id);copied=r.mode==='file'?' File copied — paste it into Discord.':' File path copied.'}catch{}
    paintShareStatus((c.shareLabel||'Discord-ready file is ready')+'.'+copied+' Or use Show File to drag it in.');
    showToast('Discord-ready file ready',(c.shareLabel||'')+copied)}
  catch(e){paintShareStatus('Discord share failed: '+msg(e));showToast('Discord share failed',msg(e))}
  finally{shareBusy=false;$('shareDiscordBtn').disabled=false;$('exportProgress').classList.add('hidden')}}
async function shareCopy(){if(!selectedId)return;try{const r=await window.wicked.copyClipFile(selectedId);paintShareStatus(r.mode==='file'?'Original clip file copied — paste it where you want to send it.':'Clip file path copied — use Show File to drag the original in.');showToast(r.mode==='file'?'Clip file copied':'Clip path copied',r.name+' • '+human(r.size))}catch(e){showToast('Copy failed',msg(e))}}
$('shareDiscordBtn').onclick=shareDiscord;$('shareCopyBtn').onclick=shareCopy;
async function shareZip(){if(!selectedId||shareBusy)return;shareBusy=true;$('shareZipBtn').disabled=true;paintShareStatus('Zipping the exact original and splitting into Discord-sized parts…');
  try{const r=await window.wicked.shareZip(selectedId);paintShareStatus(r.parts.length>1?('Full quality ZIP ready: '+r.parts.length+' parts ('+r.parts.map(x=>human(x.size)).join(' + ')+'), each fits Discord free. Send EVERY part plus the HOW-TO-REJOIN note. Files are in your clips Share folder.'):('Full quality ZIP ready: '+human(r.totalBytes)+', exact original, fits Discord free.'));
    showToast('Full quality ZIP ready',r.parts.length+' file(s) in the Share folder');try{await window.wicked.openFolder()}catch{}}
  catch(e){paintShareStatus('ZIP failed: '+msg(e));showToast('ZIP failed',msg(e))}
  finally{shareBusy=false;$('shareZipBtn').disabled=false}}
$('shareZipBtn').onclick=shareZip;
$('saveLabelBtn').onclick=async()=>{if(!selectedId)return;try{const r=await window.wicked.setClipLabel(selectedId,$('clipLabel').value,$('clipTags').value);$('clipLabel').dataset.clipId='';await refreshLibrary();showToast('Label saved',(r.label||'No label')+(r.tags.length?' • #'+r.tags.join(' #'):''))}catch(e){showToast('Label failed',msg(e))}};

$('cancelExportBtn').onclick=async()=>{try{const killed=await window.wicked.cancelExport();showToast(killed?'Export cancelled':'Nothing to cancel',killed?'Your original clip is untouched.':'No export is running right now.')}catch(e){showToast('Cancel failed',msg(e))}};
async function exportClip(format='mp4'){if(!selectedId||exportBusy){if(!selectedId)showToast('No clip selected','Save a replay first.');return}
  if(isStill(clips.find(c=>c.id===selectedId))){showToast('Already a PNG','Screenshots are copied and saved directly — there is nothing to video-export.');return}
  let trim=null;try{trim=readTrim()}catch(e){showToast('Trim range problem',msg(e));return}
  const label=format==='slowmo'?('Slow-mo '+Math.round(Number($('slowSpeed').value)*100)+'%'):(FORMAT_LABELS[format]||format);
  exportBusy=true;for(const id of ['exportBtn','exportGifBtn','exportVerticalBtn','exportSlowBtn'])$(id).disabled=true;showExportProgress('Preparing '+label+' export…',0);
  try{const c=await window.wicked.exportClip(selectedId,Number($('discordSize').value),trim,{format,accurate:$('accurateTrim').checked,mix:currentMix(),speed:Number($('slowSpeed').value),pitchCorrect:$('slowPitch').checked});showToast(label+' is ready',`${human(c.size)} • ${fmt(c.duration)} · original preserved`);await refreshLibrary();await selectClip(c.id)}
  catch(e){showToast(label+' export failed',msg(e))}finally{exportBusy=false;for(const id of ['exportBtn','exportGifBtn','exportVerticalBtn','exportSlowBtn'])$(id).disabled=false}}
function keyFromEvent(e){if(['Control','Shift','Alt','Meta'].includes(e.key))return null;let key=e.key;const map={' ':'Space','ArrowUp':'Up','ArrowDown':'Down','ArrowLeft':'Left','ArrowRight':'Right','Escape':'Esc','/':'Slash','\\':'Backslash','.':'Period',',':'Comma','-':'Minus','=':'Plus',';':'Semicolon','\'':'Quote'};key=map[key]||key;if(/^F\d{1,2}$/.test(e.code))key=e.code;if(key.length===1)key=key.toUpperCase();const mods=[];if(e.ctrlKey)mods.push('Control');if(e.altKey)mods.push('Alt');if(e.shiftKey)mods.push('Shift');if(e.metaKey)mods.push('Super');return [...mods,key].join('+')}
for(const input of document.querySelectorAll('.hotkey-input')){
  input.addEventListener('focus',()=>{input.classList.add('listening');input.value='PRESS ANY KEY OR KEY COMBINATION…'});
  input.addEventListener('blur',()=>{input.classList.remove('listening');if(state)input.value=keyLabel(state.settings[input.id])});
  input.addEventListener('keydown',async e=>{e.preventDefault();e.stopPropagation();if(e.key==='Escape'){input.blur();return}const key=keyFromEvent(e);if(!key)return;if(!key.includes('+')&&!/^F(?:[1-9]|1\d|2[0-4])$/.test(key)){showToast('Add a modifier','Use Ctrl, Alt, Shift or Win with that key — a bare key would hijack typing everywhere.');return}try{updateState(await window.wicked.settings({[input.id]:key}));input.blur();showToast('Shortcut changed',keyLabel(key))}catch(error){showToast('Hotkey registration failed',msg(error))}})
}
async function saveSettings(){if(savingSettings)return;savingSettings=true;paintSaveSettings();try{const changes={audioDeviceId:$('settingsAudioDevice').value,resolution:$('settingsResolution').value,fps:Number($('settingsFps').value),quality:$('settingsQuality').value,audioMode:$('settingsAudio').value,discordMB:Number($('settingsMB').value),maxClips:Number($('settingsMaxClips').value),shotMode:$('settingsShotMode').value,shotDelay:Number($('settingsShotDelay').value),shotCopy:$('shotCopy').checked,shotFormat:$('settingsShotFormat').value,shotJpgQuality:Number($('settingsShotQuality').value),shotLabel:$('settingsShotLabel').value,shotCursor:$('shotCursor').checked,shotMagnifier:$('shotMagnifier').checked,separateAudioTracks:$('separateAudioTracks').checked,notifications:$('notifications').checked,toastOverlay:$('toastOverlay').checked,soundAlerts:$('soundAlerts').checked,launchAtLogin:$('launchAtLogin').checked,startCaptureOnOpen:$('autoStart').checked,gameMode:$('gameModeToggle').checked,lowResource:$('lowResource').checked,storageCapGB:Number($('settingsStorageCap').value),clipNamePrefix:$('settingsClipPrefix').value,micNoiseSuppression:$('micNoiseSuppression').checked,bookmarkSavesClip:$('bookmarkSavesClip').checked,autoUpdateCheck:$('autoUpdateCheck').checked,cloudUpload:$('cloudUpload').checked};const saved=await window.wicked.reconfigure(changes);dirtySettings.clear();updateState(saved);$('discordSize').value=String(state.settings.discordMB);showToast('Preferences saved','Capture changes applied.')}catch(e){showToast('Settings could not be saved — your edits are still here',msg(e))}finally{savingSettings=false;paintSaveSettings()}}
// All dashboard controls trigger real recorder, clip-library, side-panel or settings actions.
for(const nav of document.querySelectorAll('.nav'))nav.addEventListener('click',()=>switchTab(nav.dataset.tab));
$('dismissToast').onclick=()=>$('toast').classList.add('invisible');
$('bufferBtn').onclick=toggle;$('saveBtn').onclick=save;$('saveStopBtn').onclick=async()=>{await save();try{await window.wicked.toggleCapture();showToast('Capture stopped','Your clip is saving in the background and will appear in Recent Clips.')}catch(e){showToast('Recorder control failed',msg(e))}};
const showSide=()=>window.wicked.side().catch(e=>showToast('Side panel failed',msg(e)));
$('openSide').onclick=showSide;$('openSide2').onclick=showSide;
$('screenshotBtn').onclick=e=>{e.stopPropagation();const menu=$('shotMenu');const open=menu.classList.toggle('hidden')===false;$('screenshotBtn').setAttribute('aria-expanded',String(open));const last=$('shotMenuLast');if(last)last.disabled=!state?.settings?.shotLastRegion};
document.addEventListener('click',e=>{if(!e.target.closest?.('.shot-menu-wrap')){$('shotMenu')?.classList.add('hidden');$('screenshotBtn')?.setAttribute('aria-expanded','false')}});
for(const btn of document.querySelectorAll('#shotMenu [data-shot]'))btn.onclick=async()=>{$('shotMenu').classList.add('hidden');try{const r=await window.wicked.screenshotQuick(btn.dataset.shot);if(r?.blocked)showToast('Screenshot','The screenshot tool is already open.');else if(!r?.opened)showToast('Screenshot saved','Full screen saved'+(r?.copied?' and copied — paste it anywhere.':'.'))}catch(e){showToast('Screenshot failed',msg(e))}};
$('quickLibrary').onclick=()=>switchTab('library');$('viewAllClips').onclick=()=>switchTab('library');$('openLibraryFromDetails').onclick=()=>switchTab('library');
$('jumpHotkeys').onclick=()=>switchTab('hotkeys');$('jumpQuality').onclick=()=>switchTab('settings');$('openMainSettings').onclick=()=>switchTab('settings');
$('exportQuick').onclick=()=>{switchTab('library');if(selectedId)exportClip();else showToast('Nothing to export','Capture a clip to make a Discord MP4.')};
$('quickShare').onclick=()=>{switchTab('library');paintShareStatus('Share this clip: Discord-ready file, share link, or copy the original.')};$('heroFavorite').onclick=toggleFavorite;
$('collapseInfo').onclick=()=>$('captureInfoPanel').classList.toggle('collapsed');
$('openDuration').onclick=()=>{$('replayRange').scrollIntoView({block:'nearest',behavior:'smooth'});$('replayRange').focus()};
$('heroPlay').onclick=async()=>{const vid=$('homePreview');if(!selectedId)return;try{if(vid.paused)await vid.play();else vid.pause()}catch(e){showToast('Playback error',msg(e))}};
$('heroFullscreen').onclick=async()=>{if(!selectedId)return;try{await $('homePreview').requestFullscreen()}catch(e){showToast('Cannot enter full screen',msg(e))}};
$('homePreview').addEventListener('play',()=>$('heroPlay').innerHTML=icon('pause'));
$('homePreview').addEventListener('pause',()=>$('heroPlay').innerHTML=icon('play'));
$('homePreview').addEventListener('loadedmetadata',()=>{const v=$('homePreview');$('heroScrub').max=v.duration||1;$('homeTime').textContent=`${clock(v.currentTime)} / ${clock(v.duration)}`});
$('homePreview').addEventListener('timeupdate',()=>{const v=$('homePreview');if(document.activeElement!==$('heroScrub'))$('heroScrub').value=v.currentTime;$('homeTime').textContent=`${clock(v.currentTime)} / ${clock(v.duration)}`});
$('homePreview').addEventListener('ended',()=>$('heroPlay').innerHTML=icon('play'));
$('heroScrub').addEventListener('input',e=>{$('homePreview').currentTime=Number(e.target.value)});
$('gameMode').onclick=()=>sourceMode('game');$('desktopMode').onclick=()=>sourceMode('desktop');$('refreshSources').onclick=refreshSources;
$('captureSource').onchange=async ev=>{const selected=ev.target.selectedOptions[0];try{updateState(await window.wicked.reconfigure({captureSourceId:ev.target.value,captureSourceName:selected.text}))}catch(e){showToast('Source selection failed',msg(e))}};
for(const b of $('durationButtons').querySelectorAll('button'))b.onclick=()=>duration(b.dataset.seconds);
$('replayRange').addEventListener('input',e=>{const seconds=Number(e.target.value);$('durationDisplay').textContent=fmt(seconds);$('rangeLabel').textContent='Last '+fmt(seconds)+' selected';$('durationNote').textContent='Release the slider to set your next clip duration.'});
$('replayRange').addEventListener('change',e=>duration(e.target.value));
for(const id of SETTINGS_FIELD_IDS){const el=$(id);if(el){el.addEventListener('change',()=>{dirtySettings.add(id);paintSaveSettings()});el.addEventListener('input',()=>{dirtySettings.add(id);paintSaveSettings()})}}paintSaveSettings();$('saveSettings').onclick=saveSettings;$('chooseFolder').onclick=async()=>{try{const p=await window.wicked.chooseFolder();if(p){updateState(await window.wicked.settings({output:p}));showToast('Save folder changed',p)}}catch(e){showToast('Could not change save folder',msg(e))}};
const openFolder=()=>window.wicked.openFolder().catch(e=>showToast('Could not open clip folder',msg(e)));
$('openFolder').onclick=openFolder;$('exportBtn').onclick=()=>exportClip('mp4');$('exportGifBtn').onclick=()=>exportClip('gif');$('exportVerticalBtn').onclick=()=>exportClip('vertical');$('batchExportBtn').onclick=batchExport;const mBtn=$('montageBtn');if(mBtn)mBtn.onclick=createMontage;const sBtn=$('exportSlowBtn');if(sBtn)sBtn.onclick=()=>exportClip('slowmo');const bt=$('batchTrashBtn');if(bt)bt.onclick=batchTrash;const bc=$('batchClearBtn');if(bc)bc.onclick=clearBatchSelection;$('selectAllClips').onchange=e=>{for(const c of visibleClips()){if(e.target.checked)batchSelected.add(c.id);else batchSelected.delete(c.id)}renderLibrary()};$('clipSearch').addEventListener('input',e=>{libraryQuery=e.target.value;renderLibrary()});$('clipSort').addEventListener('change',e=>{librarySort=e.target.value;renderLibrary()});const ct=$('clipType');if(ct)ct.addEventListener('change',e=>{libraryType=e.target.value||'all';renderLibrary()});$('trimEnable').onchange=paintTrim;$('trimStart').oninput=()=>{$('trimEnable').checked=true;paintTrim()};$('trimEnd').oninput=()=>{$('trimEnable').checked=true;paintTrim()};$('updateBtn').onclick=updateAction;$('updatePill').onclick=updateAction;const cub=$('checkUpdatesBtn');if(cub)cub.onclick=updateAction;const uba=$('updateBannerAction');if(uba)uba.onclick=updateAction;const ubl=$('updateBannerLater');if(ubl)ubl.onclick=()=>{try{localStorage.setItem('wicked-update-dismissed',String(updateSnapshot.version||''))}catch{}$('updateBanner').classList.add('hidden');showToast('Update postponed','It will be waiting in Settings → Updates whenever you are ready.')};window.wicked.on('update',paintUpdate);window.wicked.updateStatus().then(paintUpdate).catch(()=>{});
async function paintDownloads(force=false){
  const line=$('downloadStatsLine'),box=$('downloadVersions'),btn=$('downloadRefresh');
  if(!line||!box)return;
  if(btn)btn.disabled=true;
  try{
    const r=await window.wicked.downloadStats(force);
    if(!r?.ok){line.textContent=r?.error||'Download counts could not load.';box.replaceChildren();return}
    const latest=r.latest?` · latest v${r.latest.version}: ${r.latest.downloads}`:'';
    const when=r.fetchedAt?` · updated ${new Date(r.fetchedAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}${r.cached?' (cached)':''}`:'';
    line.textContent=`${r.total} installer downloads across all versions${latest}${when}${r.staleError?' · refresh failed, showing last known counts':''}`;
    box.replaceChildren(...(r.versions||[]).slice(0,8).map(v=>{
      const row=document.createElement('div');row.className='download-row';
      const name=document.createElement('span');name.textContent='v'+v.version+(v.prerelease?' (pre-release)':'');
      const count=document.createElement('b');count.textContent=String(v.downloads);
      row.append(name,count);return row;
    }));
  }catch(e){line.textContent='Download counts could not load: '+msg(e)}
  finally{if(btn)btn.disabled=false}
}
const drb=$('downloadRefresh');if(drb)drb.onclick=()=>paintDownloads(true);
paintDownloads().catch(()=>{});$('joinDiscord').onclick=()=>window.wicked.openUrl('https://discord.gg/YwNQdu5pyh').catch(e=>showToast('Could not open Discord',msg(e)));
for(const b of $('qualityPresets').querySelectorAll('button'))b.onclick=()=>applyPreset(b.dataset.preset);
$('copyDiagnostics').onclick=copyDiagnostics;$('runDiagTest').onclick=runDiagTest;
  const du=$('diagOpenUserData'); if(du) du.onclick=()=>window.wicked.openUserData().catch(e=>showToast('Could not open app data',msg(e)));
$('diagOpenFolder').onclick=openFolder;$('diagDiscord').onclick=()=>window.wicked.openUrl('https://discord.gg/YwNQdu5pyh').catch(e=>showToast('Could not open Discord',msg(e)));
window.wicked.on('health',renderHealth);
$('openSelected').onclick=()=>selectedId&&window.wicked.showClip(selectedId);$('renameSelected').onclick=renameClip;
$('bookmarkClipBtn').onclick=async()=>{if(!selectedId)return;try{const t=Number($('videoPreview').currentTime)||0;await window.wicked.bookmarkClip(selectedId,t);showToast('Bookmark added',`Marker dropped at ${fmt(t)} on this clip.`);await refreshLibrary()}catch(e){showToast('Bookmark failed',msg(e))}};
$('highlightsBtn').onclick=async()=>{if(!selectedId)return;try{showToast('Analyzing audio','Scanning your saved clip for possible loud moments.');const marks=await window.wicked.highlights(selectedId);showToast('Highlight scan complete',`${marks.length} possible moments marked.`);await refreshLibrary()}catch(e){showToast('Highlight scan failed',msg(e))}};
$('deleteSelected').onclick=async()=>{if(!selectedId)return;try{await window.wicked.trashClip(selectedId);favorites.delete(selectedId);persistFavorites();selectedId=null;previewRequest++;$('demoScene').style.display='block';showToast('Moved to Recently Deleted','You can restore this clip from the Trash tab.');await refreshLibrary();await refreshTrash()}catch(e){showToast('Could not move clip to trash',msg(e))}};
$('deleteForever').onclick=async()=>{if(!selectedId)return;try{if(!await window.wicked.deleteClip(selectedId))return;favorites.delete(selectedId);persistFavorites();selectedId=null;previewRequest++;$('demoScene').style.display='block';showToast('Deleted permanently','The clip file was removed from disk.');await refreshLibrary();await refreshTrash()}catch(e){showToast('Could not delete clip',msg(e))}};
$('copyImage').onclick=copyClipImage;$('copyLink').onclick=copyClipLink;
$('emptyTrash').onclick=async()=>{if(!confirm('Permanently delete everything in Recently Deleted? This cannot be undone.'))return;try{await window.wicked.trashEmpty();showToast('Trash emptied','Those clip files were permanently removed.');await refreshTrash();await refreshStorage()}catch(e){showToast('Could not empty trash',msg(e))}};
$('refreshStorage').onclick=refreshStorage;$('micTestBtn').onclick=testMic;
for(const [id,action]of [['minimize','minimize'],['maximize','maximize'],['hide','hide']])$(id).onclick=()=>window.wicked.window(action);
window.wicked.on('state',updateState);window.wicked.on('notice',x=>{if(!x.quiet)showToast(x.title,x.body)});window.wicked.on('library',x=>{const known=new Set(clips.map(c=>c.id));const fresh=(x||[]).find(c=>!known.has(c.id));clips=x;if(fresh)selectedId=fresh.id;renderLibrary();if(fresh){selectClip(fresh.id);showToast('Clip saved',fresh.name+' is in Recent Clips — click it to play.')}});window.wicked.on('trash',x=>{trashItems=Array.isArray(x)?x:[];renderTrash();refreshStorage()});window.wicked.on('show-tab',switchTab);
let progressHideTimer=null;window.wicked.on('progress',x=>{clearTimeout(progressHideTimer);$('exportProgress').classList.remove('hidden');$('progressLabel').textContent=x.label;$('progressBar').style.width=(x.value||0)+'%';if((x.value||0)>=100)progressHideTimer=setTimeout(()=>$('exportProgress').classList.add('hidden'),2500)});
(async()=>{try{updateState(await window.wicked.state());$('discordSize').value=String(state.settings.discordMB);$('settingsMaxClips').value=String(state.settings.maxClips??50);await refreshSources();await refreshAudioDevices();await refreshLibrary();await refreshTrash();}catch(e){showToast('Wicked Clips startup problem',msg(e))}})();
