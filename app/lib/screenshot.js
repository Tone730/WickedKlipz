'use strict';
// Pure screenshot math/policy, shared by main.js and unit tests. The selector
// renderer is sandboxed (no require), so it mirrors the small rect formula;
// this module is the tested source of truth for the same rules.
// Ideas only from ShareX/Greenshot-style tools — no copied code or assets.
const SHOT_FORMATS=Object.freeze(['png','jpg']);
const SHOT_DELAYS=Object.freeze([0,3,5,10]);
const SHOT_MODES=Object.freeze(['region','full','window']);
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const finite=(v,fallback=0)=>Number.isFinite(+v)?+v:fallback;

// Clamp a requested crop into the frozen frame. Width/height are derived from
// the clamped right/bottom edges so a rect hanging off the right edge of a
// multi-monitor frame shrinks instead of shifting.
function clampRect(rect,width,height){
  const w=Math.max(1,Math.round(finite(width,1))),h=Math.max(1,Math.round(finite(height,1)));
  const x=clamp(Math.round(finite(rect?.x)),0,w-1),y=clamp(Math.round(finite(rect?.y)),0,h-1);
  const right=clamp(Math.round(finite(rect?.x)+finite(rect?.width)),x+1,w);
  const bottom=clamp(Math.round(finite(rect?.y)+finite(rect?.height)),y+1,h);
  return {x,y,width:right-x,height:bottom-y};
}
// Physical pixels to ask desktopCapturer for: DIP bounds × display scale.
// Mixed-DPI setups differ per display, so this is computed per display, and
// the caller still trusts the thumbnail's actual size over this request.
function displayCaptureSize(bounds,scaleFactor){
  const scale=finite(scaleFactor,1)>0?finite(scaleFactor,1):1;
  return {width:Math.max(1,Math.round(finite(bounds?.width,1)*scale)),
          height:Math.max(1,Math.round(finite(bounds?.height,1)*scale))};
}
// CSS-pixel selection box (selector viewport) -> source-pixel crop. Uses the
// actual frame size, so a thumbnail that came back a few pixels off the
// requested DPI size still maps the drag to the right pixels.
function cssBoxToSourceRect(box,viewport,frame){
  const sx=frame.width/Math.max(1,viewport.width),sy=frame.height/Math.max(1,viewport.height);
  const x=clamp(Math.round((box.left-viewport.left)*sx),0,frame.width-1);
  const y=clamp(Math.round((box.top-viewport.top)*sy),0,frame.height-1);
  return {x,y,
    width:clamp(Math.round(box.width*sx),1,frame.width-x),
    height:clamp(Math.round(box.height*sy),1,frame.height-y)};
}
// Cursor position in source pixels of the frozen frame (desktopCapturer
// thumbnails never include the cursor, so the selector draws it back in
// only when the user turned that toggle on).
function cursorToSource(cursor,bounds,frame){
  const sx=frame.width/Math.max(1,finite(bounds?.width,1));
  const sy=frame.height/Math.max(1,finite(bounds?.height,1));
  const x=Math.round((finite(cursor?.x)-finite(bounds?.x))*sx);
  const y=Math.round((finite(cursor?.y)-finite(bounds?.y))*sy);
  return {x,y,inside:x>=0&&y>=0&&x<frame.width&&y<frame.height};
}
function shotFormat(value,fallback='png'){
  return SHOT_FORMATS.includes(value)?value:(SHOT_FORMATS.includes(fallback)?fallback:'png');
}
// JPEG quality 40–100; anything unusable falls back instead of guessing.
function shotQuality(value,fallback=90){
  const n=finite(value,NaN);
  if(!Number.isFinite(n))return clamp(Math.round(finite(fallback,90)),40,100);
  return clamp(Math.round(n),40,100);
}
function shotDelay(value,fallback=0){
  return SHOT_DELAYS.includes(+value)?+value:(SHOT_DELAYS.includes(+fallback)?+fallback:0);
}
function shotMode(value,fallback='region'){
  return SHOT_MODES.includes(value)?value:(SHOT_MODES.includes(fallback)?fallback:'region');
}
// Filename-safe label: "Insane clutch!" -> "Insane_clutch". Empty stays empty
// so the default filename shape (Wicked_Shot_<stamp>_<w>x<h>.png) is kept.
function sanitizeShotLabel(value){
  return String(value||'').replace(/[^A-Za-z0-9 _-]/g,'')
    .trim().replace(/\s+/g,'_').replace(/[. _]+$/,'').replace(/^[. _]+/,'').slice(0,40);
}
function shotFileName({label='',width=0,height=0,format='png',date=new Date()}={}){
  const stamp=(date instanceof Date?date:new Date(date)).toISOString().replace(/[:.]/g,'-');
  const clean=sanitizeShotLabel(label);
  return `Wicked_Shot_${clean?clean+'_':''}${stamp}_${Math.max(1,Math.round(finite(width,1)))}x${Math.max(1,Math.round(finite(height,1)))}.${shotFormat(format)}`;
}
// Discord-ready still plan: ordered attempts main.js tries until one fits
// the byte target. Quality steps first (keeps full resolution), then scale
// steps. A still that already fits needs no recompression at all.
function planShotShare({width=0,height=0,bytes=0,targetBytes=0}={}){
  const w=Math.max(1,Math.round(finite(width,1))),h=Math.max(1,Math.round(finite(height,1)));
  const size=finite(bytes),target=finite(targetBytes);
  if(target>0&&size>0&&size<=target)return {fits:true,steps:[]};
  const steps=[];
  for(const quality of [88,80,72,64,56])steps.push({scale:1,quality,width:w,height:h});
  for(const scale of [0.75,0.5,0.35,0.25]){
    steps.push({scale,quality:80,
      width:Math.max(1,Math.round(w*scale)),height:Math.max(1,Math.round(h*scale))});
  }
  return {fits:false,steps};
}
// Numbered-step annotation: next badge number after the existing ones.
function nextStepNumber(strokes){
  if(!Array.isArray(strokes))return 1;
  return strokes.filter(s=>s&&s.tool==='step').length+1;
}
// Our own windows must never appear in the window picker (they are content-
// protected, so their thumbnails would be blank cards). A user's window that
// merely mentions screenshots in its title is still a valid target.
function isOwnWindowTitle(name){
  return /^wicked clips\b/i.test(String(name||'').trim());
}
module.exports={SHOT_FORMATS,SHOT_DELAYS,SHOT_MODES,clampRect,displayCaptureSize,
  cssBoxToSourceRect,cursorToSource,shotFormat,shotQuality,shotDelay,shotMode,
  sanitizeShotLabel,shotFileName,planShotShare,nextStepNumber,isOwnWindowTitle};
