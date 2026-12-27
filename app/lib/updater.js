'use strict';
// Auto-update plumbing. The feed and cache name are generated into app-update.yml
// by electron-builder from build.publish in package.json, so a build that was
// never configured for publishing simply reports "unconfigured" instead of failing.
const {app}=require('electron');
const fs=require('fs');
const path=require('path');

const CHECK_INTERVAL=6*60*60*1000;
const FIRST_CHECK_DELAY=12*1000;
// Auto-update is deliberately OFF until a real release exists. The configured feed
// is only a placeholder, so leaving it live makes CHECK UPDATES a dead button that
// always reports "no releases". Flip this to true after publishing the installer and
// latest.yml to the URL in app-update.yml; no other code needs to change.
const AUTO_UPDATE_ENABLED=false;

function notesText(notes){
  if(!notes)return '';
  if(Array.isArray(notes))return notes.filter(Boolean).map(n=>`${n.version?`v${n.version}: `:''}${String(n.note||'')}`).join('\n').trim();
  return String(notes).replace(/<br\s*\/?>/gi,'\n').replace(/<\/(p|li|div|h\d)>/gi,'\n').replace(/<[^>]+>/g,'').replace(/\n{3,}/g,'\n\n').trim();
}

function friendlyUpdateError(error){
  const text=String((error&&error.message)||error||'Update check failed.');
  if(/cannot find channel/i.test(text)||/\b404\b/.test(text))return {state:'empty',error:'No release has been published to the update feed yet.'};
  if(/\b(ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_RESET)\b/i.test(text))return {state:'error',error:'Could not reach the update server. Check your connection and try again.'};
  return {state:'error',error:text};
}

function createUpdater({onStatus,onReady,onError}={}){
  const status={state:AUTO_UPDATE_ENABLED?(app.isPackaged?'idle':'dev'):'dev',version:null,notes:'',percent:0,error:null};
  const push=patch=>{Object.assign(status,patch);try{onStatus&&onStatus({...status})}catch{}};
  let autoUpdater=null,checking=false,timer=null;
  if(AUTO_UPDATE_ENABLED&&app.isPackaged){
    const feed=path.join(process.resourcesPath||'','app-update.yml');
    if(fs.existsSync(feed)){
      try{autoUpdater=require('electron-updater').autoUpdater}catch{status.state='unconfigured'}
    }else status.state='unconfigured';
  }
  if(autoUpdater){
    // Keep updater internals from writing raw stack traces to stderr. All update state,
    // including friendly errors, is still pushed to the dashboard through onStatus.
    autoUpdater.logger=null;
    autoUpdater.autoDownload=true;
    autoUpdater.autoInstallOnAppQuit=true;
    autoUpdater.allowPrerelease=false;
    autoUpdater.on('checking-for-update',()=>push({state:'checking',error:null}));
    autoUpdater.on('update-available',info=>push({state:'available',version:info.version,notes:notesText(info.releaseNotes),percent:0}));
    autoUpdater.on('update-not-available',info=>push({state:'current',version:(info&&info.version)||app.getVersion(),percent:0,error:null}));
    autoUpdater.on('download-progress',p=>push({state:'downloading',percent:Math.max(0,Math.min(100,Math.round((p&&p.percent)||0)))}));
    autoUpdater.on('update-downloaded',info=>{
      push({state:'ready',version:info.version,notes:notesText(info.releaseNotes),percent:100,error:null});
      try{onReady&&onReady({...status})}catch(e){console.warn('Update ready handler failed:',e)}
    });
    autoUpdater.on('error',e=>{
      push(friendlyUpdateError(e));
      try{onError&&onError(e)}catch{}
    });
  }
  async function check(){
    if(!autoUpdater)return {...status};
    if(checking)return {...status};
    checking=true;
    try{await autoUpdater.checkForUpdates()}
    catch(e){push(friendlyUpdateError(e))}
    finally{checking=false}
    return {...status};
  }
  function start(){
    if(!autoUpdater||timer)return false;
    setTimeout(()=>check(),FIRST_CHECK_DELAY).unref?.();
    timer=setInterval(()=>check(),CHECK_INTERVAL);
    if(timer.unref)timer.unref();
    return true;
  }
  function install(){
    if(!autoUpdater||status.state!=='ready')return false;
    setImmediate(()=>autoUpdater.quitAndInstall(false,true));
    return true;
  }
  return {check,start,install,status:()=>({...status})};
}

module.exports={createUpdater,friendlyUpdateError,notesText,CHECK_INTERVAL,FIRST_CHECK_DELAY};
