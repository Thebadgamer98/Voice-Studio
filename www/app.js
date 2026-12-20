'use strict';
const $ = id => document.getElementById(id);
const A = window.Android || null;               // native bridge (only inside the APK)
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } };
const PFX = 'en-GB-Chirp3-HD-';
const DEFAULTS = { E: 'Leda', G: 'Enceladus', rate: 1.0 };   // the user's picks
const SAMPLE = 'Healey Mills, near Wakefield, opened on the twenty-third of July, nineteen sixty-three. It was designed to handle about four thousand wagons a day. By nineteen eighty-four, the hump averaged about a hundred. A hundred, against four thousand.';
const API = 'https://texttospeech.googleapis.com/v1';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const S = { filter: 'all', assign: null, cache: new Map(), audio: null, script: null, scriptName: '', last: null, busy: false };

/* ---------- small helpers ---------- */
const short = n => n.split('-').pop();
const key = () => $('key').value.trim();
const rate = () => +$('rate').value;
function msg(id, text, cls) { const e = $(id); e.className = 'msg' + (cls ? ' ' + cls : ''); e.textContent = text; }
function b64ToBytes(s) { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
function bytesToB64(u8) { let s = ''; const C = 0x8000; for (let i = 0; i < u8.length; i += C) s += String.fromCharCode.apply(null, u8.subarray(i, i + C)); return btoa(s); }
function pcmOf(wav) {
  let i = 12; const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  while (i + 8 <= wav.length) {
    const id = String.fromCharCode(wav[i], wav[i + 1], wav[i + 2], wav[i + 3]); let sz = dv.getUint32(i + 4, true);
    if (id === 'data') { sz = Math.min(sz, wav.length - i - 8); const c = wav.slice(i + 8, i + 8 + (sz & ~1)); return new Int16Array(c.buffer, 0, c.length >> 1); }
    i += 8 + sz + (sz & 1);
  }
  throw new Error('No audio data found in response');
}
function wavBlob(pcm, sr) {
  sr = sr || 24000; const n = pcm.length * 2, b = new ArrayBuffer(44 + n), d = new DataView(b);
  const w = (o, s) => { for (let k = 0; k < s.length; k++) d.setUint8(o + k, s.charCodeAt(k)); };
  w(0, 'RIFF'); d.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, sr, true); d.setUint32(28, sr * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, n, true);
  new Int16Array(b, 44).set(pcm); return new Blob([b], { type: 'audio/wav' });
}
function cat(parts) { let n = 0; parts.forEach(p => n += p.length); const o = new Int16Array(n); let k = 0; parts.forEach(p => { o.set(p, k); k += p.length; }); return o; }
const sil = s => new Int16Array(Math.round(24000 * s));
function blobBuf(b) { return b.arrayBuffer ? b.arrayBuffer() : new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsArrayBuffer(b); }); }
function readText(f) { return f.text ? f.text() : new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(f); }); }
const fmtDur = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const fmtMB = b => (b / 1048576).toFixed(1) + ' MB';
const safeName = t => (t || 'Podcast').replace(/[^\w ,.'()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Podcast';
const utf8len = s => new TextEncoder().encode(s).length;

/* ---------- state: key, rate, voices, script ---------- */
$('key').value = ls('vs_key') || '';
$('key').addEventListener('input', () => ls('vs_key', key()));
$('sample').value = SAMPLE;

(function () { let a = null; try { a = JSON.parse(ls('vs_assign') || 'null'); } catch (e) { }
  S.assign = (a && a.E && a.G) ? a : { E: PFX + DEFAULTS.E, G: PFX + DEFAULTS.G }; })();
$('rate').value = ls('vs_rate') || String(DEFAULTS.rate);
$('rv').textContent = rate().toFixed(2);

S.voices = Object.keys(CLIPS).map(f => ({ name: PFX + f.split('_')[0], ssmlGender: f.endsWith('_female') ? 'FEMALE' : 'MALE' }))
  .sort((a, b) => a.name.localeCompare(b.name));

/* ---------- script loading / parsing ---------- */
function normSpk(s) {
  s = String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
  if (['e', 'emma', 'host 1', 'host1', 'h1', '1'].includes(s)) return 'E';
  if (['g', 'george', 'host 2', 'host2', 'h2', '2'].includes(s)) return 'G';
  return null;
}
const nameBase = n => (n || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
function parseScript(raw, fname) {
  raw = String(raw).replace(/^\uFEFF/, '').trim();
  if (!raw) throw new Error('The script is empty.');
  const sc = { title: nameBase(fname) || 'Untitled episode', show: 'Voice Studio', sections: [] };
  if (raw[0] === '{' || raw[0] === '[') {
    let obj; try { obj = JSON.parse(raw); } catch (e) { throw new Error('That looks like JSON but does not parse: ' + e.message); }
    if (Array.isArray(obj)) obj = { sections: [{ title: '', lines: obj }] };
    const secs = obj.sections || (obj.lines ? [{ title: '', lines: obj.lines }] : null);
    if (!Array.isArray(secs)) throw new Error('The JSON needs a "sections" list (each with "lines").');
    if (obj.title) sc.title = obj.title; if (obj.show) sc.show = obj.show;
    secs.forEach((s, si) => {
      const lines = [];
      (s.lines || []).forEach((ln, li) => {
        let spk, tx;
        if (Array.isArray(ln)) { spk = normSpk(ln[0]); tx = ln[1]; }
        else if (ln && typeof ln === 'object') { spk = normSpk(ln.speaker || ln.spk || ln.s); tx = ln.text || ln.t; }
        if (!spk) throw new Error('Section ' + (si + 1) + ', line ' + (li + 1) + ': the speaker must be "E" (Emma) or "G" (George).');
        if (typeof tx !== 'string' || !tx.trim()) throw new Error('Section ' + (si + 1) + ', line ' + (li + 1) + ' has no text.');
        lines.push([spk, tx.trim()]);
      });
      if (lines.length) sc.sections.push({ id: s.id || ('s' + si), title: s.title || '', lines });
    });
  } else {
    let cur = null, last = null;
    const newSec = t => { cur = { id: 's' + sc.sections.length, title: t || '', lines: [] }; sc.sections.push(cur); last = null; };
    raw.split(/\r?\n/).forEach((ln, i) => {
      const s = ln.trim(); if (!s) return; let m;
      if ((m = s.match(/^#{1,6}\s*(.*)$/))) { newSec(m[1]); return; }
      if (!cur && (m = s.match(/^(title|show)\s*:\s*(.+)$/i))) { sc[m[1].toLowerCase()] = m[2].trim(); return; }
      if ((m = s.match(/^[*_]*\s*(emma|george|e|g|host\s*1|host\s*2|h1|h2)\s*[*_]*\s*[:\-\u2013\u2014]\s*[*_]*\s*(.+)$/i))) {
        if (!cur) newSec('');
        last = [normSpk(m[1]), m[2].trim()]; cur.lines.push(last); return;
      }
      if (last) { last[1] += ' ' + s; return; }
      throw new Error('Line ' + (i + 1) + ': start each line with "Emma:" or "George:".');
    });
    sc.sections = sc.sections.filter(s => s.lines.length);
  }
  if (!sc.sections.length) throw new Error('No lines found in that script.');
  return sc;
}
const allLines = () => { const L = []; S.script.sections.forEach((s, si) => s.lines.forEach(([spk, t], li) => L.push({ spk, t, first: li === 0, si }))); return L; };
function setScript(sc, name, persist) {
  S.script = sc; S.scriptName = name || '';
  if (persist !== false) { ls('vs_script', JSON.stringify(sc)); ls('vs_scriptname', name || ''); }
  const L = allLines(), chars = L.reduce((n, l) => n + l.t.length, 0), mins = chars / 15 / rate() / 60;
  $('scriptsum').innerHTML = '<b>' + esc(sc.title) + '</b><br>' + L.length + ' lines, ' + chars.toLocaleString() + ' characters, about ' + Math.max(1, Math.round(mins)) + ' min'
    + (name ? '<br>From: ' + esc(name) : '<br>Built-in sample script');
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
(function () {
  let loaded = false;
  try { const raw = ls('vs_script'); if (raw) { setScript(JSON.parse(raw), ls('vs_scriptname') || '', false); loaded = true; } } catch (e) { }
  if (!loaded) setScript(window.DEFAULT_SCRIPT, '', false);
})();
function useScriptText(raw, fname) {
  try { const sc = parseScript(raw, fname); setScript(sc, fname || 'pasted script'); msg('scriptmsg', 'Loaded: ' + sc.title + ' (' + allLines().length + ' lines).', 'ok'); }
  catch (e) { msg('scriptmsg', String(e.message || e), 'err'); }
}
$('upload').onclick = () => $('file').click();
$('file').onchange = async e => {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  try { useScriptText(await readText(f), f.name); } catch (err) { msg('scriptmsg', 'Could not read that file: ' + (err.message || err), 'err'); }
  e.target.value = '';
};
$('usepaste').onclick = () => useScriptText($('paste').value, 'pasted script');
$('resetscript').onclick = () => { ls('vs_script', null); ls('vs_scriptname', null); setScript(window.DEFAULT_SCRIPT, '', false); msg('scriptmsg', 'Back to the built-in Yard Gamble script.', 'ok'); };

/* ---------- Google TTS ---------- */
function splitText(t, max) {
  if (utf8len(t) <= max) return [t];
  const sents = t.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [t], out = []; let cur = '';
  for (const s of sents) {
    if (utf8len(s) > max) {
      if (cur.trim()) { out.push(cur.trim()); cur = ''; }
      let w = ''; for (const x of s.split(' ')) { if (utf8len(w + ' ' + x) > max) { out.push(w.trim()); w = x; } else w = w ? w + ' ' + x : x; }
      cur = w; continue;
    }
    if (utf8len(cur + s) > max) { out.push(cur.trim()); cur = s; } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
async function synthChunk(text, voice) {
  if (!key()) throw new Error('Paste your Google API key in step 1 first.');
  const ck = voice + '|' + rate().toFixed(2) + '|' + text; if (S.cache.has(ck)) return S.cache.get(ck);
  let lastErr;
  for (let t = 1; t <= 4; t++) {
    try {
      const ac = new AbortController(), to = setTimeout(() => ac.abort(), 30000); let r;
      try {
        r = await fetch(API + '/text:synthesize?key=' + encodeURIComponent(key()), {
          signal: ac.signal, method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: { text }, voice: { languageCode: 'en-GB', name: voice }, audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate: rate() } })
        });
      } finally { clearTimeout(to); }
      if (!r.ok) { const tx = await r.text(); const e = new Error('HTTP ' + r.status + ' - ' + tx.slice(0, 400)); e.status = r.status; throw e; }
      const j = await r.json(), pcm = pcmOf(b64ToBytes(j.audioContent)); S.cache.set(ck, pcm); return pcm;
    } catch (e) {
      lastErr = e.name === 'AbortError' ? new Error('Google did not answer within 30 seconds. Check your internet and that the key may use Cloud Text-to-Speech.')
        : (e instanceof TypeError ? new Error('Could not reach Google (offline, or the key is restricted). ' + e.message) : e);
      if (e.status && e.status < 500 && e.status !== 429) throw lastErr;
      if (t < 4) await sleep(2000 * t);
    }
  }
  throw lastErr;
}
async function synth(text, voice) {
  const parts = splitText(text, 4500), out = [];
  for (const p of parts) out.push(await synthChunk(p, voice));
  return out.length === 1 ? out[0] : cat(out);
}

/* ---------- audition ---------- */
function stopAudio() { if (S.audio) { try { S.audio.pause(); } catch (e) { } } }
function playSrc(src) { stopAudio(); const a = new Audio(src); S.audio = a; const p = a.play(); if (p && p.catch) p.catch(e => msg('smsg', 'Could not play: ' + e.message, 'err')); return a; }
function playPcm(pcm) { return playSrc(URL.createObjectURL(wavBlob(pcm))); }
function render() {
  const g = $('grid'); g.innerHTML = '';
  S.voices.filter(v => S.filter === 'all' || v.ssmlGender === S.filter).forEach(v => {
    const nm = short(v.name), d = document.createElement('div');
    d.className = 'v' + (S.assign.E === v.name ? ' e' : '') + (S.assign.G === v.name ? ' g' : '');
    d.innerHTML = '<div class="n">' + nm + (S.assign.E === v.name ? '<span class="tag">Emma</span>' : '') + (S.assign.G === v.name ? '<span class="tag">George</span>' : '')
      + '</div><div class="m">' + v.ssmlGender.toLowerCase() + '</div><div class="b"></div>';
    const b = d.querySelector('.b');
    const mk = (t, f) => { const x = document.createElement('button'); x.textContent = t; x.onclick = f; b.appendChild(x); return x; };
    mk('\u25B6 Play', async ev => {
      const bt = ev.currentTarget; bt.disabled = true; bt.textContent = '...'; msg('smsg', '');
      try {
        const clip = CLIPS[nm + (v.ssmlGender === 'FEMALE' ? '_female' : '_male')];
        if (clip && $('sample').value.trim() === SAMPLE && Math.abs(rate() - 1) < 0.005) playSrc(clip);
        else playPcm(await synth($('sample').value, v.name));
      } catch (e) { msg('smsg', String(e.message || e), 'err'); }
      bt.disabled = false; bt.textContent = '\u25B6 Play';
    });
    mk('Emma', () => assign('E', v.name)); mk('George', () => assign('G', v.name));
    g.appendChild(d);
  });
  $('sE').textContent = short(S.assign.E); $('sG').textContent = short(S.assign.G);
  $('vsum').textContent = 'Emma: ' + short(S.assign.E) + ' \u00B7 George: ' + short(S.assign.G);
}
function setVoicesOpen(o) { $('vbody').hidden = !o; $('vhead').classList.toggle('shut', !o); $('vsum').style.display = o ? 'none' : ''; ls('vs_voices_open', o ? '1' : '0'); }
$('vhead').onclick = () => setVoicesOpen($('vbody').hidden);
setVoicesOpen(ls('vs_voices_open') !== '0');
function assign(h, n) { S.assign[h] = n; ls('vs_assign', JSON.stringify(S.assign)); render(); }
document.querySelectorAll('#filterseg button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#filterseg button').forEach(x => x.classList.remove('on')); b.classList.add('on'); S.filter = b.dataset.f; render();
});
$('rate').oninput = () => { $('rv').textContent = rate().toFixed(2); ls('vs_rate', $('rate').value); setScript(S.script, S.scriptName, false); };
$('defaults').onclick = () => {
  S.assign = { E: PFX + DEFAULTS.E, G: PFX + DEFAULTS.G }; ls('vs_assign', JSON.stringify(S.assign));
  $('rate').value = String(DEFAULTS.rate); ls('vs_rate', $('rate').value); $('rv').textContent = rate().toFixed(2); render();
};

/* ---------- key test ---------- */
$('testkey').onclick = async () => {
  if (!key()) { msg('keymsg', 'Paste your key in the box first.', 'err'); return; }
  ls('vs_key', key()); msg('keymsg', 'Testing...');
  try {
    const r = await fetch(API + '/voices?languageCode=en-GB&key=' + encodeURIComponent(key()));
    if (!r.ok) throw new Error('HTTP ' + r.status + ' - ' + (await r.text()).slice(0, 400));
    const j = await r.json(), n = (j.voices || []).filter(v => v.name.includes('Chirp3-HD')).length;
    if (!n) throw new Error('No Chirp 3 HD en-GB voices came back. Is the Cloud Text-to-Speech API enabled for this key?');
    msg('keymsg', 'Key works. ' + n + ' British Chirp 3 HD voices available. Saved on this phone.', 'ok');
  } catch (e) { msg('keymsg', String(e.message || e) + (e instanceof TypeError ? '\nCould not reach Google (offline or blocked).' : ''), 'err'); }
};

/* ---------- native saving ---------- */
async function pushToNative(begin, append, end, blob) {
  const CH = 3 * 262144; let off = 0;
  const tok = begin();
  if (String(tok).startsWith('ERR')) throw new Error(String(tok));
  while (off < blob.size) {
    const buf = new Uint8Array(await blobBuf(blob.slice(off, off + CH)));
    const r = append(tok, bytesToB64(buf)); if (String(r).startsWith('ERR')) throw new Error(String(r));
    off += CH; await sleep(0);
  }
  return end(tok);
}
async function exportBlob(blob, name, mime, statusId) {
  if (!A) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); return; }
  msg(statusId, 'Saving ' + name + '...');
  try {
    const r = await pushToNative(() => A.exportBegin(name, mime), (t, c) => A.exportAppend(t, c), t => A.exportEnd(t), blob);
    if (String(r).startsWith('ERR')) throw new Error(String(r).slice(4));
    msg(statusId, 'Saved to Downloads: ' + String(r).replace(/^OK:/, ''), 'ok');
  } catch (e) { msg(statusId, 'Could not save: ' + (e.message || e), 'err'); }
}

/* ---------- output format ---------- */
S.fmt = ls('vs_fmt') === 'wav' ? 'wav' : 'mp3';
function setFmt(f) { S.fmt = f; ls('vs_fmt', f); document.querySelectorAll('#fmtseg button').forEach(b => b.classList.toggle('on', b.dataset.fmt === f)); }
document.querySelectorAll('#fmtseg button').forEach(b => b.onclick = () => setFmt(b.dataset.fmt));
setFmt(S.fmt);

/* ---------- build ---------- */
const BUILD_LABEL = 'Build the full podcast';
function setBusy(b) { S.busy = b; $('build').disabled = b; $('prev').disabled = b; if (!b) $('build').textContent = BUILD_LABEL; if (A && A.keepAwake) A.keepAwake(b); }
function bar(p) { const b = $('bar'); b.hidden = false; b.firstElementChild.style.width = (p * 100).toFixed(1) + '%'; }
function btn(t) { if (S.busy) $('build').textContent = t; }

$('prev').onclick = async () => {
  if (S.busy) return; setBusy(true); msg('bmsg', 'Rendering preview...');
  try {
    const L = allLines().slice(0, 4), parts = [sil(.3)]; let prev = null;
    for (const l of L) { if (prev) parts.push(sil(prev === l.spk ? 0.28 : 0.42)); parts.push(await synth(l.t, S.assign[l.spk])); prev = l.spk; }
    playPcm(cat(parts)); msg('bmsg', 'Playing the first four lines with ' + short(S.assign.E) + ' and ' + short(S.assign.G) + '.');
  } catch (e) { msg('bmsg', String(e.message || e), 'err'); }
  setBusy(false);
};

// Build the worker from a Blob (lame + worker code inlined) so it does not depend on the host serving worker scripts.
async function makeWorker() {
  try {
    const [lame, wk] = await Promise.all([fetch('lame.min.js').then(r => r.text()), fetch('mp3worker.js').then(r => r.text())]);
    return new Worker(URL.createObjectURL(new Blob([wk.replace("importScripts('lame.min.js');", lame)], { type: 'application/javascript' })));
  } catch (e) { return new Worker('mp3worker.js'); }
}
async function encodeMp3(pcm, onProg) {
  const w = await makeWorker();
  return new Promise((res, rej) => {
    w.onerror = e => { w.terminate(); rej(new Error('MP3 encoder failed: ' + (e.message || 'worker error'))); };
    w.onmessage = ev => {
      const m = ev.data;
      if (m.type === 'progress') onProg(m.done / m.total);
      else if (m.type === 'done') { w.terminate(); res(new Blob(m.parts, { type: 'audio/mpeg' })); }
      else if (m.type === 'error') { w.terminate(); rej(new Error(m.message)); }
    };
    w.postMessage({ cmd: 'init', rate: 24000, kbps: 96, total: pcm.length });
    const N = 1152 * 400;
    for (let i = 0; i < pcm.length; i += N) { const c = pcm.slice(i, i + N); w.postMessage({ cmd: 'pcm', buf: c.buffer }, [c.buffer]); }
    w.postMessage({ cmd: 'finish' });
  });
}

$('build').onclick = async () => {
  if (S.busy) return;
  if (!key()) { msg('bmsg', 'Paste your Google API key in step 1 first.', 'err'); window.scrollTo(0, 0); return; }
  const L = allLines(), chars = L.reduce((n, l) => n + l.t.length, 0), voices = { E: short(S.assign.E), G: short(S.assign.G) };
  setBusy(true); $('out').innerHTML = ''; S.last = null;
  msg('bmsg', 'Rendering ' + L.length + ' lines (' + chars.toLocaleString() + ' characters)...'); bar(0);
  try {
    const res = new Array(L.length); let done = 0, next = 0;
    const worker = async () => { while (next < L.length) { const i = next++; res[i] = await synth(L[i].t, S.assign[L[i].spk]); done++; bar(done / L.length * .7); msg('bmsg', 'Rendered ' + done + ' of ' + L.length + ' lines...'); btn('Rendering ' + done + ' / ' + L.length); } };
    await Promise.all([worker(), worker(), worker()]);
    const parts = [sil(.8)]; let prev = null, psi = null;
    L.forEach((l, i) => { if (prev !== null) parts.push(sil(l.si !== psi ? 0.9 : (prev === l.spk ? 0.28 : 0.42))); parts.push(res[i]); prev = l.spk; psi = l.si; });
    parts.push(sil(1.5));
    const pcm = cat(parts), secs = pcm.length / 24000, mm = fmtDur(secs);
    res.length = 0; parts.length = 0;
    let audio;
    if (S.fmt === 'mp3') {
      msg('bmsg', 'Rendered ' + L.length + ' lines, ' + mm + ' long. Making the MP3...');
      audio = await encodeMp3(pcm, f => { bar(.7 + f * .25); msg('bmsg', 'Making the MP3... ' + Math.round(f * 100) + '%'); btn('MP3 ' + Math.round(f * 100) + '%'); });
    } else { msg('bmsg', 'Rendered ' + L.length + ' lines, ' + mm + ' long. Making the WAV...'); btn('Making WAV...'); await sleep(30); audio = wavBlob(pcm); }
    S.last = { pcm, audio, fmt: S.fmt, title: S.script.title, show: S.script.show, secs };
    let saved = '';
    if (A && A.libBegin) {
      bar(.96); msg('bmsg', 'Saving to your Library...'); btn('Saving...');
      const id = 'ep' + Date.now().toString(36);
      const meta = { id, title: S.script.title, show: S.script.show || '', secs: Math.round(secs), lines: L.length, fmt: S.fmt, voices: voices.E + ' & ' + voices.G, rate: rate(), created: new Date().toISOString() };
      const r = await pushToNative(() => { const x = A.libBegin(id); return String(x).startsWith('ERR') ? x : id; }, (t, c) => A.libAppend(t, c), t => A.libEnd(t, JSON.stringify(meta)), audio);
      if (String(r).startsWith('ERR')) throw new Error(String(r).slice(4));
      S.last.id = id; saved = ' Saved to your Library.';
    }
    bar(1); showResult(mm, saved);
  } catch (e) { msg('bmsg', String(e.message || e) + '\nLines already rendered are kept, so tapping Build again carries on.', 'err'); }
  setBusy(false);
};

function showResult(mm, saved) {
  const L = S.last, url = URL.createObjectURL(L.audio), other = L.fmt === 'mp3' ? 'wav' : 'mp3';
  msg('bmsg', 'Done: ' + mm + ' long, ' + fmtMB(L.audio.size) + ' ' + L.fmt.toUpperCase() + '.' + (saved || ''), 'ok');
  $('out').innerHTML = '<audio controls src="' + url + '"></audio><div class="row" style="margin-top:10px">'
    + '<div class="fit"><button class="primary" id="dlmain">Save ' + L.fmt.toUpperCase() + ' to Downloads</button></div>'
    + '<div class="fit"><button id="dlalt">Save ' + other.toUpperCase() + ' to Downloads</button></div>'
    + (A ? '<div class="fit"><button id="golib">Open Library</button></div>' : '') + '</div><div class="msg" id="dlmsg"></div>';
  const base = safeName(L.show + ' - ' + L.title), mime = { mp3: 'audio/mpeg', wav: 'audio/wav' };
  $('dlmain').onclick = () => exportBlob(L.audio, base + '.' + L.fmt, mime[L.fmt], 'dlmsg');
  $('dlalt').onclick = async () => {
    $('dlalt').disabled = true; msg('dlmsg', 'Making the ' + other.toUpperCase() + '...'); await sleep(30);
    try {
      if (!L.alt) L.alt = other === 'wav' ? wavBlob(L.pcm) : await encodeMp3(L.pcm, f => msg('dlmsg', 'Making the MP3... ' + Math.round(f * 100) + '%'));
      await exportBlob(L.alt, base + '.' + other, mime[other], 'dlmsg');
    } catch (e) { msg('dlmsg', String(e.message || e), 'err'); }
    $('dlalt').disabled = false;
  };
  if ($('golib')) $('golib').onclick = () => showPage('lib');
}

/* ---------- library ---------- */
const lp = $('lp'); let nowId = null, lastSave = 0;
const SPEEDS = [1, 1.25, 1.5, 1.75, 2];
(function () { const w = $('speeds'); w.style.display = 'flex'; w.style.gap = '6px';
  SPEEDS.forEach(s => { const b = document.createElement('button'); b.textContent = s + 'x'; b.dataset.s = s; b.onclick = () => setSpeed(s); w.appendChild(b); });
  setSpeed(+ls('vs_speed') || 1); })();
function setSpeed(s) { ls('vs_speed', s); lp.defaultPlaybackRate = s; lp.playbackRate = s; document.querySelectorAll('#speeds button').forEach(b => b.classList.toggle('on', +b.dataset.s === s)); }
$('back15').onclick = () => { lp.currentTime = Math.max(0, lp.currentTime - 15); };
$('fwd30').onclick = () => { lp.currentTime = Math.min(lp.duration || 1e9, lp.currentTime + 30); };
lp.addEventListener('timeupdate', () => { if (nowId && Date.now() - lastSave > 3000) { lastSave = Date.now(); ls('vs_pos_' + nowId, lp.currentTime); } });
lp.addEventListener('ended', () => { if (nowId) ls('vs_pos_' + nowId, null); });
lp.addEventListener('pause', () => { if (nowId && lp.currentTime) ls('vs_pos_' + nowId, lp.currentTime); });

function libList() { if (!A || !A.libList) return null; try { return JSON.parse(A.libList()); } catch (e) { return []; } }
function renderLib() {
  const box = $('eps'); box.innerHTML = '';
  const eps = libList();
  if (eps === null) { box.innerHTML = '<div class="card">The Library is only available in the Android app. In a browser, use the download buttons after building.</div>'; return; }
  if (!eps.length) { box.innerHTML = '<div class="card">Nothing here yet. Build a podcast in the Studio tab and it appears here.</div>'; return; }
  eps.forEach(ep => {
    const d = document.createElement('div'); d.className = 'ep' + (ep.id === nowId ? ' now' : '');
    const when = ep.created ? new Date(ep.created).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    const pos = +ls('vs_pos_' + ep.id) || 0;
    d.innerHTML = '<div class="t">' + esc(ep.title) + '</div><div class="m">' + fmtDur(ep.secs || 0) + ' \u00B7 ' + fmtMB(ep.size || 0) + ' ' + (ep.fmt || 'mp3').toUpperCase() + ' \u00B7 ' + esc(when) + (ep.voices ? ' \u00B7 ' + esc(ep.voices) : '')
      + (pos > 5 ? ' \u00B7 resume at ' + fmtDur(pos) : '') + '</div><div class="b"></div>';
    const b = d.querySelector('.b');
    const mk = (t, f, cls) => { const x = document.createElement('button'); x.textContent = t; if (cls) x.className = cls; x.onclick = f; b.appendChild(x); return x; };
    mk('\u25B6 Play', () => playEp(ep), 'primary');
    mk('Save to Downloads', async ev => {
      const bt = ev.currentTarget; bt.disabled = true; msg('libmsg', 'Saving...'); await sleep(30);
      const r = String(A.libExport(ep.id, safeName(ep.show ? ep.show + ' - ' + ep.title : ep.title) + '.' + (ep.fmt || 'mp3')));
      msg('libmsg', r.startsWith('OK:') ? 'Saved to Downloads: ' + r.slice(3) : 'Could not save: ' + r.replace(/^ERR:?\s*/, ''), r.startsWith('OK:') ? 'ok' : 'err'); bt.disabled = false;
    });
    const del = mk('Delete', () => {
      if (!del.classList.contains('arm')) { del.classList.add('arm'); del.textContent = 'Tap again to delete'; setTimeout(() => { del.classList.remove('arm'); del.textContent = 'Delete'; }, 3000); return; }
      if (nowId === ep.id) { lp.pause(); lp.removeAttribute('src'); lp.load(); nowId = null; $('player').hidden = true; }
      A.libDelete(ep.id); ls('vs_pos_' + ep.id, null); renderLib();
    }, 'danger');
    box.appendChild(d);
  });
}
function playEp(ep) {
  nowId = ep.id; $('player').hidden = false; $('nowtitle').textContent = ep.title;
  const pos = +ls('vs_pos_' + ep.id) || 0;
  lp.src = '/lib/' + ep.id + '.' + (ep.fmt || 'mp3');
  lp.addEventListener('loadedmetadata', function f() { lp.removeEventListener('loadedmetadata', f); if (pos > 5 && pos < (lp.duration || 1e9) - 5) lp.currentTime = pos; lp.playbackRate = +ls('vs_speed') || 1; }, { once: true });
  const p = lp.play(); if (p && p.catch) p.catch(e => msg('libmsg', 'Could not play: ' + e.message, 'err'));
  try { if (navigator.mediaSession) navigator.mediaSession.metadata = new MediaMetadata({ title: ep.title, artist: ep.show || 'Voice Studio' }); } catch (e) { }
  renderLib(); window.scrollTo(0, 0);
}

/* ---------- tabs ---------- */
function showPage(p) {
  $('pg-studio').hidden = p !== 'studio'; $('pg-lib').hidden = p !== 'lib'; $('buildrow').hidden = p !== 'studio'; if (p !== 'studio' && !S.busy) $('bar').hidden = true;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.pg === p));
  if (p === 'lib') renderLib(); window.scrollTo(0, 0);
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showPage(b.dataset.pg));
window.vsBack = () => { if (!$('pg-lib').hidden) { showPage('studio'); return true; } return false; };

/* ---------- app updates (GitHub Releases) ---------- */
const REPO = 'Thebadgamer98/voice-studio';
let VER = null; try { if (A && A.appVersion) VER = JSON.parse(A.appVersion()); } catch (e) { }
$('verline').textContent = 'Voice Studio ' + (VER ? 'v' + VER.name + ' (build ' + VER.code + ')' : '(browser preview)');
const verNums = s => (String(s).match(/\d+/g) || []).map(Number);
function newer(a, b) { const x = verNums(a), y = verNums(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; } return false; }
async function latestRelease() {
  const r = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('GitHub answered HTTP ' + r.status);
  const j = await r.json(), asset = (j.assets || []).find(a => /\.apk$/i.test(a.name));
  return { tag: j.tag_name || '', notes: j.body || '', url: asset && asset.browser_download_url, size: asset && asset.size };
}
async function checkUpdate(manual) {
  if (manual) msg('updmsg', 'Checking GitHub...');
  try {
    const rel = await latestRelease();
    if (!rel) { if (manual) msg('updmsg', 'No release has been published on GitHub yet.'); return; }
    if (VER && !newer(rel.tag, VER.name)) { if (manual) msg('updmsg', 'You are up to date (v' + VER.name + ').', 'ok'); return; }
    if (!rel.url) { if (manual) msg('updmsg', 'Release ' + rel.tag + ' has no APK attached.', 'err'); return; }
    showUpdate(rel);
  } catch (e) { if (manual) msg('updmsg', 'Could not check: ' + (e.message || e), 'err'); }
}
function showUpdate(rel) {
  const b = $('updbanner'); b.hidden = false;
  b.innerHTML = '<b>Update available: ' + esc(rel.tag) + '</b>' + (rel.size ? ' (' + fmtMB(rel.size) + ')' : '') + '<div class="row" style="margin-top:8px"><div class="fit"><button class="primary" id="doupd">Download &amp; install</button></div></div><div class="msg" id="upst"></div>';
  msg('updmsg', 'Update available: ' + rel.tag, 'ok');
  $('doupd').onclick = () => runUpdate(rel);
}
async function runUpdate(rel) {
  if (!A || !A.updateDownload) { msg('upst', 'In-app install only works inside the Android app. Download the APK from the GitHub release page.', 'err'); return; }
  $('doupd').disabled = true; msg('upst', 'Starting download...');
  const r = String(A.updateDownload(rel.url)); if (r.startsWith('ERR')) { msg('upst', r.slice(4), 'err'); $('doupd').disabled = false; return; }
  for (;;) {
    await sleep(500); let s; try { s = JSON.parse(A.updateStatus()); } catch (e) { continue; }
    if (s.state === 'downloading') msg('upst', 'Downloading... ' + (s.total ? Math.round(s.done / s.total * 100) + '% of ' + fmtMB(s.total) : fmtMB(s.done)));
    else if (s.state === 'ready') { msg('upst', 'Downloaded. Handing over to Android...'); const x = String(A.updateInstall()); if (x.startsWith('ERR')) { msg('upst', x.slice(4), 'err'); $('doupd').disabled = false; return; } }
    else if (s.state === 'confirm') msg('upst', 'Confirm the install in the Android prompt. If it asks, allow installs from this app first, then tap Download & install again.');
    else if (s.state === 'failed') { msg('upst', 'Update failed: ' + s.msg, 'err'); $('doupd').disabled = false; return; }
    else if (s.state === 'done') { msg('upst', 'Installed.', 'ok'); return; }
  }
}
$('chkupd').onclick = () => checkUpdate(true);
if (A) setTimeout(() => { const d = new Date().toISOString().slice(0, 10); if (ls('vs_updchk') !== d) { ls('vs_updchk', d); checkUpdate(false); } }, 1500);

render();
if (key()) msg('keymsg', 'Key saved on this phone. Tap "Save & test key" to check it.');
