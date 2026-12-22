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
// A script copied from a chat often arrives inside a ```json fence: take what is inside it.
function stripFence(t) { t = String(t).trim(); if (/^[{\[]/.test(t)) return t; const m = t.match(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```/); return m ? m[1] : t; }
function parseScript(raw, fname) {
  raw = stripFence(String(raw).replace(/^\uFEFF/, '')).trim();
  if (!raw) throw new Error('The script is empty.');
  const sc = { title: nameBase(fname) || 'Untitled episode', show: 'Voice Studio', sections: [] };
  if (raw[0] === '{' || raw[0] === '[') {
    let obj; try { obj = JSON.parse(raw); } catch (e) { throw new Error('That looks like JSON but does not parse: ' + e.message + (/position (19\d{3}|20\d{3})\b/.test(e.message) ? ' The text seems to have been cut off near 20,000 characters. Tap "Paste from clipboard" instead, or use Upload script.' : '')); }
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
const linesOf = sc => { const L = []; sc.sections.forEach((s, si) => s.lines.forEach(([spk, t], li) => L.push({ spk, t, first: li === 0, si, title: s.title || '' }))); return L; };
const allLines = () => linesOf(S.script);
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
function useScriptText(raw, fname, fromLib) {
  try { const sc = parseScript(raw, fname); setScript(sc, fname || 'pasted script'); if (!fromLib) saveToScriptLibrary(sc, raw); msg('scriptmsg', (fromLib ? 'Loaded from library: ' : 'Loaded and saved to your script library: ') + sc.title + ' (' + allLines().length + ' lines).', 'ok'); }
  catch (e) { msg('scriptmsg', String(e.message || e), 'err'); }
}
$('upload').onclick = () => $('file').click();
$('file').onchange = async e => {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  try { useScriptText(await readText(f), f.name); } catch (err) { msg('scriptmsg', 'Could not read that file: ' + (err.message || err), 'err'); }
  e.target.value = '';
};
$('usepaste').onclick = () => useScriptText($('paste').value, 'pasted script');
// Long scripts: the keyboard can cut a paste off (about 20,000 characters). Take the text straight from the paste event
// or from the clipboard itself, which have no such limit.
$('paste').addEventListener('paste', e => {
  const t = e.clipboardData && e.clipboardData.getData('text');
  if (t && t.length > 15000) { e.preventDefault(); $('paste').value = t; msg('scriptmsg', 'Pasted ' + t.length.toLocaleString() + ' characters. Tap "Use pasted script".', 'ok'); }
});
$('pasteclip').onclick = async () => {
  let t = '';
  try { if (A && A.clipText) t = String(A.clipText()); else if (navigator.clipboard && navigator.clipboard.readText) t = await navigator.clipboard.readText(); } catch (e) { }
  if (!t) { msg('scriptmsg', 'The clipboard is empty. Copy the script first, then tap this.', 'err'); return; }
  $('paste').value = t; useScriptText(t, 'pasted script');
};
$('resetscript').onclick = () => { ls('vs_script', null); ls('vs_scriptname', null); setScript(window.DEFAULT_SCRIPT, '', false); msg('scriptmsg', 'Back to the built-in Yard Gamble script.', 'ok'); };

/* ---------- scripts library ---------- */
let SCR = [];
const scrTitle = f => f.replace(/\.(json|txt)$/i, '');
function scriptsList() { if (!A || !A.scriptList) return []; try { return JSON.parse(A.scriptList()); } catch (e) { return []; } }
function saveToScriptLibrary(sc, raw) {
  if (!A || !A.scriptSave || !raw) return;
  try { A.scriptSave((sc.show ? sc.show + ' - ' : '') + sc.title, raw); renderScripts(); } catch (e) { }
}
function renderScripts() {
  const box = $('scrlist'); if (!box) return;
  SCR = scriptsList().sort((a, b) => (b.mtime || 0) - (a.mtime || 0) || a.file.localeCompare(b.file));
  $('scrcount').textContent = SCR.length ? ' (' + SCR.length + ')' : '';
  box.innerHTML = SCR.length ? '' : '<div class="sub">No saved scripts yet. Scripts you upload or paste are saved here automatically.</div>';
  SCR.forEach(s => {
    const row = document.createElement('div'); row.className = 'row'; row.style.margin = '6px 0';
    row.innerHTML = '<div class="fit"><button class="scruse" style="text-align:left;width:100%">' + esc(scrTitle(s.file)) + (s.where === 'folder' ? ' <span class="sub">(folder)</span>' : '') + '</button></div><div><button class="scrdel">Delete</button></div>';
    row.querySelector('.scruse').onclick = () => {
      const r = String(A.scriptRead(s.file));
      if (r.startsWith('ERR')) return msg('scriptmsg', r.slice(4), 'err');
      useScriptText(r.slice(3), s.file, true);
      window.scrollTo(0, 0);
    };
    const d = row.querySelector('.scrdel'); let armed = 0;
    d.onclick = () => {
      if (!armed) { armed = 1; d.textContent = 'Tap again'; setTimeout(() => { armed = 0; d.textContent = 'Delete'; }, 3000); return; }
      A.scriptDelete(s.file); renderScripts();
    };
    box.appendChild(row);
  });
}
if (A && A.scriptList) {
  $('scrbox').hidden = false;
  $('scrbox').addEventListener('toggle', () => { if ($('scrbox').open) { renderScripts(); try { A.scanStart(); let n = 0; const iv = setInterval(() => { try { const r = JSON.parse(A.scanResult()); if (r.state !== 'working' || ++n > 40) { clearInterval(iv); renderScripts(); } } catch (e) { clearInterval(iv); } }, 500); } catch (e) { } } });
  renderScripts();
}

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
// At most four requests to Google at a time, shared by every podcast being built.
let apiBusy = 0; const apiQ = [];
function apiAcquire() { return new Promise(res => { if (apiBusy < 4) { apiBusy++; res(); } else apiQ.push(res); }); }
function apiRelease() { const n = apiQ.shift(); if (n) n(); else apiBusy--; }
async function synthChunk(text, voice, rt) {
  if (!key()) throw new Error('Paste your Google API key in step 1 first.');
  if (rt == null) rt = rate();
  const ck = voice + '|' + rt.toFixed(2) + '|' + text; if (S.cache.has(ck)) return S.cache.get(ck);
  let lastErr;
  for (let t = 1; t <= 4; t++) {
    try {
      await apiAcquire(); const ac = new AbortController(), to = setTimeout(() => ac.abort(), 30000); let r;
      try {
        r = await fetch(API + '/text:synthesize?key=' + encodeURIComponent(key()), {
          signal: ac.signal, method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: { text }, voice: { languageCode: 'en-GB', name: voice }, audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate: rt } })
        });
      } finally { clearTimeout(to); apiRelease(); }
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
async function synth(text, voice, rt) {
  const parts = splitText(text, 4500), out = [];
  for (const p of parts) out.push(await synthChunk(p, voice, rt));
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
  if (!A || !A.exportBegin) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); if (statusId) msg(statusId, 'Downloaded ' + name, 'ok'); return; }
  msg(statusId, 'Saving ' + name + '...');
  try {
    const r = await pushToNative(() => A.exportBegin(name, mime), (t, c) => A.exportAppend(t, c), t => A.exportEnd(t), blob);
    if (String(r).startsWith('ERR')) throw new Error(String(r).slice(4));
    msg(statusId, 'Saved to Downloads: ' + String(r).replace(/^OK:/, ''), 'ok');
  } catch (e) { msg(statusId, 'Could not save: ' + (e.message || e), 'err'); }
}

/* ---------- output format ---------- */
S.fmt = (window.VS_DESKTOP ? ['wav'] : ['wav', 'm4a']).includes(ls('vs_fmt')) ? ls('vs_fmt') : 'mp3';
S.kbps = [24, 32, 48].includes(+ls('vs_kbps')) ? +ls('vs_kbps') : 32;
const FMTN = { mp3: 'MP3', wav: 'WAV', m4a: 'HE-AAC' };
function setFmt(f) { S.fmt = f; ls('vs_fmt', f); document.querySelectorAll('button[data-fmt]').forEach(b => b.classList.toggle('on', b.dataset.fmt === f)); }
document.querySelectorAll('button[data-fmt]').forEach(b => b.onclick = () => setFmt(b.dataset.fmt));
document.querySelectorAll('select.kbps').forEach(s => { s.value = String(S.kbps); s.onchange = () => { S.kbps = +s.value; ls('vs_kbps', s.value); document.querySelectorAll('select.kbps').forEach(x => x.value = s.value); }; });
setFmt(S.fmt);

/* ---------- build ---------- */
const BUILD_LABEL = 'Build the full podcast';
const awakeNeeded = () => !!S.busy || jobsPending() > 0;
function setBusy(b) { S.busy = b; $('prev').disabled = b; $('abtest').disabled = b; if (A && A.keepAwake) A.keepAwake(awakeNeeded()); refreshBuild(); }
function bar(p) { const b = $('bar'); b.hidden = false; b.firstElementChild.style.width = (p * 100).toFixed(1) + '%'; }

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
  if (window.VS_INLINE) return new Worker(URL.createObjectURL(new Blob([window.VS_INLINE.lame(), '\n', window.VS_INLINE.worker().replace("importScripts('lame.min.js');", '')], { type: 'application/javascript' })));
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

/* ---------- build queue: several podcasts at once ---------- */
// Each tap of Build takes a snapshot (script, voices, speed, format) and joins the queue. Up to "Builds at once" run
// together; the rest wait. Google requests are shared (max four at a time) so more jobs do not mean more load on the key.
const JOBS = []; let jobN = 0, lastIdT = 0, nativeChain = Promise.resolve();
const PAR = () => Math.max(1, Math.min(3, +ls('vs_par') || 2));
const jobsRunning = () => JOBS.filter(j => j.state === 'running').length;
const jobsWaiting = () => JOBS.filter(j => j.state === 'queued').length;
const jobsPending = () => jobsRunning() + jobsWaiting();
// The phone-side save / encode / folder copy uses one shared status, so that last step takes turns.
function withNative(fn) { const r = nativeChain.then(fn); nativeChain = r.then(() => { }, () => { }); return r; }
const FINISHED = ['done', 'error', 'cancelled'];

function refreshBuild() {
  const run = jobsRunning(), wait = jobsWaiting();
  $('build').textContent = run + wait ? 'Add another to the queue (' + run + ' running' + (wait ? ', ' + wait + ' waiting' : '') + ')' : BUILD_LABEL;
  const act = JOBS.filter(j => j.state === 'running');
  if (act.length) bar(act.reduce((n, j) => n + j.p, 0) / act.length);
  else if (!wait && JOBS.some(j => j.state === 'done')) bar(1);
  $('jobclear').hidden = !JOBS.some(j => FINISHED.includes(j.state));
  if (A && A.keepAwake) A.keepAwake(awakeNeeded());
}
function jobMsg(job, t, cls) {
  const m = job.el.querySelector('.jm'); m.className = 'jm msg' + (cls ? ' ' + cls : ''); m.textContent = t;
  if (cls || JOBS.length === 1) msg('bmsg', t, cls);          // the main message line follows a lone build, and any final result
}
function jobProg(job, p, label, text) {
  job.p = p; job.el.querySelector('.jbar i').style.width = (p * 100).toFixed(1) + '%';
  job.el.querySelector('.js').textContent = label;
  if (text) jobMsg(job, text);
  refreshBuild();
}
function jobButtons(job) {
  const box = job.el.querySelector('.jb'); box.innerHTML = '';
  const add = (t, f, cls) => { const w = document.createElement('div'); w.className = 'fit'; const b = document.createElement('button'); b.textContent = t; if (cls) b.className = cls; b.onclick = f; w.appendChild(b); box.appendChild(w); };
  if (job.state === 'queued') add('Remove from queue', () => removeJob(job));
  else if (job.state === 'running') add('Cancel', () => { job.cancel = true; jobMsg(job, 'Cancelling...'); });
  else {
    if (job.state !== 'done') add('Try again', () => { job.state = 'queued'; job.cancel = false; job.p = 0; job.el.querySelector('.jr').innerHTML = ''; jobProg(job, 0, 'Waiting', 'Waiting in the queue...'); jobButtons(job); pump(); }, 'primary');
    add('Remove', () => removeJob(job));
  }
}
function removeJob(job) {
  job.cancel = true; const i = JOBS.indexOf(job); if (i >= 0) JOBS.splice(i, 1);
  if (job.state === 'queued') job.state = 'cancelled';
  job.el.remove(); refreshBuild(); pump();
}
function makeJobEl(job) {
  const d = document.createElement('div'); d.className = 'job';
  d.innerHTML = '<div class="jh"><b class="jt"></b><span class="js"></span></div><div class="jbar"><i></i></div><div class="jm msg"></div><div class="jr"></div><div class="jb row"></div>';
  d.querySelector('.jt').textContent = job.sc.title;
  return d;
}

function enqueue(sc, quiet) {
  if (!key()) { msg('bmsg', 'Paste your Google API key in step 1 first.', 'err'); window.scrollTo(0, 0); return null; }
  const L = linesOf(sc), asg = { E: S.assign.E, G: S.assign.G }, rt = rate();
  const dup = JOBS.find(j => (j.state === 'queued' || j.state === 'running') && j.sc.title === sc.title && j.L.length === L.length && j.asg.E === asg.E && j.asg.G === asg.G && j.rt === rt && j.fmt === S.fmt);
  if (dup) { msg('bmsg', '"' + sc.title + '" is already building or waiting in the queue.', 'err'); return null; }
  const job = { n: ++jobN, sc, L, asg, rt, fmt: S.fmt, kbps: S.kbps, state: 'queued', p: 0, cancel: false, result: null };
  job.el = makeJobEl(job); $('jobs').appendChild(job.el); JOBS.push(job);
  const ahead = jobsRunning() >= PAR();
  jobProg(job, 0, ahead ? 'Waiting' : 'Starting', ahead ? 'Waiting in the queue (' + jobsWaiting() + ' waiting)...' : 'Starting...');
  jobButtons(job);
  if (!quiet) msg('bmsg', ahead ? '"' + sc.title + '" is waiting in the queue.' : 'Started "' + sc.title + '".');
  pump();
  return job;
}
function pump() {
  for (const j of JOBS.slice()) { if (jobsRunning() >= PAR()) break; if (j.state === 'queued') runJob(j); }
  refreshBuild();
}

async function runJob(job) {
  job.state = 'running'; jobButtons(job);
  const L = job.L, chars = L.reduce((n, l) => n + l.t.length, 0), chk = () => { if (job.cancel) throw new Error('Cancelled'); };
  try {
    jobProg(job, 0, 'Rendering', 'Rendering ' + L.length + ' lines (' + chars.toLocaleString() + ' characters)...');
    const res = new Array(L.length); let done = 0, next = 0, failed = false;
    const worker = async () => {
      while (next < L.length && !failed) {
        chk(); const i = next++;
        try { res[i] = await synth(L[i].t, job.asg[L[i].spk], job.rt); } catch (e) { failed = true; throw e; }
        done++; jobProg(job, done / L.length * .7, 'Rendering ' + done + ' / ' + L.length, 'Rendered ' + done + ' of ' + L.length + ' lines...');
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    chk();
    const parts = [sil(.8)], spans = []; let prev = null, psi = null, at = parts[0].length;
    L.forEach((l, i) => {
      if (prev !== null) { const g = sil(l.si !== psi ? 0.9 : (prev === l.spk ? 0.28 : 0.42)); parts.push(g); at += g.length; }
      spans.push([at / 24000, (at + res[i].length) / 24000]); parts.push(res[i]); at += res[i].length; prev = l.spk; psi = l.si;
    });
    parts.push(sil(1.5));
    const caps = CAP.make(L, spans);                      // exact: every line's audio length is known here
    const pcm = cat(parts), secs = pcm.length / 24000, mm = fmtDur(secs);
    res.length = 0; parts.length = 0;
    let audio;
    if (job.fmt === 'mp3') {
      jobProg(job, .7, 'Making MP3', 'Rendered ' + L.length + ' lines, ' + mm + ' long. Making the MP3...');
      audio = await encodeMp3(pcm, f => jobProg(job, .7 + f * .25, 'MP3 ' + Math.round(f * 100) + '%', 'Making the MP3... ' + Math.round(f * 100) + '%'));
    } else if (job.fmt === 'm4a') {
      if (!(A && A.libBegin)) throw new Error('HE-AAC needs the Android app (it uses the phone\'s encoder). Pick MP3 or WAV here.');
      audio = wavBlob(pcm);
    } else { jobProg(job, .7, 'Making WAV', 'Rendered ' + L.length + ' lines, ' + mm + ' long. Making the WAV...'); await sleep(30); audio = wavBlob(pcm); }
    chk();
    const R = { pcm, audio, fmt: job.fmt, title: job.sc.title, show: job.sc.show, secs };
    let saved = '';
    if (A && A.libBegin) {
      jobProg(job, .94, 'Waiting to save', 'Saving to your Library...');
      saved = await withNative(async () => {
        chk();
        let sv = '';
        jobProg(job, .96, 'Saving', 'Saving to your Library...');
        let t = Date.now(); if (t <= lastIdT) t = lastIdT + 1; lastIdT = t;
        const id = 'ep' + t.toString(36), voices = { E: short(job.asg.E), G: short(job.asg.G) };
        const meta = { id, fname: safeName((job.sc.show ? job.sc.show + ' - ' : '') + job.sc.title), title: job.sc.title, show: job.sc.show || '', secs: Math.round(secs), lines: L.length, caps, fmt: job.fmt, kbps: job.kbps, voices: voices.E + ' & ' + voices.G, rate: job.rt, created: new Date().toISOString() };
        const r = await pushToNative(() => { const x = A.libBegin(id); return String(x).startsWith('ERR') ? x : id; }, (tk, c) => A.libAppend(tk, c), tk => A.libEnd(tk, JSON.stringify(meta)), audio);
        if (String(r).startsWith('ERR')) throw new Error(String(r).slice(4));
        if (A.libFlush) await A.libFlush(id);
        R.id = id; sv = ' Saved to your Library.';
        if (job.fmt === 'm4a') {
          jobProg(job, .96, 'HE-AAC', 'Encoding HE-AAC on the phone...');
          let fail = '';
          try { await opWait(s => { const f = s.total ? s.done / s.total : 0; jobProg(job, .96 + f * .03, 'HE-AAC ' + Math.round(f * 100) + '%', (LOC.save && f >= 1 ? 'Copying to your folder... ' : 'Encoding HE-AAC... ') + Math.round(f * 100) + '%'); }); }
          catch (e) { fail = String(e.message || e); }
          let ei = ''; try { ei = JSON.parse(A.opStatus()).info || ''; } catch (e) { }
          if (!ei) throw new Error('HE-AAC encoding failed: ' + (fail || 'no result') + '\nTry MP3, or the test button to check this phone\'s encoder.');
          R.codec = ei.split('|')[0]; R.encBytes = +ei.split('|')[1] || 0;
          sv = fail ? ' Folder copy failed (' + fail + '); kept on the phone instead.' : (LOC.save ? ' Saved to folder: ' + LOC.save.label + '.' : ' Saved to your Library.');
        } else if (LOC.save) {
          jobProg(job, .97, 'Copying', 'Copying to your folder: ' + LOC.save.label + '...');
          try { await opWait(s => jobMsg(job, 'Copying to your folder... ' + (s.total ? Math.round(s.done / s.total * 100) + '%' : ''))); sv = ' Saved to folder: ' + LOC.save.label + '.'; }
          catch (e) { sv = ' Folder copy failed (' + (e.message || e) + '); kept on the phone instead.'; }
        }
        return sv;
      });
    }
    R.saved = saved; job.result = R; job.state = 'done';
    JOBS.forEach(o => { if (o !== job && o.result) o.result.pcm = null; });   // keep the big raw audio for the newest only
    S.last = R;
    jobProg(job, 1, 'Done'); jobButtons(job); showResult(job, mm, saved);
  } catch (e) {
    job.state = job.cancel ? 'cancelled' : 'error';
    const t = job.cancel ? 'Cancelled.' : String(e.message || e) + '\nLines already rendered are kept, so "Try again" carries on.';
    job.el.querySelector('.js').textContent = job.cancel ? 'Cancelled' : 'Failed'; jobMsg(job, t, job.cancel ? '' : 'err'); jobButtons(job);
  }
  refreshBuild(); pump();
}

$('build').onclick = () => { if (S.script) enqueue(S.script); };
$('jobclear').onclick = () => { JOBS.filter(j => FINISHED.includes(j.state)).forEach(removeJob); };

function showResult(job, mm, saved) {
  const R = job.result, box = job.el.querySelector('.jr'); box.innerHTML = '';
  const mk = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; return e; };
  const row = mk('div', 'row'); row.style.marginTop = '10px';
  const add = (txt, f, cls, id) => { const w = mk('div', 'fit'), b = mk('button', cls, txt); if (id) b.className = (cls ? cls + ' ' : '') + id; b.onclick = f; w.appendChild(b); row.appendChild(w); return b; };
  if (R.fmt === 'm4a') {
    jobMsg(job, 'Done: ' + mm + ' long, ' + fmtMB(R.encBytes) + ' ' + (R.codec || 'HE-AAC') + '.' + (saved || ''), 'ok');
    add('Open Library to play or save it', () => showPage('lib'), 'primary', 'golib'); box.appendChild(row); return;
  }
  const url = URL.createObjectURL(R.audio), other = R.fmt === 'mp3' ? 'wav' : 'mp3';
  jobMsg(job, 'Done: ' + mm + ' long, ' + fmtMB(R.audio.size) + ' ' + R.fmt.toUpperCase() + '.' + (saved || ''), 'ok');
  const au = mk('audio'); au.controls = true; au.src = url; box.appendChild(au);
  const dl = mk('div', 'msg'); dl.id = 'dlmsg' + job.n;
  const base = safeName(R.show + ' - ' + R.title), mime = { mp3: 'audio/mpeg', wav: 'audio/wav' };
  add('Save ' + R.fmt.toUpperCase() + ' to Downloads', () => exportBlob(R.audio, base + '.' + R.fmt, mime[R.fmt], dl.id), 'primary', 'dlmain');
  if (R.pcm) {
    const alt = add('Save ' + other.toUpperCase() + ' to Downloads', async () => {
      if (!R.pcm && !R.alt) { msg(dl.id, 'Open the Library to save this episode in another format. The raw audio was released to save memory.', 'err'); return; }
      alt.disabled = true; msg(dl.id, 'Making the ' + other.toUpperCase() + '...'); await sleep(30);
      try {
        if (!R.alt) R.alt = other === 'wav' ? wavBlob(R.pcm) : await encodeMp3(R.pcm, f => msg(dl.id, 'Making the MP3... ' + Math.round(f * 100) + '%'));
        await exportBlob(R.alt, base + '.' + other, mime[other], dl.id);
      } catch (e) { msg(dl.id, String(e.message || e), 'err'); }
      alt.disabled = false;
    }, '', 'dlalt');
  }
  if (A) add('Open Library', () => showPage('lib'), '', 'golib');
  box.appendChild(row); box.appendChild(dl);
}

/* ---------- codec test: MP3 vs HE-AAC ---------- */
$('abtest').onclick = async () => {
  if (S.busy) return;
  if (!(A && A.aacTest)) { msg('bmsg', 'The HE-AAC test only works in the Android app.', 'err'); return; }
  setBusy(true); $('out').innerHTML = '';
  try {
    msg('bmsg', 'Rendering about 30 seconds of the script...');
    const parts = [sil(.3)]; let prev = null, chars = 0;
    for (const l of allLines()) { if (chars > 650 || parts.length > 14) break; if (prev) parts.push(sil(prev === l.spk ? 0.28 : 0.42)); parts.push(await synth(l.t, S.assign[l.spk])); prev = l.spk; chars += l.t.length; }
    const pcm = cat(parts), secs = pcm.length / 24000, wav = wavBlob(pcm);
    msg('bmsg', 'Making the MP3 (96 kbps)...');
    const mp3 = await encodeMp3(pcm, f => msg('bmsg', 'Making the MP3... ' + Math.round(f * 100) + '%'));
    msg('bmsg', 'Encoding HE-AAC ' + S.kbps + ' kbps on the phone...');
    const r0 = await pushToNative(() => { const x = A.libBegin('aactest'); return String(x).startsWith('ERR') ? x : 'aactest'; }, (tk, c) => A.libAppend(tk, c), tk => 'OK', wav);
    const st = String(A.aacTest(S.kbps)); if (st.startsWith('ERR')) throw new Error(st.slice(4));
    const s = await opWait(); let info = []; try { info = String(JSON.parse(A.opStatus()).info || s.msg || '').split('|'); } catch (e) { }
    const aacBytes = +info[1] || 0, codec = info[0] || 'HE-AAC';
    const hr = b => (b / secs * 3600 / 1048576).toFixed(0) + ' MB/hour';
    const row = (name, b, src, extra) => '<div style="margin:10px 0"><b>' + name + '</b> \u00B7 ' + fmtMB(b) + ' \u00B7 ' + hr(b) + (extra || '') + '<br><audio controls preload="none" src="' + src + '"></audio></div>';
    $('out').innerHTML = '<div class="sum">Same ' + Math.round(secs) + ' second clip, three ways. Listen to each with headphones and in a quiet room, then decide.</div>'
      + row('WAV (reference)', wav.size, URL.createObjectURL(wav))
      + row('MP3 96 kbps', mp3.size, URL.createObjectURL(mp3))
      + row(esc(codec), aacBytes, '/lib/aactest.m4a', ' \u00B7 ' + Math.round((1 - aacBytes / mp3.size) * 100) + '% smaller than MP3');
    msg('bmsg', 'Test done. If the HE-AAC clip sounds fine, pick HE-AAC above for real builds.', 'ok');
  } catch (e) { msg('bmsg', String(e.message || e), 'err'); }
  setBusy(false);
};

/* ---------- library ---------- */
let nowId = null;   // id of the episode in the Library player (see player.js)

function libList() { if (!A || !A.libList) return null; try { return JSON.parse(A.libList()); } catch (e) { return []; } }
let LOC = { save: null, play: null }, FOLDER_EPS = [];
function readLocs() { try { LOC = JSON.parse(A.locations()); } catch (e) { LOC = { save: null, play: null }; } $('locSave').textContent = LOC.save ? LOC.save.label : 'Phone storage'; $('locPlay').textContent = LOC.play ? LOC.play.label : 'Not set'; }
async function opWait(onProg) {
  for (;;) {
    await sleep(400); let s; try { s = JSON.parse(A.opStatus()); } catch (e) { continue; }
    if (s.state === 'working') { if (onProg) onProg(s); continue; }
    if (s.state === 'failed') throw new Error(s.msg || 'failed');
    return s;
  }
}
async function scanFolders() {
  if (!A || !A.scanStart || (!LOC.save && !LOC.play)) { FOLDER_EPS = []; return; }
  A.scanStart();
  for (let i = 0; i < 600; i++) {
    await sleep(400); let s; try { s = JSON.parse(A.scanResult()); } catch (e) { continue; }
    if (s.state === 'working') continue;
    FOLDER_EPS = s.eps || []; if (s.state === 'failed') msg('locmsg', 'Folder scan problem: ' + s.msg, 'err'); return;
  }
}
async function pickFolder(kind) {
  msg('locmsg', 'Choose a folder in the Android picker...'); A.pickFolder(kind);
  for (let i = 0; i < 300; i++) { await sleep(600); const r = String(A.pickResult()); if (r !== 'waiting') { readLocs(); msg('locmsg', r === 'cancelled' ? 'No folder chosen.' : 'Folder set. Scanning it for episodes...'); await scanFolders(); renderLib(); if (r !== 'cancelled') msg('locmsg', 'Folder set: ' + (kind === 'save' ? LOC.save : LOC.play).label, 'ok'); return; } }
}
$('pickSave').onclick = () => A ? pickFolder('save') : msg('locmsg', 'Only in the Android app.', 'err');
$('pickPlay').onclick = () => A ? pickFolder('play') : msg('locmsg', 'Only in the Android app.', 'err');
$('clearSave').onclick = async () => { if (!A) return; A.clearFolder('save'); readLocs(); msg('locmsg', 'New episodes now save to phone storage.', 'ok'); await scanFolders(); renderLib(); };
$('clearPlay').onclick = async () => { if (!A) return; A.clearFolder('play'); readLocs(); await scanFolders(); renderLib(); };

function allEps() {
  const loc = (libList() || []).map(e => Object.assign({ where: 'phone' }, e)), seen = new Set(loc.map(e => e.id));
  return loc.concat(FOLDER_EPS.filter(e => !seen.has(e.id))).sort((a, b) => String(b.created).localeCompare(String(a.created)));
}
async function ensureLocal(ep, label) {
  if (ep.where === 'phone') return;
  msg('libmsg', (label || 'Fetching') + ' from folder...');
  const r = String(A.libPrepare(ep.id)); if (r.startsWith('ERR')) throw new Error(r.slice(4));
  await opWait(s => msg('libmsg', (label || 'Fetching') + ' from folder... ' + (s.total ? Math.round(s.done / s.total * 100) + '%' : fmtMB(s.done))));
  msg('libmsg', '');
}
function renderLib() {
  const box = $('eps'); box.innerHTML = '';
  if (A && A.locations) readLocs();
  const eps = A ? allEps() : null;
  if (eps === null) { box.innerHTML = '<div class="card">The Library is only available in the Android app. In a browser, use the download buttons after building.</div>'; return; }
  if (!eps.length) { box.innerHTML = '<div class="card">Nothing here yet. Build a podcast in the Studio tab and it appears here.</div>'; return; }
  eps.forEach(ep => {
    const d = document.createElement('div'); d.className = 'ep' + (ep.id === nowId ? ' now' : '');
    const when = ep.created ? new Date(ep.created).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    const pos = plSavedPos(ep);
    d.innerHTML = '<div class="t">' + esc(ep.title) + (ep.where !== 'phone' ? '<span class="tagw">folder</span>' : '') + '</div><div class="m">' + fmtDur(ep.secs || 0) + ' \u00B7 ' + fmtMB(ep.size || 0) + ' ' + (FMTN[ep.fmt || 'mp3'] || 'MP3') + ' \u00B7 ' + esc(when) + (ep.voices ? ' \u00B7 ' + esc(ep.voices) : '')
      + (pos > 5 ? ' \u00B7 resume at ' + fmtDur(pos) : '') + (ep.hasCaps || ep.caps ? ' \u00B7 CC' : '') + '</div><div class="b"></div>';
    const b = d.querySelector('.b');
    const mk = (tx, f, cls) => { const x = document.createElement('button'); x.textContent = tx; if (cls) x.className = cls; x.onclick = f; b.appendChild(x); return x; };
    mk('\u25B6 Play', async ev => { const bt = ev.currentTarget; bt.disabled = true; try { await ensureLocal(ep, 'Fetching'); playEp(ep); } catch (e) { msg('libmsg', 'Could not open: ' + (e.message || e), 'err'); } bt.disabled = false; }, 'primary');
    mk('Save to Downloads', async ev => {
      const bt = ev.currentTarget; bt.disabled = true;
      try {
        await ensureLocal(ep, 'Fetching'); msg('libmsg', 'Saving...'); await sleep(30);
        const r = String(A.libExport(ep.id, safeName(ep.show ? ep.show + ' - ' + ep.title : ep.title) + '.' + (ep.fmt || 'mp3')));
        msg('libmsg', r.startsWith('OK:') ? 'Saved to Downloads: ' + r.slice(3) : 'Could not save: ' + r.replace(/^ERR:?\s*/, ''), r.startsWith('OK:') ? 'ok' : 'err');
      } catch (e) { msg('libmsg', 'Could not save: ' + (e.message || e), 'err'); }
      bt.disabled = false;
    });
    const del = mk('Delete', async () => {
      if (!del.classList.contains('arm')) { del.classList.add('arm'); del.textContent = 'Tap again to delete'; setTimeout(() => { del.classList.remove('arm'); del.textContent = 'Delete'; }, 3000); return; }
      if (nowId === ep.id) plClose();
      const r = String(A.libDelete(ep.id)); ls('vs_pos_' + ep.id, null);
      FOLDER_EPS = FOLDER_EPS.filter(e => e.id !== ep.id); if (r.startsWith('ERR')) msg('libmsg', 'Delete problem: ' + r.slice(4), 'err'); renderLib();
    }, 'danger');
    box.appendChild(d);
  });
}
/* ---------- pages, tabs, menu ---------- */
const PAGES = ['studio', 'lib', 'settings', 'prompt'];
let curPage = 'studio';
function showPage(p) {
  curPage = p;
  PAGES.forEach(x => { $('pg-' + x).hidden = x !== p; });
  $('buildrow').hidden = p !== 'studio'; if (p !== 'studio' && !S.busy && !jobsPending()) $('bar').hidden = true;
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.pg === p));
  $('ttl').textContent = { studio: 'Voice Studio', lib: 'Library', settings: 'Settings', prompt: 'Script prompt' }[p];
  $('menu').hidden = true;
  if (p === 'lib') { renderLib(); if (A && A.scanStart && (LOC.save || LOC.play)) scanFolders().then(() => { if (curPage === 'lib') renderLib(); }); }
  if (p === 'prompt') buildPrompt();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showPage(b.dataset.pg));
$('menubtn').onclick = e => { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; };
document.addEventListener('click', e => { if (!$('menu').hidden && !$('menu').contains(e.target)) $('menu').hidden = true; });
document.querySelectorAll('#menu button').forEach(b => b.onclick = () => {
  const m = b.dataset.m; $('menu').hidden = true;
  if (m === 'reload') location.reload();
  else if (m === 'settings') showPage('settings');
  else if (m === 'prompt') showPage('prompt');
  else if (m === 'update') { showPage('settings'); checkUpdate(true); }
});
window.vsBack = () => { if (plBack()) return true; if (!$('menu').hidden) { $('menu').hidden = true; return true; } if (curPage !== 'studio') { showPage('studio'); return true; } return false; };

/* settings */
$('set_defaults').onclick = () => { $('defaults').click(); msg('setmsg', 'Voices and speed reset to Leda, Enceladus, 1.00.', 'ok'); };
$('set_clearkey').onclick = () => { $('key').value = ''; ls('vs_key', null); msg('setmsg', 'Saved API key removed from this phone.', 'ok'); msg('keymsg', 'Paste your key above.'); };

/* ---------- AI script prompt ---------- */
const P_IDS = ['p_subject', 'p_style', 'p_pres', 'p_len', 'p_tone', 'p_aud', 'p_verify'];
(function () { try { const o = JSON.parse(ls('vs_prompt') || '{}'); P_IDS.forEach(id => { if (o[id] === undefined) return; if (id === 'p_verify') $(id).checked = !!o[id]; else $(id).value = o[id]; }); } catch (e) { } })();
function buildPrompt() {
  const o = {}; P_IDS.forEach(id => o[id] = id === 'p_verify' ? $(id).checked : $(id).value); ls('vs_prompt', JSON.stringify(o));
  const style = o.p_style; let pres = +o.p_pres; const mins = +o.p_len, words = mins * 150;
  if (style === 'audiobook') { pres = 1; $('p_pres').value = '1'; }
  $('p_pres').disabled = style === 'audiobook';
  const styleTxt = {
    informative: 'an informative briefing. ' + (pres === 2 ? 'Emma asks the questions a curious listener would ask; George explains with concrete detail. They hand off naturally.' : 'Emma presents it directly to the listener, in a clear explanatory voice.') + ' Give facts, numbers, dates, causes and consequences.',
    deepdive: 'a conversational deep dive that builds a story with case studies, turning points and consequences. ' + (pres === 2 ? 'The hosts react to each other, push back, and add context.' : 'Emma talks the listener through it like a thoughtful guide.'),
    brief: 'a brief, crisp explainer. Get straight to the point, no banter, no padding; every line carries information.',
    audiobook: 'an audiobook-style narration by a single narrator (Emma). Continuous, well-paced prose in chapters; no chat, no greetings between chapters, no "welcome to the show". Open with a short title line and close with a short sign-off.'
  }[style];
  const spk = pres === 2 ? 'Use exactly two speakers: "E" (Emma, host 1) and "G" (George, host 2).' : 'Use exactly one speaker: "E" (Emma). Never use "G".';
  const sections = mins <= 5 ? '2 to 3 sections' : mins <= 10 ? '3 to 5 sections' : mins <= 20 ? '5 to 7 sections' : '7 to 10 sections';
  const subj = o.p_subject.trim();
  const verify = o.p_verify ? `
RESEARCH AND ACCURACY
- If you can browse or search, research the subject from reliable sources (official records, academic or archival sources, established reference works) before writing. Prefer primary sources. If you cannot browse, use only what you are confident of and say so.
- Never invent numbers, dates, names or quotes. When sources disagree, say so in the script ("figures vary between sources") instead of picking one silently.
- Leave out any claim you cannot support. Do not present rumour or forum posts as fact.
- After the script, list your sources and any claims you were unsure of, in plain text outside the JSON.
` : '';
  $('p_out').value = `You are a scriptwriter for a text-to-speech audio production. Write a complete script for ${styleTxt}

SUBJECT: ${subj || '[Name the subject here, or I will give it to you in my next message]'}
${o.p_aud.trim() ? 'AUDIENCE AND FOCUS: ' + o.p_aud.trim() + '\n' : ''}TONE: ${o.p_tone}
LENGTH: about ${mins} minutes spoken, which is about ${words} words in total at 150 words per minute. Count your words and keep within 10 percent. Plan ${sections}.
${verify}
OUTPUT FORMAT (strict)
Reply with ONE JSON code block and nothing before it. The JSON must match this shape exactly:

{"title": "Episode title", "show": "Show name",
 "sections": [
  {"id": "intro", "title": "Introduction", "lines": [
    ["E", "First line spoken by Emma."]${pres === 2 ? ',\n    ["G", "First line spoken by George."]' : ''}
  ]}
 ]}

SPEAKERS
${spk} Each line is one speaker's turn. Keep each line to one to four sentences and under 600 characters (never over 1000).
${pres === 2 ? 'Alternate naturally; vary line length; let a host occasionally take two turns in a row.' : 'Vary sentence length and pacing so it never sounds monotone.'}

WRITE FOR THE EAR (the script is read aloud by a speech engine)
- Spell every number out in words: years ("eighteen sixty-three"), money ("two point five million pounds"), percentages ("twelve percent"), dates, times, distances and units.
- No digits, symbols, abbreviations, markdown, brackets, bullet points, emoji, stage directions or sound effects. Expand abbreviations and acronyms the first time unless they are spoken as words.
- Respell names or words a speech engine might mispronounce the way they should sound (for example write "Cawlder" for "Calder"), only where needed.
- Use plain punctuation. Commas and full stops control pacing. Prefer short sentences. No long lists in one line.
- ${style === 'audiobook' ? 'Use one section per chapter, with a clear chapter title in the section title.' : 'The first line welcomes listeners and names the show; the last lines thank the listener' + (o.p_verify ? ', and end with a one-line note that figures from some sources vary where that is true.' : '.')}

CHECK BEFORE YOU REPLY
- JSON is valid (straight double quotes, no trailing commas, no comments).
- Only the allowed speaker codes appear.
- No digits anywhere in the spoken text.
- Total length is near ${words} words.

Now write the script.`;
}
P_IDS.forEach(id => $(id).addEventListener('input', buildPrompt)); P_IDS.forEach(id => $(id).addEventListener('change', buildPrompt));
$('p_copy').onclick = async () => {
  const tx = $('p_out').value; let ok = false;
  try { if (A && A.copyText) ok = String(A.copyText(tx)) === 'OK'; } catch (e) { }
  if (!ok) { try { await navigator.clipboard.writeText(tx); ok = true; } catch (e) { $('p_out').select(); try { ok = document.execCommand('copy'); } catch (e2) { } } }
  msg('p_msg', ok ? 'Copied. Paste it into your AI chat, then tell it the subject if you left that blank.' : 'Could not copy automatically. Long-press the text to select it.', ok ? 'ok' : 'err');
};
$('p_share').onclick = () => { if (A && A.shareText) A.shareText('Voice Studio script prompt', $('p_out').value); else msg('p_msg', 'Sharing works inside the Android app.', 'err'); };
$('p_save').onclick = () => exportBlob(new Blob([$('p_out').value], { type: 'text/plain' }), 'Voice Studio script prompt.txt', 'text/plain', 'p_msg');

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
  const j = await r.json(), asset = (j.assets || []).find(a => (window.VS_DESKTOP ? /\.html$/i : /\.apk$/i).test(a.name));
  return { tag: j.tag_name || '', notes: j.body || '', url: asset && asset.browser_download_url, size: asset && asset.size };
}
async function checkUpdate(manual) {
  if (manual) msg('updmsg', 'Checking GitHub...');
  try {
    const rel = await latestRelease();
    if (!rel) { if (manual) msg('updmsg', 'GitHub says there is no release to download. Either none is published yet, or the Voice-Studio repo is still private (the app can only see public repos).', 'err'); return; }
    if (VER && !newer(rel.tag, VER.name)) { if (manual) msg('updmsg', 'You are up to date (v' + VER.name + ').', 'ok'); return; }
    if (!rel.url) { if (manual) msg('updmsg', 'Release ' + rel.tag + ' has no APK attached.', 'err'); return; }
    showUpdate(rel);
  } catch (e) { if (manual) msg('updmsg', 'Could not check: ' + (e.message || e), 'err'); }
}
function showUpdate(rel) {
  const b = $('updbanner'); b.hidden = false;
  b.innerHTML = '<b>Update available: ' + esc(rel.tag) + '</b>' + (rel.size ? ' (' + fmtMB(rel.size) + ')' : '') + '<div class="row" style="margin-top:8px"><div class="fit"><button class="primary" id="doupd">' + (window.VS_DESKTOP ? 'Download new version' : 'Download &amp; install') + '</button></div></div><div class="msg" id="upst"></div>';
  msg('updmsg', 'Update available: ' + rel.tag, 'ok');
  $('doupd').onclick = () => runUpdate(rel);
}
async function runUpdate(rel) {
  if (window.VS_DESKTOP) { window.open(rel.url, '_blank'); msg('upst', 'Downloading the new VoiceStudio.html. Put it where the old one was (same folder and name) and reopen it.', 'ok'); return; }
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

if (A && A.locations) readLocs();
render();
if (key()) msg('keymsg', 'Key saved on this phone. Tap "Save & test key" to check it.');


/* ---------- scripts shared to the app (share sheet / Open with) ---------- */
let SHARED = [];
function renderShare(ok, bad) {
  const card = $('sharecard'), list = $('sharelist'); list.innerHTML = '';
  ok.forEach(o => {
    const L = linesOf(o.sc), chars = L.reduce((n, l) => n + l.t.length, 0), mins = Math.max(1, Math.round(chars / 15 / rate() / 60));
    const d = document.createElement('div'); d.className = 'sum'; d.innerHTML = '<b>' + esc(o.sc.title) + '</b> \u00B7 ' + L.length + ' lines, about ' + mins + ' min'; list.appendChild(d);
  });
  bad.forEach(t => { const d = document.createElement('div'); d.className = 'msg err'; d.textContent = t; list.appendChild(d); });
  $('shareq').hidden = !ok.length; $('shareq').textContent = ok.length > 1 ? 'Build all ' + ok.length + ' (queue them)' : 'Build it now';
  $('sharehint').textContent = ok.length ? (ok.length > 1 ? 'All are saved to your script library. The first one is loaded in step 2.' : 'Saved to your script library and loaded in step 2.') : '';
  card.hidden = false;
}
function checkShared() {
  if (!(A && A.takeShared)) return;
  let items = []; try { items = JSON.parse(A.takeShared()); } catch (e) { }
  if (!items.length) return;
  const ok = [], bad = [];
  items.forEach(it => {
    try { const raw = stripFence(it.text); const sc = parseScript(raw, it.name); ok.push({ sc, raw, name: it.name }); }
    catch (e) { bad.push((it.name || 'Shared text') + ': ' + (e.message || e)); }
  });
  showPage('studio');
  ok.forEach(o => saveToScriptLibrary(o.sc, o.raw));
  if (ok.length) setScript(ok[0].sc, ok[0].name || 'shared script');
  SHARED = ok; renderShare(ok, bad); window.scrollTo(0, 0);
}
$('shareok').onclick = () => { $('sharecard').hidden = true; SHARED = []; };
$('shareq').onclick = () => {
  let n = 0; SHARED.forEach(o => { if (enqueue(o.sc, true)) n++; });
  if (n) msg('bmsg', n + ' podcast' + (n > 1 ? 's' : '') + ' added to the queue.'); $('sharecard').hidden = true; SHARED = [];
};
window.vsShared = checkShared;
window.vsLibReady = () => { if (curPage === 'lib') renderLib(); };
checkShared();

/* ---------- settings: builds at once ---------- */
$('par').value = String(PAR()); $('par').onchange = () => { ls('vs_par', $('par').value); pump(); };
