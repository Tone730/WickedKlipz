'use strict';
// The selector never sees a live desktop stream: main.js freezes one frame before this
// window exists, so the overlay cannot appear in its own capture. Every control below
// is local to this window; the only global hook is the user-approved hotkey in main.js.
const $=id=>document.getElementById(id);
const msg=e=>e instanceof Error?e.message:String(e);
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const SWATCHES=['#ff4058','#ffd23f','#3fe08c','#3fa9ff','#ffffff','#101014'];

let frame=null,image=null,drag=null,freeformDrag=null,resizing=null,moving=null,drawPointer=null,committing=false,snapping=false,pickerRequest=0;
let magnifierOn=false,lastRegion=null;
let mode='region',tool='move',color=SWATCHES[0],strokes=[],selection=null,pending=null,defaultCopy=true;
let lineWidth=3,includeCursor=false,shotFormat='png',shotQuality=90,textDraft=null;
let undoStack=[],redoStack=[];
const TOOLS=[['toolMove','move'],['toolPen','pen'],['toolArrow','arrow'],['toolBox','box'],['toolHigh','high'],['toolBlur','blur'],['toolStep','step'],['toolText','text'],['toolErase','erase']];
// Snapshot history: strokes are small, so undo/redo/clear stay exact for
// every tool type instead of only popping freehand strokes.
function snapshot(){undoStack.push(JSON.stringify(strokes));if(undoStack.length>50)undoStack.shift();redoStack=[];paintHistoryButtons()}
function paintHistoryButtons(){$('undoBtn').disabled=!undoStack.length;$('redoBtn').disabled=!redoStack.length}
function undo(){if(!undoStack.length)return;redoStack.push(JSON.stringify(strokes));strokes=JSON.parse(undoStack.pop());renderStrokes();syncPending();paintHistoryButtons()}
function redo(){if(!redoStack.length)return;undoStack.push(JSON.stringify(strokes));strokes=JSON.parse(redoStack.pop());renderStrokes();syncPending();paintHistoryButtons()}
function resetHistory(){undoStack=[];redoStack=[];paintHistoryButtons()}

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
  g.innerHTML=mode==='full'?'Press <b>Enter</b> to capture the whole screen, or drag to snip a region instead.'
    :mode==='window'?'Pick a window from the list, or switch to <b>Snip Region</b> / <b>Freeform</b>.'
    :mode==='freeform'?'Draw around what you want to cut out, then let go. Move/resize it, <b>Enter</b> or double-click confirms, <b>Esc</b> cancels.'
    :'Drag a rectangle to cut out exactly what you want. Move/resize it, <b>Enter</b> or double-click confirms, <b>Esc</b> cancels.';
}
function updateModeButtons(){
  for(const [id,m] of [['modeRegion','region'],['modeFreeform','freeform'],['fullBtn','full'],['modeWindow','window']])$(id).classList.toggle('active',m===mode);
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
  if(!box){sel.classList.add('hidden');can.classList.add('hidden');tag.classList.add('hidden');can.style.pointerEvents='none';strokes=[];renderStrokes();drawFreeformOverlay();return}
  sel.classList.remove('hidden');
  Object.assign(sel.style,{left:box.left+'px',top:box.top+'px',width:box.width+'px',height:box.height+'px'});
  can.classList.remove('hidden');can.width=Math.max(1,Math.round(box.width));can.height=Math.max(1,Math.round(box.height));
  can.style.left=box.left+'px';can.style.top=box.top+'px';can.style.width=box.width+'px';can.style.height=box.height+'px';
  can.style.pointerEvents='auto';
  tag.classList.remove('hidden');
  if(pending&&pending.source!=='window'){const src=toSourceRect(box);tag.textContent=`${src.width} × ${src.height}`}else tag.textContent='';
  tag.style.left=box.left+'px';tag.style.top=Math.max(0,box.top-27)+'px';
  renderStrokes();drawFreeformOverlay();
}
function drawBlur(ctx,s,kx,ky){
  const a=s.points[0],b=s.points[s.points.length-1];
  const x=Math.min(a.x,b.x)*kx,y=Math.min(a.y,b.y)*ky;
  const w=Math.max(1,Math.abs(b.x-a.x)*kx),h=Math.max(1,Math.abs(b.y-a.y)*ky);
  if(!pending||pending.source==='window'||!image){ctx.fillStyle='#3a343c';ctx.fillRect(x,y,w,h);return}
  // Pixelate from the frozen source pixels under the box, so private text
  // is destroyed in the export, not just covered by a translucent layer.
  const r=pending.rect,box=pending.box;
  const srcX=r.x+Math.min(a.x,b.x)*(r.width/Math.max(1,box.width));
  const srcY=r.y+Math.min(a.y,b.y)*(r.height/Math.max(1,box.height));
  const srcW=Math.max(1,Math.abs(b.x-a.x)*(r.width/Math.max(1,box.width)));
  const srcH=Math.max(1,Math.abs(b.y-a.y)*(r.height/Math.max(1,box.height)));
  const tmp=document.createElement('canvas');
  tmp.width=Math.max(1,Math.round(w/14));tmp.height=Math.max(1,Math.round(h/14));
  tmp.getContext('2d').drawImage(image,srcX,srcY,srcW,srcH,0,0,tmp.width,tmp.height);
  ctx.imageSmoothingEnabled=false;ctx.drawImage(tmp,x,y,w,h);ctx.imageSmoothingEnabled=true;
}
function drawStroke(ctx,s,kx,ky){
  if(!s.points.length)return;
  const k=Math.min(kx,ky);
  ctx.save();ctx.lineCap='round';ctx.lineJoin='round';
  if(s.tool==='blur'){drawBlur(ctx,s,kx,ky);ctx.restore();return}
  if(s.tool==='step'){
    const p=s.points[0],r=(11+s.width*2)*k;
    ctx.beginPath();ctx.arc(p.x*kx,p.y*ky,r,0,Math.PI*2);
    ctx.fillStyle=s.color;ctx.fill();ctx.lineWidth=Math.max(1.5,2*k);ctx.strokeStyle='#fff';ctx.stroke();
    ctx.fillStyle='#fff';ctx.font=`800 ${Math.round(r*1.15)}px "Segoe UI",Arial,sans-serif`;
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(s.n||1),p.x*kx,p.y*ky+1);
    ctx.restore();return;
  }
  if(s.tool==='text'){
    const p=s.points[0],size=(14+s.width*3)*ky;
    ctx.font=`800 ${Math.round(size)}px "Segoe UI",Arial,sans-serif`;
    ctx.textAlign='left';ctx.textBaseline='alphabetic';
    ctx.lineWidth=Math.max(2,size/6);ctx.strokeStyle='rgba(5,3,8,.85)';
    ctx.strokeText(s.text||'',p.x*kx,p.y*ky);ctx.fillStyle=s.color;ctx.fillText(s.text||'',p.x*kx,p.y*ky);
    ctx.restore();return;
  }
  ctx.globalCompositeOperation=s.tool==='erase'?'destination-out':'source-over';
  ctx.strokeStyle=s.tool==='high'?s.color+'88':s.color;
  ctx.lineWidth=s.width*k;
  ctx.globalAlpha=s.tool==='high'?.55:1;
  const a=s.points[0],b=s.points[s.points.length-1];
  ctx.beginPath();
  if(s.tool==='box'){
    ctx.rect(Math.min(a.x,b.x)*kx,Math.min(a.y,b.y)*ky,Math.abs(b.x-a.x)*kx,Math.abs(b.y-a.y)*ky);
  }else{
    s.points.forEach((p,i)=>i?ctx.lineTo(p.x*kx,p.y*ky):ctx.moveTo(p.x*kx,p.y*ky));
    if(s.points.length===1)ctx.lineTo(a.x*kx+.1,a.y*ky);
  }
  ctx.stroke();
  if(s.tool==='arrow'&&s.points.length>1){
    const ang=Math.atan2((b.y-a.y)*ky,(b.x-a.x)*kx),head=Math.max(11,s.width*4.5)*k;
    ctx.beginPath();
    ctx.moveTo(b.x*kx,b.y*ky);ctx.lineTo(b.x*kx-head*Math.cos(ang-.45),b.y*ky-head*Math.sin(ang-.45));
    ctx.moveTo(b.x*kx,b.y*ky);ctx.lineTo(b.x*kx-head*Math.cos(ang+.45),b.y*ky-head*Math.sin(ang+.45));
    ctx.stroke();
  }
  ctx.restore();
}
function drawCursor(ctx,x,y,h){
  const pts=[[0,0],[.72,.62],[.42,.62],[.6,1],[.44,1],[.28,.68],[0,1]];
  ctx.save();ctx.beginPath();
  pts.forEach(([px,py],i)=>i?ctx.lineTo(x+px*h,y+py*h):ctx.moveTo(x+px*h,y+py*h));
  ctx.closePath();ctx.fillStyle='#fff';ctx.fill();
  ctx.lineWidth=Math.max(1,h/14);ctx.strokeStyle='#111';ctx.stroke();ctx.restore();
}
function cursorInCrop(){
  if(!includeCursor||!pending||pending.source==='window'||!frame?.cursor?.inside)return false;
  const r=pending.rect,c=frame.cursor;
  return c.x>=r.x&&c.y>=r.y&&c.x<r.x+r.width&&c.y<r.y+r.height;
}
function renderStrokes(){
  const can=$('annotCanvas');if(!can.width||!can.height)return;
  const ctx=can.getContext('2d');ctx.clearRect(0,0,can.width,can.height);
  for(const s of strokes)drawStroke(ctx,s,1,1);
}

// Freeform cut-out: polygon stored normalized to its bounding box, so the
// existing move/resize handles scale the shape with the box.
function normalizeFreeform(points){
  const kept=[];
  for(const pt of points){const last=kept[kept.length-1];
    if(!last||Math.hypot(pt.x-last.x,pt.y-last.y)>=3)kept.push({x:pt.x,y:pt.y});
    if(kept.length>=600)break}
  if(kept.length<3)return null;
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(const pt of kept){l=Math.min(l,pt.x);t=Math.min(t,pt.y);r=Math.max(r,pt.x);b=Math.max(b,pt.y)}
  const box={left:l,top:t,width:r-l,height:b-t};
  if(box.width<8||box.height<8)return null;
  return {box,polygon:kept.map(pt=>({x:(pt.x-box.left)/box.width,y:(pt.y-box.top)/box.height}))};
}
function freeformPoints(box,polygon){return polygon.map(pt=>({x:box.left+clamp(pt.x,0,1)*box.width,y:box.top+clamp(pt.y,0,1)*box.height}))}
function drawFreeformOverlay(){
  const can=$('freeformCanvas');
  const live=freeformDrag&&freeformDrag.length>1?freeformDrag:null;
  const shape=!live&&pending?.source==='freeform'&&selection?freeformPoints(selection,pending.polygon):null;
  const pts=live||shape;
  if(!pts){can.classList.add('hidden');return}
  can.width=innerWidth;can.height=innerHeight;
  const ctx=can.getContext('2d');ctx.clearRect(0,0,can.width,can.height);
  ctx.beginPath();
  pts.forEach((pt,i)=>i?ctx.lineTo(pt.x,pt.y):ctx.moveTo(pt.x,pt.y));
  ctx.closePath();
  // Dim everything outside the cut-out, keep the inside at full brightness.
  ctx.save();ctx.fillStyle='rgba(4,3,6,.62)';
  ctx.beginPath();ctx.rect(0,0,can.width,can.height);
  pts.forEach((pt,i)=>i?ctx.lineTo(pt.x,pt.y):ctx.moveTo(pt.x,pt.y));
  ctx.closePath();ctx.fill('evenodd');ctx.restore();
  ctx.beginPath();
  pts.forEach((pt,i)=>i?ctx.lineTo(pt.x,pt.y):ctx.moveTo(pt.x,pt.y));
  ctx.closePath();
  ctx.lineWidth=2;ctx.strokeStyle='#fff';ctx.stroke();
  ctx.lineWidth=1;ctx.strokeStyle='#ff2f4b';ctx.stroke();
  can.classList.remove('hidden');
}
function rememberLastRegion(rect){
  if(!frame||!rect)return;
  lastRegion={x:rect.x,y:rect.y,width:rect.width,height:rect.height,frameWidth:frame.width,frameHeight:frame.height};
  $('lastRegionBtn').classList.remove('hidden');
  window.wicked.settings({shotLastRegion:lastRegion}).catch(()=>{});
}
function repeatLastRegion(){
  if(!frame||!lastRegion)return;
  const sx=frame.width/Math.max(1,lastRegion.frameWidth),sy=frame.height/Math.max(1,lastRegion.frameHeight);
  const v=viewport();
  const box={left:v.left+lastRegion.x*sx*(v.width/frame.width),top:v.top+lastRegion.y*sy*(v.height/frame.height),
    width:lastRegion.width*sx*(v.width/frame.width),height:lastRegion.height*sy*(v.height/frame.height)};
  box.left=clamp(box.left,v.left,v.left+v.width-8);box.top=clamp(box.top,v.top,v.top+v.height-8);
  box.width=clamp(box.width,8,v.left+v.width-box.left);box.height=clamp(box.height,8,v.top+v.height-box.top);
  mode='region';updateModeButtons();
  const r=toSourceRect(box);
  enterReview('region',{rect:r,box,width:r.width,height:r.height});
}
// Composite the frozen crop and any annotations into a PNG. Strokes are stored in
// selection-local coordinates and scaled into the exact source-pixel crop on export.
function buildPngDataUrl(maxWidth=0,scaleUp=1){
  if(!pending||pending.source==='window')return null;
  const r=pending.rect,box=pending.box,out=document.createElement('canvas');
  // Review thumbnails render at a few hundred px; encoding a full 4K PNG data URL
  // on every selection change was the selector's biggest CPU/memory spike.
  const scale=maxWidth&&r.width>maxWidth?maxWidth/r.width:scaleUp;
  out.width=Math.max(1,Math.round(r.width*scale));out.height=Math.max(1,Math.round(r.height*scale));
  const c=out.getContext('2d');
  if(pending.source==='freeform'&&pending.polygon){
    // Cut-out: transparent outside the shape in PNG; JPG has no transparency,
    // so it gets a clean white surround like the Windows snip.
    if(shotFormat==='jpg'){c.fillStyle='#ffffff';c.fillRect(0,0,out.width,out.height)}
    c.save();c.beginPath();
    pending.polygon.forEach((pt,i)=>{const x=clamp(pt.x,0,1)*out.width,y=clamp(pt.y,0,1)*out.height;i?c.lineTo(x,y):c.moveTo(x,y)});
    c.closePath();c.clip();
    c.drawImage(image,r.x,r.y,r.width,r.height,0,0,out.width,out.height);
    c.restore();
  }else c.drawImage(image,r.x,r.y,r.width,r.height,0,0,out.width,out.height);
  if(strokes.length){
    const layer=document.createElement('canvas');layer.width=out.width;layer.height=out.height;
    const lc=layer.getContext('2d'),kx=out.width/Math.max(1,box.width),ky=out.height/Math.max(1,box.height);
    for(const s of strokes)drawStroke(lc,s,kx,ky);
    c.drawImage(layer,0,0);
  }
  if(cursorInCrop()){
    const cpos=frame.cursor;
    drawCursor(c,(cpos.x-r.x)*scale,(cpos.y-r.y)*scale,Math.max(12,22*(out.width/Math.max(1,box.width))));
  }
  return out.toDataURL('image/png');
}
function setTool(t){
  tool=t;
  for(const [id,name] of TOOLS)$(id).classList.toggle('active',name===t);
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
  pending={source,...extra};strokes=[];resetHistory();hideTextDraft();
  $('review').classList.remove('hidden');$('guide').classList.add('hidden');$('magnifier').classList.add('hidden');
  $('reviewDims').textContent=`${pending.width} × ${pending.height}`;
  $('reviewMode').textContent=source==='window'?'Window':source==='full'?'Full screen':source==='freeform'?'Freeform snip':'Snip region';
  if(source==='region'||source==='freeform')rememberLastRegion(pending.rect);
  const isWindow=source==='window';
  $('annotTools').classList.toggle('hidden',isWindow);$('toolSep').classList.toggle('hidden',isWindow);
  setTool('move');
  $('reviewThumb').src=isWindow?pending.dataUrl:buildPngDataUrl(480);
  if(isWindow)applySelection(null);else applySelection(pending.box);
}
function reSelect(){
  if(committing)return;
  pickerRequest++;
  pending=null;selection=null;freeformDrag=null;strokes=[];resetHistory();hideTextDraft();drawFreeformOverlay();
  $('review').classList.add('hidden');$('annotTools').classList.add('hidden');$('toolSep').classList.add('hidden');
  $('ocrPanel').classList.add('hidden');$('windowPicker').classList.add('hidden');
  applySelection(null);showGuide();
}
// Exit must work in every state, including a hung commit. Main owns the teardown.
function cancel(){window.wicked.cancelScreenshot()}
function doFull(){
  if(!frame)return;
  const v=viewport();
  mode='full';updateModeButtons();paintCursorMark();
  enterReview('full',{rect:{x:0,y:0,width:frame.width,height:frame.height},box:{left:v.left,top:v.top,width:v.width,height:v.height},width:frame.width,height:frame.height});
}
function setMode(m,save=true){
  mode=m;updateModeButtons();paintCursorMark();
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
    // Hide the selector for the countdown: covering the desktop while the
    // user is trying to set up the shot defeats the timer. Recapture shows
    // it again; the hotkey still cancels the whole selector meanwhile.
    try{await window.wicked.screenshotSetVisible(false)}catch{}
    $('countdown').classList.remove('hidden');
    for(let n=delay;n>0;n--){$('countNum').textContent=n;await new Promise(r=>setTimeout(r,1000))}
    $('countdown').classList.add('hidden');
  }
  busy(true,'Refreshing frame…');
  try{
    const fresh=await window.wicked.screenshotRecapture();
    if(!fresh?.dataUrl)throw Error('Could not refresh the frozen frame.');
    frame=fresh;image.src=fresh.dataUrl;paintCursorMark();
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
  committing=true;busy(true,copy&&save?'Saving screenshot…':copy?'Copying screenshot…':'Saving screenshot…');
  $('review').classList.add('hidden');$('magnifier').classList.add('hidden');
  try{
    const opts={label:$('shotLabel').value.trim(),format:shotFormat,quality:shotQuality};
    window.wicked.settings({shotLabel:opts.label}).catch(()=>{});
    let result;
    if(pending.source==='window')result=await window.wicked.commitScreenshotWindow(pending.windowId,copy,save,opts);
    else result=await window.wicked.commitScreenshot(pending.rect,(strokes.length||cursorInCrop()||pending.source==='freeform')?buildPngDataUrl():null,copy,save,opts);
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
    let dataUrl;
    if(pending.source==='window'){
      // Picker thumbnails are far too small for OCR; fetch the window at
      // full resolution first, falling back to the thumbnail if it closed.
      try{dataUrl=(await window.wicked.screenshotWindowImage(pending.windowId)).dataUrl}
      catch{dataUrl=pending.dataUrl}
    }else{
      // Small regions read much better upscaled 2x for the OCR engine.
      dataUrl=buildPngDataUrl(0,pending.rect.width<1000?2:1);
    }
    const text=await window.wicked.screenshotOcr(dataUrl);
    $('ocrText').placeholder='No recognizable text was found.';
    $('ocrText').value=text||'';
  }catch(e){$('ocrText').value='';$('ocrText').placeholder='Text recognition failed: '+msg(e)}
  finally{
    busy(false);$('ocrPanel').classList.remove('hidden');
    $('ocrCopy').disabled=!$('ocrText').value.trim();
    $('ocrCopy').textContent='Copy text';
  }
}
function paintCursorMark(){
  const mark=$('cursorMark'),c=frame?.cursor;
  const show=includeCursor&&c?.inside&&mode!=='window';
  mark.classList.toggle('hidden',!show);
  if(show){mark.style.left=(c.x/frame.width*100)+'%';mark.style.top=(c.y/frame.height*100)+'%'}
}
function hideTextDraft(){textDraft=null;$('textToolInput').classList.add('hidden')}
function commitTextDraft(){
  const input=$('textToolInput'),text=input.value.trim();
  if(textDraft&&text){
    snapshot();
    strokes.push({tool:'text',color,width:lineWidth,text,points:[textDraft]});
    renderStrokes();syncPending();
  }
  hideTextDraft();
}
function hideMagnifier(){$('magnifier').classList.add('hidden')}
function updateMagnifier(e){
  const pickerOpen=!$('windowPicker').classList.contains('hidden');
  if(!magnifierOn||!frame||pending||pickerOpen||drag||freeformDrag||resizing||moving||drawPointer!==null)return hideMagnifier();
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
  $('modeFreeform').onclick=()=>setMode('freeform');
  $('fullBtn').onclick=()=>doFull();
  $('modeWindow').onclick=()=>setMode('window');
  $('lastRegionBtn').onclick=repeatLastRegion;
  $('loupeBtn').onclick=()=>{magnifierOn=!magnifierOn;$('loupeBtn').classList.toggle('active-toggle',magnifierOn);
    if(!magnifierOn)hideMagnifier();
    window.wicked.settings({shotMagnifier:magnifierOn}).catch(()=>{})};
  document.addEventListener('dblclick',e=>{
    if(pending&&tool==='move'&&!e.target.closest?.('#topBar,#review,#windowPicker,#ocrPanel')){e.preventDefault();commitFor('done')}
  });
  for(const [id,t] of TOOLS)$(id).onclick=()=>setTool(t);
  $('widthSel').onchange=e=>{lineWidth=[2,3,6].includes(+e.target.value)?+e.target.value:3};
  $('undoBtn').onclick=undo;
  $('redoBtn').onclick=redo;
  $('clearBtn').onclick=()=>{if(strokes.length){snapshot();strokes=[];renderStrokes();syncPending()}};
  $('shotLabel').onchange=e=>window.wicked.settings({shotLabel:e.target.value.trim()}).catch(()=>{});
  const textInput=$('textToolInput');
  textInput.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.key==='Enter'){e.preventDefault();commitTextDraft()}
    else if(e.key==='Escape'){e.preventDefault();hideTextDraft()}
  });
  textInput.addEventListener('blur',()=>{if(textDraft)commitTextDraft()});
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
  $('ocrCopy').onclick=async()=>{
    const text=$('ocrText').value;
    if(!text.trim())return;
    try{await window.wicked.copyText(text);$('ocrCopy').textContent='Copied ✓';setTimeout(()=>{$('ocrCopy').textContent='Copy text'},1600)}
    catch(e){$('ocrCopy').textContent='Copy failed';$('guide').textContent='Copy failed: '+msg(e);$('guide').classList.remove('hidden')}
  };
  $('ocrClose').onclick=()=>$('ocrPanel').classList.add('hidden');

  document.addEventListener('pointerdown',e=>{
    if(committing||e.button!==0)return;
    if(e.target.closest?.('#topBar,#review,#windowPicker,#ocrPanel,.busy,#countdown,#magnifier,#textToolInput'))return;
    const handle=e.target.closest?.('.handle');
    if(handle&&selection){resizing={h:handle.dataset.h,x:e.clientX,y:e.clientY,start:{...selection}};e.preventDefault();return}
    if(e.target.id==='annotCanvas'&&selection){
      if(tool==='move'){moving={x:e.clientX,y:e.clientY,start:{...selection}};return}
      const r=$('annotCanvas').getBoundingClientRect();
      const point={x:e.clientX-r.left,y:e.clientY-r.top};
      if(tool==='step'){
        snapshot();
        strokes.push({tool,color,width:lineWidth,n:strokes.filter(x=>x.tool==='step').length+1,points:[point]});
        renderStrokes();syncPending();return;
      }
      if(tool==='text'){
        textDraft=point;
        const input=$('textToolInput');input.value='';
        input.style.left=Math.min(e.clientX,innerWidth-235)+'px';
        input.style.top=Math.max(70,e.clientY-18)+'px';
        input.classList.remove('hidden');input.focus();return;
      }
      snapshot();
      const width=tool==='high'?lineWidth*6:tool==='erase'?lineWidth*4:lineWidth;
      strokes.push({tool,color,width,points:[point,{...point}]});
      renderStrokes();drawPointer=e.pointerId;
      try{$('annotCanvas').setPointerCapture(e.pointerId)}catch{}
      return;
    }
    // Start a fresh snip drag (also clears any prior review state).
    if(pending)reSelect();
    if(mode==='freeform'){
      freeformDrag=[{x:e.clientX,y:e.clientY}];
      $('guide').classList.add('hidden');hideMagnifier();drawFreeformOverlay();
      return;
    }
    if(mode!=='region')mode='region',updateModeButtons();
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
      if(s){
        const point={x:e.clientX-r.left,y:e.clientY-r.top};
        if(['arrow','box','blur'].includes(s.tool))s.points[1]=point;
        else s.points.push(point);
        renderStrokes();
      }
      return;
    }
    if(freeformDrag){const last=freeformDrag[freeformDrag.length-1];
      if(Math.hypot(e.clientX-last.x,e.clientY-last.y)>=2)freeformDrag.push({x:e.clientX,y:e.clientY});
      drawFreeformOverlay();return}
    if(drag){applySelection(boxFromDrag(e));return}
    updateMagnifier(e);
  });
  document.addEventListener('pointerup',e=>{
    if(drawPointer===e.pointerId){
      drawPointer=null;try{$('annotCanvas').releasePointerCapture(e.pointerId)}catch{}
      const s=strokes[strokes.length-1];
      // A click with a shape tool is not a shape: drop it and its snapshot.
      if(s&&['arrow','box','blur'].includes(s.tool)&&Math.abs(s.points[1].x-s.points[0].x)<4&&Math.abs(s.points[1].y-s.points[0].y)<4){
        strokes.pop();undoStack.pop();paintHistoryButtons();renderStrokes();
      }
      syncPending();
    }
    if(resizing){resizing=null;syncPending()}
    if(moving){moving=null;syncPending()}
    if(freeformDrag){
      const shape=normalizeFreeform(freeformDrag);freeformDrag=null;
      if(!shape){drawFreeformOverlay();showGuide();return}
      const r=toSourceRect(shape.box);
      enterReview('freeform',{rect:r,box:shape.box,polygon:shape.polygon,width:r.width,height:r.height});
      return;
    }
    if(drag){
      const box=boxFromDrag(e);drag=null;
      if(box.width<8||box.height<8){applySelection(null);showGuide();return}
      const r=toSourceRect(box);
      enterReview('region',{rect:r,box,width:r.width,height:r.height});
    }
  });
  document.addEventListener('pointercancel',()=>{drag=null;freeformDrag=null;resizing=null;moving=null;drawPointer=null;drawFreeformOverlay()});
  document.addEventListener('keydown',e=>{
    // One Escape always exits screenshot mode. Re-select has its own button, so a
    // wedged state can never require pressing Escape twice or hunting for a control.
    if(e.key==='Escape'){e.preventDefault();cancel();return}
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(e.shiftKey)redo();else undo();return}
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='y'){e.preventDefault();redo();return}
    // Typing a label must never trigger single-key shortcuts (c/s/r/f…).
    if(e.target.id==='shotLabel'&&e.key==='Enter'&&pending){e.preventDefault();commitFor('done');return}
    if(e.target.closest?.('input,select,textarea'))return;
    if(!$('ocrPanel').classList.contains('hidden'))return;
    const k=e.key.toLowerCase();
    if(k==='enter'&&pending){e.preventDefault();commitFor('done')}
    else if(k==='c'&&pending){e.preventDefault();commitFor('copy')}
    else if(k==='s'&&pending){e.preventDefault();commitFor('save')}
    else if(k==='r'){e.preventDefault();setMode('region')}
    else if(k==='x'){e.preventDefault();setMode('freeform')}
    else if(k==='l'&&lastRegion){e.preventDefault();repeatLastRegion()}
    else if(k==='m'){e.preventDefault();$('loupeBtn').click()}
    else if(k==='f'){e.preventDefault();doFull()}
    else if(k==='w'){e.preventDefault();setMode('window')}
    else if(k==='v'&&pending)setTool('move');
    else if(k==='p'&&pending)setTool('pen');
    else if(k==='a'&&pending)setTool('arrow');
    else if(k==='b'&&pending)setTool('box');
    else if(k==='h'&&pending)setTool('high');
    else if(k==='u'&&pending)setTool('blur');
    else if(k==='n'&&pending)setTool('step');
    else if(k==='t'&&pending)setTool('text');
    else if(k==='e'&&pending)setTool('erase');
    else if(e.key.startsWith('Arrow')&&selection){e.preventDefault();nudge(e.key,e.shiftKey?10:1)}
  });
}
async function init(){
  try{
    const st=await window.wicked.state(),s=st?.settings||{};
    mode=['region','freeform','full','window'].includes(s.shotMode)?s.shotMode:'region';
    magnifierOn=!!s.shotMagnifier;
    lastRegion=s.shotLastRegion&&s.shotLastRegion.width>=8?s.shotLastRegion:null;
    defaultCopy=s.shotCopy!==false;
    includeCursor=!!s.shotCursor;
    shotFormat=s.shotFormat==='jpg'?'jpg':'png';
    shotQuality=Math.min(100,Math.max(40,+s.shotJpgQuality||90));
    $('shotLabel').value=s.shotLabel||'';
    $('delaySel').value=String([0,3,5,10].includes(+s.shotDelay)?+s.shotDelay:0);
    frame=await window.wicked.screenshotFrame();
    // Panel buttons open a specific mode without changing the saved default.
    if(['region','freeform','full','window'].includes(frame.mode))mode=frame.mode;
    if(!frame?.dataUrl||!frame.width||!frame.height)throw Error('The frozen frame is empty.');
    image=$('frame');image.src=frame.dataUrl;
    if(!image.complete||!image.naturalWidth)await new Promise((res,rej)=>{image.onload=res;image.onerror=()=>rej(Error('The frozen frame could not be displayed.'))});
    $('dims').textContent=`${frame.width} × ${frame.height}`;
    $('reviewDone').textContent=defaultCopy?'Copy & Save':'Save '+shotFormat.toUpperCase();
    $('reviewSave').textContent='Save '+shotFormat.toUpperCase();
    buildSwatches();updateModeButtons();wire();paintHistoryButtons();paintCursorMark();
    $('loupeBtn').classList.toggle('active-toggle',magnifierOn);
    $('lastRegionBtn').classList.toggle('hidden',!lastRegion);
    $('ocrCopy').disabled=true;
    if(frame.mode==='last'&&lastRegion)repeatLastRegion();
    else if(mode==='window')openWindowPicker();else showGuide();
    window.wicked.screenshotReady();
  }catch(e){
    $('guide').textContent='Screenshot unavailable: '+msg(e);
    setTimeout(()=>window.wicked.cancelScreenshot(),1400);
  }
}
init();
