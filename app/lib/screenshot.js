'use strict';
// Pure screenshot math/policy, shared by main.js and unit tests. The selector
// renderer is sandboxed (no require), so it mirrors the small rect formula;
// this module is the tested source of truth for the same rules.
// Ideas only from ShareX/Greenshot-style tools — no copied code or assets.
const SHOT_FORMATS=Object.freeze(['png','jpg']);
const SHOT_DELAYS=Object.freeze([0,3,5,10]);
const SHOT_MODES=Object.freeze(['region','freeform','full','window']);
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

// --- Snip geometry (Phase 11): freeform cut-out + last-region repeat. ---
// Freeform points are stored normalized to their bounding box (0..1), so
// moving/resizing the box scales the cut-out with it, exactly like the
// rectangle handles. The sandboxed selector mirrors these formulas.
function polygonBounds(points){
  const pts=(Array.isArray(points)?points:[]).filter(pt=>Number.isFinite(+pt?.x)&&Number.isFinite(+pt?.y));
  if(!pts.length)return null;
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(const pt of pts){l=Math.min(l,+pt.x);t=Math.min(t,+pt.y);r=Math.max(r,+pt.x);b=Math.max(b,+pt.y)}
  return {left:l,top:t,width:r-l,height:b-t};
}
// Clean a raw drag path: drop points closer than minDist to the previous
// kept point (a shaky hand should not store thousands of points), cap the
// total, and require a real shape (>=3 points, >=8px box) or return null.
function normalizeFreeform(points,minDist=3,maxPoints=600){
  const raw=(Array.isArray(points)?points:[]).filter(pt=>Number.isFinite(+pt?.x)&&Number.isFinite(+pt?.y));
  const kept=[];
  for(const pt of raw){
    const last=kept[kept.length-1];
    if(!last||Math.hypot(+pt.x-last.x,+pt.y-last.y)>=minDist)kept.push({x:+pt.x,y:+pt.y});
    if(kept.length>=maxPoints)break;
  }
  if(kept.length<3)return null;
  const box=polygonBounds(kept);
  if(!box||box.width<8||box.height<8)return null;
  return {box,polygon:kept.map(pt=>({x:(pt.x-box.left)/box.width,y:(pt.y-box.top)/box.height}))};
}
// Normalized polygon -> absolute points inside a (possibly moved/resized) box.
function polygonInBox(polygon,box){
  return (Array.isArray(polygon)?polygon:[]).map(pt=>({
    x:box.left+clamp(finite(pt?.x),0,1)*box.width,
    y:box.top+clamp(finite(pt?.y),0,1)*box.height}));
}
function pointInPolygon(point,polygon){
  const pts=Array.isArray(polygon)?polygon:[];
  let inside=false;
  for(let i=0,j=pts.length-1;i<pts.length;j=i++){
    const xi=+pts[i].x,yi=+pts[i].y,xj=+pts[j].x,yj=+pts[j].y;
    if(((yi>point.y)!==(yj>point.y))&&(point.x<(xj-xi)*(point.y-yi)/(yj-yi)+xi))inside=!inside;
  }
  return inside;
}
// Last snip region, stored in source pixels with the frame size it came
// from. Repeating it on a different resolution scales proportionally and
// clamps into the current frame instead of landing off-screen.
function sanitizeLastRegion(value){
  if(!value||typeof value!=='object')return null;
  const r={x:finite(value.x,NaN),y:finite(value.y,NaN),width:finite(value.width,NaN),height:finite(value.height,NaN),
    frameWidth:finite(value.frameWidth,NaN),frameHeight:finite(value.frameHeight,NaN)};
  if(!Object.values(r).every(Number.isFinite))return null;
  if(r.width<8||r.height<8||r.frameWidth<1||r.frameHeight<1||r.x<0||r.y<0)return null;
  return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height),
    frameWidth:Math.round(r.frameWidth),frameHeight:Math.round(r.frameHeight)};
}
function lastRegionRect(last,frame){
  const clean=sanitizeLastRegion(last);
  if(!clean||!frame||!(frame.width>0)||!(frame.height>0))return null;
  const sx=frame.width/clean.frameWidth,sy=frame.height/clean.frameHeight;
  return clampRect({x:clean.x*sx,y:clean.y*sy,width:clean.width*sx,height:clean.height*sy},frame.width,frame.height);
}
// Source-pixel rect -> CSS box in the selector viewport (inverse of
// cssBoxToSourceRect), for painting a repeated last region.
function sourceRectToCssBox(rect,viewport,frame){
  const sx=viewport.width/Math.max(1,frame.width),sy=viewport.height/Math.max(1,frame.height);
  return {left:viewport.left+rect.x*sx,top:viewport.top+rect.y*sy,width:rect.width*sx,height:rect.height*sy};
}

module.exports={SHOT_FORMATS,SHOT_DELAYS,SHOT_MODES,clampRect,displayCaptureSize,
  cssBoxToSourceRect,cursorToSource,shotFormat,shotQuality,shotDelay,shotMode,
  sanitizeShotLabel,shotFileName,planShotShare,nextStepNumber,isOwnWindowTitle,
  polygonBounds,normalizeFreeform,polygonInBox,pointInPolygon,sanitizeLastRegion,lastRegionRect,sourceRectToCssBox};
