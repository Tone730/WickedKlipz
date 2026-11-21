'use strict';
// This surface never sees a live desktop stream. main.js captures one frozen frame before
// showing this window, so the selector cannot appear in its own screenshot. Selection uses
// ordinary pointer events inside this window — no global mouse/keyboard hook is installed.
const $=id=>document.getElementById(id);
const msg=e=>e instanceof Error?e.message:String(e);
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
let frame=null,drag=null,committing=false;

function viewport(){const r=$('frame').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height}}
function paintSelection(e){
  if(!drag)return;
  const left=Math.min(drag.x,e.clientX),top=Math.min(drag.y,e.clientY);
  const width=Math.abs(e.clientX-drag.x),height=Math.abs(e.clientY-drag.y);
  const box=$('selection');
  box.style.left=left+'px';box.style.top=top+'px';box.style.width=width+'px';box.style.height=height+'px';
  return {left,top,width,height};
}
function toSourceRect(box){
  const view=viewport();
  const sx=frame.width/view.width,sy=frame.height/view.height;
  const x=clamp(Math.round((box.left-view.left)*sx),0,frame.width-1);
  const y=clamp(Math.round((box.top-view.top)*sy),0,frame.height-1);
  const width=clamp(Math.round(box.width*sx),1,frame.width-x);
  const height=clamp(Math.round(box.height*sy),1,frame.height-y);
  return {x,y,width,height};
}
async function commit(rect){
  if(committing||!frame)return;
  committing=true;
  $('busy').classList.remove('hidden');
  $('cancelBtn').disabled=true;
  try{
    const result=await window.wicked.commitScreenshot(rect);
    // Close only after the invoke reply has been delivered, so a destroyed sender can
    // never swallow the save result.
    window.wicked.cancelScreenshot();
    return result;
  }catch(e){
    committing=false;
    $('busy').classList.add('hidden');
    $('cancelBtn').disabled=false;
    $('guide').textContent='Screenshot failed: '+msg(e)+' — try again or press Esc.';
    return null;
  }
}
function cancel(){
  // Once the main process has started writing the PNG, Esc/Cancel must not destroy
  // the selector underneath an in-flight commit and hide a successful save.
  if(committing)return;
  window.wicked.cancelScreenshot();
}
async function init(){
  try{
    frame=await window.wicked.screenshotFrame();
    if(!frame?.dataUrl||!frame.width||!frame.height)throw Error('The frozen frame is empty.');
    const image=$('frame');
    image.src=frame.dataUrl;
    if(!image.complete||!image.naturalWidth)await new Promise((resolve,reject)=>{
      image.onload=resolve;image.onerror=()=>reject(Error('The frozen frame could not be displayed.'));
    });
    $('dims').textContent=`${frame.width} × ${frame.height}`;
    $('guide').innerHTML='Drag over the frozen frame to capture a region, or choose <b>Full Screen</b>. Esc cancels.';
    window.wicked.screenshotReady();
  }catch(e){
    $('guide').textContent='Screenshot unavailable: '+msg(e);
    setTimeout(()=>window.wicked.cancelScreenshot(),1200);
  }
}
async function finishDrag(event){
  document.removeEventListener('pointermove',paintSelection);
  document.removeEventListener('pointercancel',cancelDrag);
  if(!drag)return;
  const box=paintSelection(event)||{left:drag.x,top:drag.y,width:0,height:0};
  drag=null;
  if(box.width<8||box.height<8){$('selection').classList.add('hidden');return}
  await commit(toSourceRect(box));
}
function cancelDrag(){
  // A cancelled pointer must also drop the pending one-shot pointerup listener;
  // otherwise the next unrelated release dereferences the null drag state.
  document.removeEventListener('pointermove',paintSelection);
  document.removeEventListener('pointerup',finishDrag);
  drag=null;
  $('selection').classList.add('hidden');
}
document.addEventListener('pointerdown',e=>{
  if(committing||e.button!==0||e.target.closest('button'))return;
  drag={x:e.clientX,y:e.clientY};
  $('selection').classList.remove('hidden');
  paintSelection(e);
  document.addEventListener('pointermove',paintSelection);
  document.addEventListener('pointerup',finishDrag,{once:true});
  document.addEventListener('pointercancel',cancelDrag,{once:true});
});
$('fullBtn').onclick=()=>frame&&commit({x:0,y:0,width:frame.width,height:frame.height});
$('cancelBtn').onclick=cancel;
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){e.preventDefault();cancel()}
  else if(e.key==='Enter'&&frame){e.preventDefault();$('fullBtn').click()}
});
init();
