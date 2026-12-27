'use strict';
// Cloud sharing via Catbox (catbox.moe): free, no account, direct link.
// Limits verified 2026-12-27: 200 MB per file (20 MB for GIFs), anonymous
// uploads kept until ~2 years without access, anyone with the link can view,
// and anonymous uploads cannot be deleted later. Pure helpers so the rules
// are unit-tested without any real upload.
const CATBOX_MAX_BYTES=200000000;
const CATBOX_GIF_MAX_BYTES=20000000;
const CATBOX_ENDPOINT='https://catbox.moe/user/api.php';
function cloudLimitFor(name){
  return /\.gif$/i.test(String(name||''))?CATBOX_GIF_MAX_BYTES:CATBOX_MAX_BYTES;
}
function validateCloudUpload({enabled,size,name}={}){
  if(!enabled)return 'Cloud sharing is off. Turn it on in Settings → Cloud Sharing first — nothing uploads until you click Upload.';
  const bytes=Number(size);
  if(!Number.isFinite(bytes)||bytes<=0)return 'That clip file is empty or missing, so there is nothing to upload.';
  const limit=cloudLimitFor(name);
  if(bytes>limit){
    const mb=n=>Math.round(n/1000000);
    return `That file is ${mb(bytes)} MB and Catbox takes up to ${mb(limit)} MB${/\.gif$/i.test(String(name||''))?' for GIFs':''}. Choose the Discord-compressed version or trim the clip, then upload again.`;
  }
  return '';
}
function parseCatboxResponse(status,text){
  const body=String(text||'').trim();
  if(status>=200&&status<300&&/^https:\/\/files\.catbox\.moe\/[A-Za-z0-9._-]+$/.test(body))return {url:body};
  const detail=body.replace(/\s+/g,' ').slice(0,180);
  return {error:`Catbox refused the upload (HTTP ${status})${detail?': '+detail:''}. Your clip is untouched — try again, or use the Discord-compressed version.`};
}
function multipartParts(boundary,filename){
  const safe=String(filename||'clip.mp4').replace(/["\r\n]/g,'_');
  const head=Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="reqtype"\r\n\r\nfileupload\r\n`+
    `--${boundary}\r\nContent-Disposition: form-data; name="fileToUpload"; filename="${safe}"\r\n`+
    `Content-Type: application/octet-stream\r\n\r\n`,'utf8');
  const tail=Buffer.from(`\r\n--${boundary}--\r\n`,'utf8');
  return {head,tail};
}
module.exports={CATBOX_MAX_BYTES,CATBOX_GIF_MAX_BYTES,CATBOX_ENDPOINT,cloudLimitFor,validateCloudUpload,parseCatboxResponse,multipartParts};
