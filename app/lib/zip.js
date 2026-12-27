'use strict';
// Minimal stored (no compression) ZIP writer. Video is already compressed, so
// a ZIP barely shrinks a clip — the point is exact-original transport, and
// splitting that ZIP into Discord-sized parts. Stored entries keep this
// dependency-free and byte-exact: unzip restores the original bit for bit.
const CRC_TABLE=(()=>{const t=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c}return t})();
function crc32(buf){let c=0xffffffff;for(let i=0;i<buf.length;i++)c=CRC_TABLE[(c^buf[i])&0xff]^(c>>>8);return (c^0xffffffff)>>>0}
function zipStored(filename,data){
  const name=Buffer.from(String(filename||'clip').replace(/[\\/]/g,'_'),'utf8');
  const crc=crc32(data),size=data.length;
  const local=Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x0800,6);
  local.writeUInt16LE(0,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(size,18);local.writeUInt32LE(size,22);
  local.writeUInt16LE(name.length,26);
  const central=Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
  central.writeUInt16LE(0x0800,8);central.writeUInt32LE(crc,16);central.writeUInt32LE(size,20);central.writeUInt32LE(size,24);
  central.writeUInt16LE(name.length,28);
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
  end.writeUInt32LE(46+name.length,12);end.writeUInt32LE(30+name.length+size,16);
  return Buffer.concat([local,name,data,central,name,end]);
}
// Extract the single stored entry (used by tests to prove byte-exact restore).
function unzipStored(zip){
  if(zip.readUInt32LE(0)!==0x04034b50)throw Error('Not a ZIP file');
  const method=zip.readUInt16LE(8),size=zip.readUInt32LE(18),nameLen=zip.readUInt16LE(26),extraLen=zip.readUInt16LE(28);
  if(method!==0)throw Error('Only stored ZIP entries are supported');
  const start=30+nameLen+extraLen;
  return {name:zip.slice(30,30+nameLen).toString('utf8'),data:zip.slice(start,start+size),crc:zip.readUInt32LE(14)};
}
function splitParts(buffer,partBytes){
  const limit=Math.max(1024,Math.floor(partBytes)||1024),parts=[];
  for(let i=0;i<buffer.length;i+=limit)parts.push(buffer.slice(i,i+limit));
  return parts.length?parts:[Buffer.alloc(0)];
}
function partName(base,index,total){
  return total<=1?base:`${base}.${String(index+1).padStart(3,'0')}`;
}
function rejoinNote(zipName,partCount){
  return [
    'Wicked Clips — full quality, exact original',
    '',
    `This clip was split into ${partCount} part(s) so each file fits Discord free (under 20 MB, no Nitro).`,
    'To get the full-quality clip back:',
    `1. Download ALL parts (${zipName}.001, .002, ... ) into the same folder.`,
    `2. Open ${zipName}.001 with 7-Zip or WinRAR (right-click → Open with). It rejoins the parts automatically.`,
    `3. Extract the clip inside — it is byte-for-byte the original, nothing was compressed away.`,
    '',
    'Missing even one part means it cannot be opened, so send every part.',
  ].join('\r\n');
}
module.exports={crc32,zipStored,unzipStored,splitParts,partName,rejoinNote};
