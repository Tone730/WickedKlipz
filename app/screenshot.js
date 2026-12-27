'use strict';
// The selector never sees a live desktop stream: main.js freezes one frame before this
// window exists, so the overlay cannot appear in its own capture. Every control below
// is local to this window; the only global hook is the user-approved hotkey in main.js.
const $=id=>document.getElementById(id);
const msg=e=>e instanceof Error?e.message:String(e);
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const SWATCHES=['#ff4058','#ffd23f','#3fe08c','#3fa9ff','#ffffff','#101014'];

let frame=null,image=null,drag=null,resizing=null,moving=null,drawPointer=null,committing=false,snapping=false,pickerRequest=0;
let mode='region',tool='move',color=SWATCHES[0],strokes=[],selection=null,pending=null,defaultCopy=true;

function busy(on,text){if(text)$('busy').textContent=text;$('busy').classList.toggle('hidden',!on)}
function viewport(){const r=$('frame').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height}}
function toSourceRect(box){
  const v=viewport(),sx=frame.width/Math.max(1,v.width),sy=frame.height/Math.max(1,v.height);
  const x=clamp(Math.round((box.left-v.left)*sx),0,frame.width-1);
  const y=clamp(Math.round((box.top-v.top)*sy),0,frame.height-1);
  return {x,y,width:clamp(Math.round(box.width*sx),1,frame.width-x),height:clamp(Math.round(box.height*sy),1,frame.height-y)};
}
function showGuide(){
  const g=$('guide');g.classList.remove('hidden');
  g.innerHTML=mode==='full'?'Press <b>Enter</b> to capture the whole screen, or drag for a custom region.'
    :mode==='window'?'Pick a window from the list, or switch back to <b>Region</b>.'
    :'Drag over the frozen frame, choose <b>Full</b> or <b>Window</b>. <b>Esc</b> cancels.';
}
function updateModeButtons(){
  for(const [id,m] of [['modeRegion','region'],['fullBtn','full'],['modeWindow','window']])$(id).classList.toggle('active',m===mode);
}
function buildSwatches(){
  const box=$('swatches');box.innerHTML='';
  for(const c of SWATCHES){
    const b=document.createElement('button');b.type='button';b.className='swatch'+(c===color?' active':'');
    b.style.background=c;b.title=c;b.dataset.color=c;
    b.onclick=()=>{color=c;[...box.children].forEach(x=>x.classList.toggle('active',x===b));if(tool==='erase')setTool('pen')};
    box.appendChild(b);
  }
}
function applySelection(box){
  selection=box;
  const sel=$('selection'),can=$('annotCanvas'),tag=$('sizeTag');
  if(!box){sel.classList.add('hidden');can.classList.add('hidden');tag.classList.add('hidden');can.style.pointerEvents='none';strokes=[];renderStrokes();return}
  sel.classList.remove('hidden');
  Object.assign(sel.style,{left:box.left+'px',top:box.top+'px',width:box.width+'px',height:box.height+'px'});
  can.classList.remove('hidden');can.width=Math.max(1,Math.round(box.width));can.height=Math.max(1,Math.round(box.height));
  can.style.left=box.left+'px';can.style.top=box.top+'px';can.style.width=box.width+'px';can.style.height=box.height+'px';
  can.style.pointerEvents='auto';
  tag.classList.remove('hidden');
  if(pending&&pending.source!=='window'){const src=toSourceRect(box);tag.textContent=`${src.width} × ${src.height}`}else tag.textContent='';
  tag.style.left=box.left+'px';tag.style.top=Math.max(0,box.top-27)+'px';
  renderStrokes();
}
function renderStrokes(){
  const can=$('annotCanvas');if(!can.width||!can.height)return;
  const ctx=can.getContext('2d');ctx.clearRect(0,0,can.width,can.height);ctx.lineCap='round';ctx.lineJoin='round';
  for(const s of strokes){
    if(!s.points.length)continue;
    ctx.save();
    ctx.globalCompositeOperation=s.tool==='erase'?'destination-out':'source-over';
    ctx.strokeStyle=s.tool==='high'?s.color+'88':s.color;
    ctx.lineWidth=s.tool==='high'?s.width*3:s.width;
    ctx.globalAlpha=s.tool==='high'?.55:1;
    ctx.beginPath();s.points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));
    if(s.points.length===1)ctx.lineTo(s.points[0].x+.1,s.points[0].y);
    ctx.stroke();ctx.restore();
  }
}
// Composite the frozen crop and any annotations into a PNG. Strokes are stored in
// selection-local coordinates and scaled into the exact source-pixel crop on export.
function buildPngDataUrl(maxWidth=0){
  if(!pending||pending.source==='window')return null;
  const r=pending.rect,box=pending.box,out=document.createElement('canvas');
  // Review thumbnails render at a few hundred px; encoding a full 4K PNG data URL
  // on every selection change was the selector's biggest CPU/memory spike.
  const scale=maxWidth&&r.width>maxWidth?maxWidth/r.width:1;
  out.width=Math.max(1,Math.round(r.width*scale));out.height=Math.max(1,Math.round(r.height*scale));
  const c=out.getContext('2d');c.drawImage(image,r.x,r.y,r.width,r.height,0,0,out.width,out.height);
  if(strokes.length){
    const layer=document.createElement('canvas');layer.width=out.width;layer.height=out.height;
    const lc=layer.getContext('2d'),kx=out.width/Math.max(1,box.width),ky=out.height/Math.max(1,box.height);
    lc.lineCap='round';lc.lineJoin='round';
    for(const s of strokes){
      if(!s.points.length)continue;
      lc.save();lc.globalCompositeOperation=s.tool==='erase'?'destination-out':'source-over';
      lc.strokeStyle=s.tool==='high'?s.color+'88':s.color;
      lc.lineWidth=(s.tool==='high'?s.width*3:s.width)*Math.min(kx,ky);
      lc.globalAlpha=s.tool==='high'?.55:1;
      lc.beginPath();s.points.forEach((p,i)=>{const x=p.x*kx,y=p.y*ky;i?lc.lineTo(x,y):lc.moveTo(x,y)});
      if(s.points.length===1)lc.lineTo(s.points[0].x*kx+.1,s.points[0].y*ky);
      lc.stroke();lc.restore();
    }
    c.drawImage(layer,0,0);
  }
  return out.toDataURL('image/png');
}
function setTool(t){
  tool=t;
  for(const [id,name] of [['toolMove','move'],['toolPen','pen'],['toolHigh','high'],['toolErase','erase']])$(id).classList.toggle('active',name===t);
  if(selection)applySelection(selection);
}
function syncPending(){
  if(!pending||pending.source==='window'||!selection)return;
  pending.box={...selection};pending.rect=toSourceRect(selection);
  pending.width=pending.rect.width;pending.height=pending.rect.height;
  $('reviewDims').textContent=`${pending.width} × ${pending.height}`;
  $('reviewThumb').src=buildPngDataUrl(480);
}
function enterReview(source,extra){
  pending={source,...extra};strokes=[];
  $('review').classList.remove('hidden');$('guide').classList.add('hidden');$('magnifier').classList.add('hidden');
  $('reviewDims').textContent=`${pending.width} × ${pending.height}`;
  $('reviewMode').textContent=source==='window'?'Window':source==='full'?'Full screen':'Region';
  const isWindow=source==='window';
  $('annotTools').classList.toggle('hidden',isWindow);$('toolSep').classList.toggle('hidden',isWindow);
  setTool('move');
  $('reviewThumb').src=isWindow?pending.dataUrl:buildPngDataUrl(480);
  if(isWindow)applySelection(null);else applySelection(pending.box);
}
function reSelect(){
  if(committing)return;
  pickerRequest++;
  pending=null;selection=null;strokes=[];
  $('review').classList.add('hidden');$('annotTools').classList.add('hidden');$('toolSep').classList.add('hidden');
  $('ocrPanel').classList.add('hidden');$('windowPicker').classList.add('hidden');
  applySelection(null);showGuide();
}
// Exit must work in every state, including a hung commit. Main owns the teardown.
function cancel(){window.wicked.cancelScreenshot()}
function doFull(){
  if(!frame)return;
  const v=viewport();
  mode='full';updateModeButtons();
  enterReview('full',{rect:{x:0,y:0,width:frame.width,height:frame.height},box:{left:v.left,top:v.top,width:v.width,height:v.height},width:frame.width,height:frame.height});
}
function setMode(m,save=true){
  mode=m;updateModeButtons();
  if(pending)reSelect();
  if(save)window.wicked.settings({shotMode:m}).catch(()=>{});
  if(m==='window'){openWindowPicker();return}
  pickerRequest++;
  $('windowPicker').classList.add('hidden');showGuide();
}
async function openWindowPicker(){
  const request=++pickerRequest;
  busy(true,'Listing windows…');
  try{
    const list=await window.wicked.screenshotWindows();
    if(request!==pickerRequest)return;
    const grid=$('wpGrid');grid.innerHTML='';
    if(!list.length)grid.innerHTML='<div style="padding:20px;color:#b9aeb4">No windows are available.</div>';
    for(const w of list){
      const b=document.createElement('button');b.type='button';b.className='wp-card';
      const img=document.createElement('img');img.src=w.dataUrl;img.alt='';
      const label=document.createElement('span');label.textContent=w.name||'Window';
      b.append(img,label);
      b.onclick=()=>{pickerRequest++;$('windowPicker').classList.add('hidden');mode='window';updateModeButtons();enterReview('window',{windowId:w.id,dataUrl:w.dataUrl,width:w.width,height:w.height})};
      grid.appendChild(b);
    }
    $('windowPicker').classList.remove('hidden');
  }catch(e){if(request===pickerRequest){$('guide').textContent='Window list failed: '+msg(e);showGuide()}}
  finally{busy(false)}
}
async function snapTimer(){
  if(committing||snapping)return;
  snapping=true;
  const delay=[0,3,5,10].includes(+$('delaySel').value)?+$('delaySel').value:0;
  window.wicked.settings({shotDelay:delay}).catch(()=>{});
  if(delay>0){
    if(pending)reSelect();
    $('countdown').classList.remove('hidden');
    for(let n=delay;n>0;n--){$('countNum').textContent=n;await new Promise(r=>setTimeout(r,1000))}
    $('countdown').classList.add('hidden');
  }
  busy(true,'Refreshing frame…');
  try{
    const fresh=await window.wicked.screenshotRecapture();
    if(!fresh?.dataUrl)throw Error('Could not refresh the frozen frame.');
    frame=fresh;image.src=fresh.dataUrl;
    // Monotonic marker: a static desktop can produce a byte-identical PNG, so callers
    // cannot rely on the data URL changing to know a recapture actually completed.
    image.dataset.recaptures=String(Number(image.dataset.recaptures||0)+1);
    if(!image.complete||!image.naturalWidth)await new Promise((res,rej)=>{image.onload=res;image.onerror=()=>rej(Error('The refreshed frame could not be displayed.'))});
    $('dims').textContent=`${frame.width} × ${frame.height}`;
    reSelect();
  }catch(e){$('guide').textContent='Could not refresh frame: '+msg(e);$('guide').classList.remove('hidden')}
  finally{snapping=false;busy(false)}
}
async function commit(copy,save){
  if(committing||!pending)return null;
  committing=true;busy(true,copy&&save?'Saving PNG…':copy?'Copying PNG…':'Saving PNG…');
  $('review').classList.add('hidden');$('magnifier').classList.add('hidden');
  try{
    let result;
    if(pending.source==='window')result=await window.wicked.commitScreenshotWindow(pending.windowId,copy,save);
    else result=await window.wicked.commitScreenshot(pending.rect,strokes.length?buildPngDataUrl():null,copy,save);
    // Reply arrived, so it is safe to destroy the sender without losing the result.
    window.wicked.cancelScreenshot();
    return result;
  }catch(e){
    committing=false;busy(false);$('review').classList.remove('hidden');
    $('guide').textContent='Screenshot failed: '+msg(e);$('guide').classList.remove('hidden');
    return null;
  }
}
function commitFor(kind){
  if(kind==='done')return commit(defaultCopy,true);
  if(kind==='copy')return commit(true,false);
  if(kind==='save')return commit(false,true);
}
async function runOcr(){
  if(committing||!pending)return;
  busy(true,'Reading text…');
  try{
    const text=await window.wicked.screenshotOcr(buildPngDataUrl()||pending.dataUrl);
    $('ocrText').placeholder='No recognizable text was found.';
    $('ocrText').value=text||'';
  }catch(e){$('ocrText').value='';$('ocrText').placeholder='Text recognition failed: '+msg(e)}
  finally{busy(false);$('ocrPanel').classList.remove('hidden')}
}
function hideMagnifier(){$('magnifier').classList.add('hidden')}
function updateMagnifier(e){
  const pickerOpen=!$('windowPicker').classList.contains('hidden');
  if(!frame||pending||pickerOpen||drag||resizing||moving||drawPointer!==null)return hideMagnifier();
  const v=viewport();
  if(e.clientX<v.left||e.clientX>v.left+v.width||e.clientY<v.top||e.clientY>v.top+v.height)return hideMagnifier();
  const sx=frame.width/Math.max(1,v.width),sy=frame.height/Math.max(1,v.height);
  const px=clamp(Math.round((e.clientX-v.left)*sx),0,frame.width-1),py=clamp(Math.round((e.clientY-v.top)*sy),0,frame.height-1);
  const c=$('magCanvas'),ctx=c.getContext('2d'),half=18;
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(image,clamp(px-half,0,frame.width-1),clamp(py-half,0,frame.height-1),half*2,half*2,0,0,c.width,c.height);
  $('magCoord').textContent=`${px}, ${py}`;
  const mag=$('magnifier');mag.classList.remove('hidden');
  mag.style.left=clamp(e.clientX+24,v.left,Math.max(v.left,v.left+v.width-150))+'px';
  mag.style.top=clamp(e.clientY-158,v.top,Math.max(v.top,v.top+v.height-176))+'px';
}
function boxFromDrag(e){
  const v=viewport();
  const left=clamp(Math.min(drag.x,e.clientX),v.left,v.left+v.width);
  const top=clamp(Math.min(drag.y,e.clientY),v.top,v.top+v.height);
  const right=clamp(Math.max(drag.x,e.clientX),v.left,v.left+v.width);
  const bottom=clamp(Math.max(drag.y,e.clientY),v.top,v.top+v.height);
  return {left,top,width:right-left,height:bottom-top};
}
function resizeBox(start,h,dx,dy){
  const v=viewport();let l=start.left,t=start.top,r=start.left+start.width,b=start.top+start.height;
  if(h.includes('w'))l=clamp(l+dx,v.left,r-8);
  if(h.includes('e'))r=clamp(r+dx,l+8,v.left+v.width);
  if(h.includes('n'))t=clamp(t+dy,v.top,b-8);
  if(h.includes('s'))b=clamp(b+dy,t+8,v.top+v.height);
  return {left:l,top:t,width:r-l,height:b-t};
}
function nudge(key,step){
  const v=viewport(),dx=key==='ArrowLeft'?-step:key==='ArrowRight'?step:0,dy=key==='ArrowUp'?-step:key==='ArrowDown'?step:0;
  applySelection({...selection,left:clamp(selection.left+dx,v.left,v.left+v.width-selection.width),top:clamp(selection.top+dy,v.top,v.top+v.height-selection.height)});
  syncPending();
}
function wire(){
  $('modeRegion').onclick=()=>setMode('region');
  $('fullBtn').onclick=()=>doFull();
  $('modeWindow').onclick=()=>setMode('window');
  for(const [id,t] of [['toolMove','move'],['toolPen','pen'],['toolHigh','high'],['toolErase','erase']])$(id).onclick=()=>setTool(t);
  $('undoBtn').onclick=()=>{if(strokes.length){strokes.pop();renderStrokes();syncPending()}};
  $('clearBtn').onclick=()=>{strokes=[];renderStrokes();syncPending()};
  $('delaySel').onchange=()=>window.wicked.settings({shotDelay:+$('delaySel').value}).catch(()=>{});
  $('timerBtn').onclick=snapTimer;
  // Direct IPC, not cancel(): the Exit button must work even during a hung commit.
  $('exitBtn').onclick=()=>window.wicked.cancelScreenshot();
  $('wpClose').onclick=()=>{pickerRequest++;$('windowPicker').classList.add('hidden');showGuide()};
  $('reviewDone').onclick=()=>commitFor('done');
  $('reviewCopy').onclick=()=>commitFor('copy');
  $('reviewSave').onclick=()=>commitFor('save');
  $('reviewText').onclick=runOcr;
  $('reviewRedo').onclick=reSelect;
  $('reviewCancel').onclick=cancel;
  $('ocrCopy').onclick=()=>window.wicked.copyText($('ocrText').value);
  $('ocrClose').onclick=()=>$('ocrPanel').classList.add('hidden');

  document.addEventListener('pointerdown',e=>{
    if(committing||e.button!==0)return;
    if(e.target.closest?.('#topBar,#review,#windowPicker,#ocrPanel,.busy,#countdown,#magnifier'))return;
    const handle=e.target.closest?.('.handle');
    if(handle&&selection){resizing={h:handle.dataset.h,x:e.clientX,y:e.clientY,start:{...selection}};e.preventDefault();return}
    if(e.target.id==='annotCanvas'&&selection){
      if(tool==='move'){moving={x:e.clientX,y:e.clientY,start:{...selection}};return}
      const r=$('annotCanvas').getBoundingClientRect();
      strokes.push({tool,color,width:tool==='high'?11:3,points:[{x:e.clientX-r.left,y:e.clientY-r.top}]});
      renderStrokes();drawPointer=e.pointerId;
      try{$('annotCanvas').setPointerCapture(e.pointerId)}catch{}
      return;
    }
    // Start a fresh region drag (also clears any prior review state).
    if(pending)reSelect();
    drag={x:e.clientX,y:e.clientY};
    applySelection({left:e.clientX,top:e.clientY,width:0,height:0});
    $('guide').classList.add('hidden');hideMagnifier();
  });
  document.addEventListener('pointermove',e=>{
    if(resizing){applySelection(resizeBox(resizing.start,resizing.h,e.clientX-resizing.x,e.clientY-resizing.y));return}
    if(moving){
      const v=viewport();
      applySelection({...moving.start,left:clamp(moving.start.left+e.clientX-moving.x,v.left,v.left+v.width-moving.start.width),top:clamp(moving.start.top+e.clientY-moving.y,v.top,v.top+v.height-moving.start.height)});
      return;
    }
    if(drawPointer===e.pointerId){
      const r=$('annotCanvas').getBoundingClientRect(),s=strokes[strokes.length-1];
      if(s){s.points.push({x:e.clientX-r.left,y:e.clientY-r.top});renderStrokes()}
      return;
    }
    if(drag){applySelection(boxFromDrag(e));return}
    updateMagnifier(e);
  });
  document.addEventListener('pointerup',e=>{
    if(drawPointer===e.pointerId){drawPointer=null;try{$('annotCanvas').releasePointerCapture(e.pointerId)}catch{}}
    if(resizing){resizing=null;syncPending()}
    if(moving){moving=null;syncPending()}
    if(drag){
      const box=boxFromDrag(e);drag=null;
      if(box.width<8||box.height<8){applySelection(null);showGuide();return}
      const r=toSourceRect(box);
      enterReview('region',{rect:r,box,width:r.width,height:r.height});
    }
  });
  document.addEventListener('pointercancel',()=>{drag=null;resizing=null;moving=null;drawPointer=null});
  document.addEventListener('keydown',e=>{
    // One Escape always exits screenshot mode. Re-select has its own button, so a
    // wedged state can never require pressing Escape twice or hunting for a control.
    if(e.key==='Escape'){e.preventDefault();cancel();return}
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(strokes.length){strokes.pop();renderStrokes();syncPending()}return}
    if(!$('ocrPanel').classList.contains('hidden'))return;
    const k=e.key.toLowerCase();
    if(k==='enter'&&pending){e.preventDefault();commitFor('done')}
    else if(k==='c'&&pending){e.preventDefault();commitFor('copy')}
    else if(k==='s'&&pending){e.preventDefault();commitFor('save')}
    else if(k==='r'){e.preventDefault();setMode('region')}
    else if(k==='f'){e.preventDefault();doFull()}
    else if(k==='w'){e.preventDefault();setMode('window')}
    else if(k==='v'&&pending)setTool('move');
    else if(k==='p'&&pending)setTool('pen');
    else if(k==='h'&&pending)setTool('high');
    else if(k==='e'&&pending)setTool('erase');
    else if(e.key.startsWith('Arrow')&&selection){e.preventDefault();nudge(e.key,e.shiftKey?10:1)}
  });
}
async function init(){
  try{
    const st=await window.wicked.state(),s=st?.settings||{};
    mode=['region','full','window'].includes(s.shotMode)?s.shotMode:'region';
    defaultCopy=s.shotCopy!==false;
    $('delaySel').value=String([0,3,5,10].includes(+s.shotDelay)?+s.shotDelay:0);
    frame=await window.wicked.screenshotFrame();
    if(!frame?.dataUrl||!frame.width||!frame.height)throw Error('The frozen frame is empty.');
    image=$('frame');image.src=frame.dataUrl;
    if(!image.complete||!image.naturalWidth)await new Promise((res,rej)=>{image.onload=res;image.onerror=()=>rej(Error('The frozen frame could not be displayed.'))});
    $('dims').textContent=`${frame.width} × ${frame.height}`;
    $('reviewDone').textContent=defaultCopy?'Copy & Save':'Save PNG';
    buildSwatches();updateModeButtons();wire();
    if(mode==='window')openWindowPicker();else showGuide();
    window.wicked.screenshotReady();
  }catch(e){
    $('guide').textContent='Screenshot unavailable: '+msg(e);
    setTimeout(()=>window.wicked.cancelScreenshot(),1400);
  }
}
init();
