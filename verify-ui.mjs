'use strict';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function connect(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find(p => p.title.includes('Capture Studio'));
  if (!page) throw new Error('dashboard not found');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const events = [];
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) events.push(m); };
  const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  return { ev, events, ws };
}
async function main() {
  const { ev, events, ws } = await connect(9224);
  const info = await ev(`(() => ({
    title: document.title,
    emblem: document.querySelector('.logo-emblem')?.textContent.trim(),
    crown: document.querySelector('.rail-crown')?.textContent.trim(),
    words: document.querySelector('.logo-words')?.textContent.trim(),
    disk: document.getElementById('diskStatus')?.textContent.trim(),
    renameBtn: !!document.getElementById('renameSelected'),
    hasAero: /aero/i.test(document.body.innerText)
  }))()`);
  console.log('UI:', JSON.stringify(info));
  const st = await ev(`window.wicked.state().then(s=>({recording:s.recording,ffmpegPresent:s.ffmpegPresent,encoder:s.encoder,diskFreeMB:s.diskFreeMB,libraryMB:s.libraryMB}))`);
  console.log('STATE:', JSON.stringify(st));
  console.log('SAVE:', JSON.stringify(await ev(`window.wicked.save().then(r=>({ok:true,r}),e=>({error:e.message}))`)));
  await sleep(9000);
  const clips = await ev(`window.wicked.clips()`);
  console.log('CLIPS:', JSON.stringify(clips.map(c=>({name:c.name,size:c.size}))));
  if (clips?.length) {
    console.log('RENAME:', JSON.stringify(await ev(`window.wicked.renameClip(${JSON.stringify(clips[0].id)},'Packed Test Clip').then(r=>({ok:true,r}),e=>({error:e.message}))`)));
    console.log('AFTER:', JSON.stringify((await ev(`window.wicked.clips()`)).map(c=>c.name)));
  }
  const errs = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params?.exceptionDetails?.text);
  console.log('EXCEPTIONS:', JSON.stringify(errs));
  ws.close();
}
main().catch(e => { console.error(e); process.exitCode = 1; });
