'use strict';
/*
 * Library player (1.9).
 * In the Android app it drives PlayerService, so playback survives the screen turning off, shows the
 * lock-screen card and answers headset buttons. In a plain browser it falls back to an <audio> element.
 * Captions come from captions.js; the page only reads the playing position, it never owns the audio.
 */
const lp = $('lp');                                   // fallback audio element (browser only)
const NATIVE = !!(A && A.pLoad && A.pState);
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5];
const ZOOMS = [14, 16, 19, 22, 24, 27, 30, 34];

let curEp = null, caps = null, loadAt = 0, sleepSetAt = 0, lastCue = -2, lastSec = -2, lastErr = '', lastAdopt = 0, lastFbSave = 0;
let dragging = false, tBuilt = '', follow = true, curRow = null, fbSleepAt = 0, fbSleepEnd = 0;
let st = { id: '', pos: 0, dur: 0, playing: false, ready: false, ended: false, rate: 1, sleep: -1, err: '' };
const capsCache = new Map();

const speed = () => +ls('vs_speed') || 1;
const capOn = () => ls('vs_cc') !== '0';

/* ---------- transport: native service or <audio> ---------- */
const T = NATIVE ? {
  load(ep, pos) { return String(A.pLoad(ep.id, ep.fmt || 'mp3', ep.title || '', ep.show || 'Voice Studio', Math.round(pos * 1000), speed(), true, chapJson())); },
  toggle() { A.pToggle(); }, play() { A.pPlay(); }, pause() { A.pPause(); },
  seek(s) { A.pSeek(Math.max(0, Math.round(s * 1000))); }, skip(s) { A.pSkip(Math.round(s * 1000)); },
  rate(r) { A.pRate(r); }, sleep(m) { A.pSleep(m); }, stop() { A.pStop(); }, chapter(d) { A.pChapter(d); },
  state() {
    try { const x = JSON.parse(A.pState()); x.pos /= 1000; x.dur /= 1000; x.sleep = x.sleep < 0 ? -1 : x.sleep / 1000; return x; } catch (e) { return null; }
  }
} : {
  load(ep, pos) {
    lp.src = (A && A.audioUrl) ? A.audioUrl(ep.id) : '/lib/' + ep.id + '.' + (ep.fmt || 'mp3');
    mediaCard(ep);
    lp.addEventListener('loadedmetadata', function f() { lp.removeEventListener('loadedmetadata', f); if (pos > 0) lp.currentTime = pos; lp.defaultPlaybackRate = speed(); lp.playbackRate = speed(); }, { once: true });
    const p = lp.play(); if (p && p.catch) p.catch(e => msg('libmsg', 'Could not play: ' + e.message, 'err'));
    return 'OK';
  },
  toggle() { if (lp.paused) lp.play(); else lp.pause(); }, play() { lp.play(); }, pause() { lp.pause(); },
  seek(s) { lp.currentTime = Math.max(0, s); },
  skip(s) { lp.currentTime = Math.max(0, Math.min(lp.duration || 1e9, lp.currentTime + s)); },
  rate(r) { lp.defaultPlaybackRate = r; lp.playbackRate = r; },
  sleep(m) {
    fbSleepAt = m > 0 ? Date.now() + m * 60000 : 0; fbSleepEnd = 0;
    if (m < 0 && caps && caps.secs.length) { const c = CAP.secAt(caps.secs, lp.currentTime); fbSleepEnd = c + 1 < caps.secs.length ? caps.secs[c + 1][1] : (lp.duration || 1e9); }
  },
  stop() { lp.pause(); lp.removeAttribute('src'); lp.load(); },
  chapter(d) {
    if (!caps || caps.secs.length < 2) return;
    const t = lp.currentTime, c = CAP.secAt(caps.secs, t);
    if (d > 0) { if (c + 1 < caps.secs.length) lp.currentTime = caps.secs[c + 1][1]; }
    else lp.currentTime = (t - caps.secs[c][1] > 3 || c === 0) ? caps.secs[c][1] : caps.secs[c - 1][1];
  },
  state() {
    return { id: curEp ? curEp.id : '', pos: lp.currentTime || 0, dur: isFinite(lp.duration) ? lp.duration : 0, playing: !lp.paused && !lp.ended,
      ready: lp.readyState >= 1, ended: lp.ended, rate: lp.playbackRate, sleep: fbSleepAt ? Math.max(0, (fbSleepAt - Date.now()) / 1000) : -1, err: '' };
  }
};

/* ---------- captions data ---------- */
function chapJson() {
  if (!caps || !caps.secs || caps.secs.length < 2) return '[]';
  return JSON.stringify(caps.secs.map((s, i) => [s[0] || ('Part ' + (i + 1)), Math.round(s[1] * 1000)]));
}
function getCaps(ep) {
  if (capsCache.has(ep.id)) return capsCache.get(ep.id);
  let c = null;
  try {
    if (ep.caps) c = ep.caps;
    else if (A && A.capGet && ep.hasCaps) { const t = A.capGet(ep.id); if (t) c = JSON.parse(t); }
  } catch (e) { c = null; }
  if (c && !(c.cues && c.cues.length)) c = null;
  if (c) capsCache.set(ep.id, c);
  return c;
}

/** Captions for an episode built before 1.9: spread the saved script's text over the known length. */
function approxCaps(ep) {
  let sc = null;
  const want = ep.origTitle || ep.title;
  if (S.script && S.script.title === want) sc = S.script;
  if (!sc && A && A.scriptList) {
    try {
      for (const f of JSON.parse(A.scriptList())) {
        const r = String(A.scriptRead(f.file)); if (!r.startsWith('OK:')) continue;
        try { const x = parseScript(r.slice(3), f.file); if (x.title === want) { sc = x; break; } } catch (e) { }
      }
    } catch (e) { }
  }
  if (!sc) throw new Error('No saved script called "' + ep.title + '" was found. Load that script in Studio once (it is then saved), and try again.');
  const L = []; sc.sections.forEach((s, si) => s.lines.forEach(([spk, t], li) => L.push({ spk, t, first: li === 0, si, title: s.title || '' })));
  if (!ep.secs) throw new Error('This episode has no recorded length to work from.');
  const c = CAP.make(L, CAP.approxSpans(L, ep.secs), true);
  return c;
}

/* ---------- opening and closing ---------- */
function resumePos(ep) { const p = plSavedPos(ep); return (p > 5 && p < (ep.secs || 1e9) - 5) ? p : 0; }
function plSavedPos(ep) {
  let p = -1;
  if (NATIVE && A.pSavedPos) { try { p = +A.pSavedPos(ep.id); } catch (e) { p = -1; } }
  if (p >= 0) return p / 1000;
  return +ls('vs_pos_' + ep.id) || 0;
}

function playEp(ep) {
  curEp = ep; nowId = ep.id; lastCue = lastSec = -2; lastErr = ''; tBuilt = '';
  caps = getCaps(ep); loadAt = Date.now();
  $('player').hidden = false; $('sleepsel').value = '0';
  paintStatic();
  const r = T.load(ep, resumePos(ep));
  if (r.startsWith('ERR')) msg('libmsg', r.slice(4), 'err');
  libLoaded(ep); renderLib(); window.scrollTo(0, 0);
}

function plClose() {
  if (!curEp) return;
  T.stop(); closeTranscript();
  curEp = null; nowId = null; caps = null; $('player').hidden = true; if (A && A.pQueue) A.pQueue('[]'); renderLib();
}
$('pclose').onclick = plClose;

function adopt(s) {
  let e = null; try { e = allEps().find(x => x.id === s.id); } catch (x) { }
  if (!e) return;
  curEp = e; nowId = e.id; caps = getCaps(e); lastCue = lastSec = -2; tBuilt = '';
  $('player').hidden = false; paintStatic(); libLoaded(e);
  if (!$('pg-lib').hidden) renderLib();
}

/* ---------- painting ---------- */
function paintStatic() {
  $('nowtitle').textContent = curEp ? curEp.title : '';
  const has = !!caps, on = capOn();
  $('capbox').hidden = !has || !on;
  $('capnone').hidden = has;
  if (!has) { $('capmsg').className = 'msg'; $('capmsg').textContent = 'There are no captions for this episode (it was built before captions existed).'; }
  $('cctog').classList.toggle('off', !on); $('cctog').disabled = !has;
  ['ptrans', 'pprevs', 'pnexts'].forEach(i => { $(i).disabled = !has; });
  const sec = !!(has && caps.secs.length > 1);
  $('pprevsec').disabled = $('pnextsec').disabled = !sec;
  paintSpeed();
  $('nowsec').textContent = curEp ? (curEp.show || '') : '';
}

function secLabel(sc) {
  if (!caps || caps.secs.length < 2 || sc < 0) return (curEp && curEp.show || '') + (caps && caps.approx ? ' \u00B7 approximate captions' : '');
  const t = caps.secs[sc][0];
  return 'Section ' + (sc + 1) + ' of ' + caps.secs.length + (t ? ': ' + t : '') + (caps.approx ? ' \u00B7 approximate captions' : '');
}

function showCue(i) {
  const c = i >= 0 ? caps.cues[i] : null, n = caps.cues[i + 1];
  const sp = $('capspk'); sp.textContent = c ? CAP.NAMES[c[2]] : ''; sp.className = 'capspk' + (c ? ' ' + c[2] : '');
  $('captext').textContent = c ? c[3] : '\u2026';
  $('capnext').textContent = n ? n[3] : '';
  markRow(i);
}

function paint() {
  const s = st, dur = s.dur || (curEp && curEp.secs) || 0;
  $('tcur').textContent = fmtDur(s.pos); $('tdur').textContent = fmtDur(dur);
  if (!dragging) $('seek').value = dur ? Math.min(1000, Math.round(s.pos / dur * 1000)) : 0;
  const lab = s.playing ? '\u275A\u275A Pause' : (s.ended ? '\u21BB Replay' : '\u25B6 Play');
  if ($('pplay').textContent !== lab) { $('pplay').textContent = lab; $('tplay').textContent = lab; }
  $('sleeplbl').textContent = s.sleep >= 0 ? 'stops in ' + fmtDur(s.sleep) : '';
  if (s.sleep < 0 && $('sleepsel').value !== '0' && Date.now() - sleepSetAt > 2500) $('sleepsel').value = '0';
  if (s.err !== lastErr) { lastErr = s.err; if (s.err) msg('libmsg', s.err, 'err'); }
  if (caps) {
    const i = CAP.at(caps.cues, s.pos);
    if (i !== lastCue) { lastCue = i; showCue(i); }
    const sc = CAP.secAt(caps.secs, s.pos);
    if (sc !== lastSec) { lastSec = sc; $('nowsec').textContent = secLabel(sc); }
  }
}

function tick() {
  if (!curEp) {
    if (NATIVE && Date.now() - lastAdopt > 1500) {
      lastAdopt = Date.now();
      const s = T.state(); if (s && s.id && s.ready) adopt(s);
    }
    return;
  }
  const s = T.state(); if (!s) return;
  if (NATIVE && s.id !== curEp.id) {
    // the service still reports the previous episode (a new one is loading), or something else started it (headset)
    if (s.id && s.ready && Date.now() - loadAt > 4000 && Date.now() - lastAdopt > 1500) { lastAdopt = Date.now(); adopt(s); }
    return;
  }
  st = s;
  if (!NATIVE) {
    if (fbSleepAt && Date.now() >= fbSleepAt || fbSleepEnd && s.pos >= fbSleepEnd) { lp.pause(); fbSleepAt = fbSleepEnd = 0; }
    if (s.playing && Date.now() - lastFbSave > 3000) { lastFbSave = Date.now(); ls('vs_pos_' + curEp.id, s.pos); }
  }
  if (s.ended && curEp && !playedIds.has(curEp.id)) { setPlayed(curEp.id, true); if (!$('pg-lib').hidden) renderLib(); }
  paint();
}
setInterval(tick, 300);
if (!NATIVE) {
  lp.addEventListener('pause', () => { if (curEp && lp.currentTime) ls('vs_pos_' + curEp.id, lp.currentTime); });
  lp.addEventListener('ended', () => {
    if (!curEp) return;
    ls('vs_pos_' + curEp.id, null);
    if (fbSleepEnd) { fbSleepEnd = 0; setPlayed(curEp.id, true); renderLib(); } else libEnded(curEp);
  });
}

/* ---------- controls ---------- */
function onPlay() {
  if (!curEp) return;
  if (NATIVE && !st.ready && !st.playing) {                 // service was stopped (idle) or never loaded it: load again
    if (st.id !== curEp.id || Date.now() - loadAt > 5000) {
      loadAt = Date.now(); const r = T.load(curEp, resumePos(curEp)); if (r.startsWith('ERR')) msg('libmsg', r.slice(4), 'err');
    }
    return;
  }
  if (st.ended) { T.seek(0); T.play(); } else T.toggle();
}
$('pplay').onclick = $('tplay').onclick = onPlay;
$('pback').onclick = $('tback').onclick = () => T.skip(-15);
$('pfwd').onclick = $('tfwd').onclick = () => T.skip(30);
$('pprevsec').onclick = () => T.chapter(-1);
$('pnextsec').onclick = () => T.chapter(1);

function stepSentence(d) {
  if (!caps) return;
  const t = st.pos, i = CAP.at(caps.cues, t);
  const k = d > 0 ? Math.min(caps.cues.length - 1, i + 1) : ((i >= 0 && t - caps.cues[i][0] > 2) ? i : Math.max(0, i - 1));
  const to = caps.cues[k][0];
  T.seek(to); st.pos = to;                               // taps in quick succession keep stepping
  if (k !== lastCue) { lastCue = k; showCue(k); }
}
$('pprevs').onclick = $('tprevs').onclick = () => stepSentence(-1);
$('pnexts').onclick = $('tnexts').onclick = () => stepSentence(1);

const seekEl = $('seek');
seekEl.addEventListener('input', () => { dragging = true; const d = st.dur || (curEp && curEp.secs) || 0; $('tcur').textContent = fmtDur(+seekEl.value / 1000 * d); });
seekEl.addEventListener('change', () => { const d = st.dur || (curEp && curEp.secs) || 0; dragging = false; if (d) { const to = +seekEl.value / 1000 * d; T.seek(to); st.pos = to; } });

(function () {
  const w = $('speeds');
  SPEEDS.forEach(s => { const b = document.createElement('button'); b.textContent = s + 'x'; b.dataset.s = s; b.onclick = () => setSpeedVal(s); w.appendChild(b); });
})();
function paintSpeed() {
  document.querySelectorAll('#speeds button').forEach(b => b.classList.toggle('on', Math.abs(+b.dataset.s - speed()) < 0.001));
  $('spval').textContent = speed().toFixed(2) + 'x';
}
function setSpeedVal(v) { v = Math.round(Math.max(0.5, Math.min(3, v)) * 100) / 100; ls('vs_speed', v); T.rate(v); paintSpeed(); }
$('spdn').onclick = () => setSpeedVal(speed() - 0.05);
$('spup').onclick = () => setSpeedVal(speed() + 0.05);
paintSpeed();

$('sleepsel').onchange = () => { sleepSetAt = Date.now(); T.sleep(+$('sleepsel').value); };

$('cctog').onclick = () => { ls('vs_cc', capOn() ? '0' : '1'); paintStatic(); };

$('mkcaps').onclick = () => {
  try {
    const c = approxCaps(curEp);
    const r = A && A.capSave ? String(A.capSave(curEp.id, JSON.stringify(c))) : 'OK';
    if (r.startsWith('ERR')) throw new Error(r.slice(4));
    curEp.hasCaps = true; capsCache.set(curEp.id, c); caps = c; lastCue = lastSec = -2; tBuilt = '';
    paintStatic(); paint();
  } catch (e) { $('capmsg').className = 'msg err'; $('capmsg').textContent = String(e.message || e); }
};

/* ---------- transcript view ---------- */
function buildTranscript() {
  const stamp = curEp.id + (caps.approx ? 'a' : 'x') + caps.cues.length;
  if (tBuilt === stamp) return;
  const box = $('tbody'); box.innerHTML = ''; curRow = null;
  const frag = document.createDocumentFragment(); let si = -1;
  caps.cues.forEach((c, i) => {
    if (c[4] !== si) {
      si = c[4];
      if (caps.secs.length > 1) {
        const h = document.createElement('div'); h.className = 'thd';
        h.textContent = (caps.secs[si] && caps.secs[si][0]) || ('Part ' + (si + 1)); h.dataset.t = caps.secs[si] ? caps.secs[si][1] : c[0];
        frag.appendChild(h);
      }
    }
    const d = document.createElement('div'); d.className = 'trow' + (c[5] ? ' first' : ''); d.dataset.i = i; d.dataset.t = c[0];
    if (c[5]) { const w = document.createElement('span'); w.className = 'who ' + c[2]; w.textContent = CAP.NAMES[c[2]]; d.appendChild(w); }
    d.appendChild(document.createTextNode(c[3])); frag.appendChild(d);
  });
  box.appendChild(frag); tBuilt = stamp;
}
function markRow(i) {
  if ($('tview').hidden || !caps) return;
  if (curRow) curRow.classList.remove('cur');
  curRow = i >= 0 ? $('tbody').querySelector('.trow[data-i="' + i + '"]') : null;
  if (curRow) { curRow.classList.add('cur'); if (follow) curRow.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}
function setFollow(on) { follow = on; $('tfollow').classList.toggle('on', on); if (on) markRow(lastCue); }
$('tfollow').onclick = () => setFollow(!follow);
['touchmove', 'wheel'].forEach(ev => $('tbody').addEventListener(ev, () => { if (follow) setFollow(false); }, { passive: true }));
$('tbody').addEventListener('click', e => {
  const r = e.target.closest('.trow, .thd'); if (!r || !curEp) return;
  const to = +r.dataset.t; T.seek(to + 0.01); st.pos = to;
  if (!st.playing) T.play();
});
function awakeWanted() { return ls('vs_cc_awake') !== '0'; }
function openTranscript() {
  if (!caps || !curEp) return;
  buildTranscript(); $('ttitle').textContent = curEp.title; $('tmsg').textContent = '';
  $('tview').hidden = false; follow = true; $('tfollow').classList.add('on');
  curRow = null; markRow(lastCue);
  if (awakeWanted() && A && A.keepAwake) A.keepAwake(true);
}
function closeTranscript() {
  if ($('tview').hidden) return;
  $('tview').hidden = true;
  if (A && A.keepAwake) A.keepAwake(awakeNeeded());
}
function plBack() { if (!$('tview').hidden) { closeTranscript(); return true; } return false; }
$('ptrans').onclick = openTranscript;
$('tclose').onclick = closeTranscript;
$('tsrt').onclick = () => { if (caps) exportBlob(new Blob([CAP.toSrt(caps)], { type: 'application/x-subrip' }), safeName(curEp.title) + '.srt', 'application/x-subrip', 'tmsg'); };
$('ttxt').onclick = () => { if (caps) exportBlob(new Blob([CAP.toText(caps, curEp.title)], { type: 'text/plain' }), safeName(curEp.title) + ' transcript.txt', 'text/plain', 'tmsg'); };
$('tshare').onclick = () => {
  if (!caps) return;
  if (A && A.shareText) A.shareText(curEp.title, CAP.toText(caps, curEp.title)); else msg('tmsg', 'Sharing works inside the Android app.', 'err');
};

/* ---------- caption size and listening settings ---------- */
function setZoom(z) {
  z = Math.max(ZOOMS[0], Math.min(ZOOMS[ZOOMS.length - 1], z));
  document.documentElement.style.setProperty('--capsz', z + 'px'); ls('vs_cap_sz', z);
  document.querySelectorAll('#ccsize button').forEach(b => b.classList.toggle('on', +b.dataset.z === z));
}
function stepZoom(d) {
  const z = +ls('vs_cap_sz') || 19; let i = ZOOMS.findIndex(x => x >= z); if (i < 0) i = ZOOMS.length - 1;
  setZoom(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + d))]);
}
setZoom(+ls('vs_cap_sz') || 19);
document.querySelectorAll('#ccsize button').forEach(b => b.onclick = () => setZoom(+b.dataset.z));
$('tsm').onclick = () => stepZoom(-1); $('tbig').onclick = () => stepZoom(1);

(function () {
  const HP = [['toggle', 'Play / pause'], ['fwd30', 'Skip forward 30 seconds'], ['back15', 'Skip back 15 seconds'], ['next', 'Next section'], ['prev', 'Previous section'], ['none', 'Do nothing']];
  if (!NATIVE || !A.pGetOpt) $('hpbox').hidden = true;
  else {
    ['hp_dbl', 'hp_tri'].forEach(k => {
      const sel = $(k); HP.forEach(h => sel.add(new Option(h[1], h[0])));
      sel.value = String(A.pGetOpt(k)); sel.onchange = () => A.pSetOpt(k, sel.value);
    });
    $('rewind').value = String(A.pGetOpt('rewind')); $('rewind').onchange = () => A.pSetOpt('rewind', $('rewind').value);
  }
  $('cc_default').checked = capOn(); $('cc_default').onchange = () => { ls('vs_cc', $('cc_default').checked ? '1' : '0'); paintStatic(); };
  $('cc_awake').checked = awakeWanted(); $('cc_awake').onchange = () => ls('vs_cc_awake', $('cc_awake').checked ? '1' : '0');
})();

/* ---------- browser only: media keys, headset buttons and the system's now-playing card ---------- */
function mediaCard(ep) {
  const ms = navigator.mediaSession; if (!ms || !window.MediaMetadata) return;
  try {
    ms.metadata = new MediaMetadata({ title: ep.title || 'Podcast', artist: ep.show || 'Voice Studio' });
    const on = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) { } };
    on('play', () => T.play()); on('pause', () => T.pause());
    on('seekbackward', () => T.skip(-15)); on('seekforward', () => T.skip(30));
    on('seekto', d => T.seek(d.seekTime));
    on('previoustrack', () => T.skip(-15)); on('nexttrack', () => T.chapter(1));
  } catch (e) { }
}
