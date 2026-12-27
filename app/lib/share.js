'use strict';
// Discord free (no Nitro) upload limit: 20 MB per file since August 2026
// (Discord File Attachments FAQ; was 10 MB Sep 2024–Aug 2026, 25 MB before).
// We target 19 MiB = 19,922,944 bytes, safely under 20 MB however Discord
// counts it, and verify the real output size before calling it Discord-ready.
const {estimateOutput}=require('./clip-utils');
const DISCORD_FREE_LIMIT_MB=20;
const DISCORD_TARGET_MB=19;
const DISCORD_TARGET_BYTES=DISCORD_TARGET_MB*1048576;
function planDiscordShare(durationSec){
  const duration=Math.max(1,Math.round(+durationSec||60));
  const o=estimateOutput(duration,DISCORD_TARGET_MB);
  return {...o,duration,targetMB:DISCORD_TARGET_MB,limitMB:DISCORD_FREE_LIMIT_MB,
    label:`Discord-ready file (under ${DISCORD_FREE_LIMIT_MB} MB — no Nitro needed)`};
}
function fitsDiscordFree(bytes){
  const b=Number(bytes);
  return Number.isFinite(b)&&b>0&&b<=DISCORD_TARGET_BYTES;
}
// Bounded proportional retry: measured overshoot -> lower bitrate, never below
// a floor where audio+video stop being watchable. Pure for unit tests.
function nextRetryKbps(currentKbps,actualBytes,targetBytes=DISCORD_TARGET_BYTES){
  const cur=Math.max(75,Math.floor(+currentKbps||75));
  const size=Number(actualBytes);
  if(!Number.isFinite(size)||size<=targetBytes)return cur;
  return Math.max(75,Math.floor(cur*Math.min(0.95,Math.max(0.5,(targetBytes*0.92)/size))));
}
function discordReadyLabel(bytes){
  if(!fitsDiscordFree(bytes))return '';
  return `${(bytes/1048576).toFixed(1)} MB — fits Discord free, no Nitro`;
}
function shareStateLabel(state,bytes){
  if(state==='compressing')return 'Compressing for Discord…';
  if(state==='uploading')return 'Uploading share link…';
  if(state==='ready')return discordReadyLabel(bytes)||'Discord-ready file is ready';
  if(state==='link')return 'Share link ready — copied';
  return 'Share this clip';
}
module.exports={DISCORD_FREE_LIMIT_MB,DISCORD_TARGET_MB,DISCORD_TARGET_BYTES,planDiscordShare,fitsDiscordFree,nextRetryKbps,discordReadyLabel,shareStateLabel};
