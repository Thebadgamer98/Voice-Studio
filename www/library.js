'use strict';
/*
 * Library (1.11): search, sort, group by show, played / unplayed, rename, and the "Up next" queue.
 * The queue is handed to the player service, so the next episode starts with the screen off.
 * In a browser, player.js calls libEnded() and the next one starts here.
 */
const lsj = (k, d) => { try { const v = JSON.parse(ls(k)); return v == null ? d : v; } catch (e) { return d; } };
let upNext = lsj('vs_upnext', []), playedIds = new Set(lsj('vs_played', [])), renaming = null, listOrder = [];
const autoNext = () => ls('vs_auto') !== '0';
const saveUp = () => ls('vs_upnext', JSON.stringify(upNext));
const savePlayed = () => ls('vs_played', JSON.stringify([...playedIds]));
function setPlayed(id, on) { if (on) playedIds.add(id); else playedIds.delete(id); savePlayed(); }
function pullPlayed() {                     // episodes that finished while the page was not watching
  if (!(A && A.pDone)) return;
  const d = String(A.pDone() || ''); if (!d) return;
  d.split(',').forEach(id => { playedIds.add(id); upNext = upNext.filter(x => x !== id); });
  savePlayed(); saveUp();
}

/** What plays after episode `id`: your Up next list, then (if auto-play is on) the unplayed ones below it in the Library. */
function queueAfter(id, eps) {
  const byId = new Map(eps.map(e => [e.id, e])), out = [], seen = new Set([id]);
  const add = x => { const e = byId.get(x); if (e && e.where === 'phone' && !seen.has(x)) { seen.add(x); out.push(e); } };
  upNext.forEach(add);
  if (autoNext()) {
    const order = listOrder.length ? listOrder : defaultOrder(eps);
    order.slice(order.indexOf(id) + 1).forEach(x => { if (!playedIds.has(x)) add(x); });
  }
  return out.slice(0, 30);
}
const defaultOrder = eps => sortEps(eps.slice()).map(e => e.id);
function chaptersFor(ep) {
  const c = getCaps(ep); if (!c || !c.secs || c.secs.length < 2) return '[]';
  return JSON.stringify(c.secs.map((s, i) => [s[0] || ('Part ' + (i + 1)), Math.round(s[1] * 1000)]));
}
function syncQueue() {
  const q = curEp ? queueAfter(curEp.id, allEps()) : [];
  if (A && A.pQueue) A.pQueue(JSON.stringify(q.map(e => ({ id: e.id, ext: e.fmt || 'mp3', title: e.title || '', show: e.show || 'Voice Studio', ch: chaptersFor(e) }))));
  const u = $('upline'); u.hidden = !q.length;
  if (q.length) $('upname').textContent = 'Up next: ' + q[0].title;
  return q;
}
/** A different episode is now loaded (tapped, or started by the queue). */
function libLoaded(ep) {
  upNext = upNext.filter(x => x !== ep.id); saveUp(); pullPlayed(); syncQueue();
}
function libEnded(ep) {                     // browser player only; the phone's service does this itself
  setPlayed(ep.id, true);
  const n = queueAfter(ep.id, allEps())[0];
  if (n) playEp(n); else renderLib();
}
$('upskip').onclick = () => { const n = curEp && queueAfter(curEp.id, allEps())[0]; if (n) { setPlayed(curEp.id, true); playEp(n); } };

function sortEps(eps) {
  const how = $('libsort').value, t = (a, b) => String(a.title).localeCompare(String(b.title), undefined, { numeric: true });
  const d = (a, b) => String(b.created).localeCompare(String(a.created));
  return eps.sort(how === 'old' ? (a, b) => d(b, a) : how === 'title' ? t : how === 'long' ? (a, b) => (b.secs || 0) - (a.secs || 0) : d);
}

function renderUpNext(eps) {
  const byId = new Map(eps.map(e => [e.id, e])), card = $('upcard'), list = $('uplist');
  const have = upNext.filter(id => byId.has(id));
  card.hidden = !have.length; list.innerHTML = '';
  have.forEach((id, i) => {
    const row = document.createElement('div'); row.className = 'uprow';
    const n = document.createElement('span'); n.textContent = (i + 1) + '. ' + byId.get(id).title; row.appendChild(n);
    const mk = (tx, label, f) => { const b = document.createElement('button'); b.className = 'mini'; b.textContent = tx; b.setAttribute('aria-label', label); b.onclick = f; row.appendChild(b); };
    if (i) mk('\u2191', 'Move up', () => { const a = upNext.indexOf(id), p = upNext.indexOf(have[i - 1]); upNext[a] = have[i - 1]; upNext[p] = id; changedQueue(); });
    mk('\u2715', 'Remove from Up next', () => { upNext = upNext.filter(x => x !== id); changedQueue(); });
    list.appendChild(row);
  });
}
function changedQueue() { saveUp(); renderLib(); }

function renderLib() {
  const box = $('eps');
  if (A && A.locations) readLocs();
  if (!A) { box.innerHTML = '<div class="card">The Library is only available in the Android app. In a browser, use the download buttons after building.</div>'; return; }
  pullPlayed();
  const all = allEps();
  $('libtools').hidden = !all.length;
  renderUpNext(all);
  const q = $('libq').value.trim().toLowerCase(), f = ls('vs_libf') || 'all';
  let eps = sortEps(all.slice()).filter(e => (!q || (e.title + ' ' + (e.show || '') + ' ' + (e.voices || '')).toLowerCase().includes(q))
    && (f === 'all' || playedIds.has(e.id) === (f === 'played')));
  const group = $('libgroup').checked;
  if (group) {                              // shows stay in the order of their first episode under the chosen sort
    const g = new Map(); eps.forEach(e => { const k = e.show || 'No show name'; if (!g.has(k)) g.set(k, []); g.get(k).push(e); });
    eps = [].concat(...g.values());
  }
  listOrder = eps.length === all.length ? eps.map(e => e.id) : defaultOrder(all);
  box.innerHTML = '';
  if (!all.length) box.innerHTML = '<div class="card">Nothing here yet. Build a podcast in the Studio tab and it appears here.</div>';
  else if (!eps.length) box.innerHTML = '<div class="card">No episodes match.</div>';
  let head = null;
  eps.forEach(ep => {
    if (group && (ep.show || 'No show name') !== head) { head = ep.show || 'No show name'; const h = document.createElement('h2'); h.className = 'showhd'; h.textContent = head; box.appendChild(h); }
    box.appendChild(epCard(ep));
  });
  if (curEp) syncQueue();
}

function epCard(ep) {
  const d = document.createElement('div'); d.className = 'ep' + (ep.id === nowId ? ' now' : '') + (playedIds.has(ep.id) ? ' played' : '');
  const when = ep.created ? new Date(ep.created).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  const pos = plSavedPos(ep);
  d.innerHTML = '<div class="t">' + esc(ep.title) + (ep.where !== 'phone' ? '<span class="tagw">folder</span>' : '') + (playedIds.has(ep.id) ? '<span class="tagw done">\u2713 played</span>' : '') + '</div><div class="m">' + fmtDur(ep.secs || 0) + ' \u00B7 ' + fmtMB(ep.size || 0) + ' ' + (FMTN[ep.fmt || 'mp3'] || 'MP3') + ' \u00B7 ' + esc(when) + (ep.voices ? ' \u00B7 ' + esc(ep.voices) : '')
    + (pos > 5 ? ' \u00B7 resume at ' + fmtDur(pos) : '') + (ep.hasCaps || ep.caps ? ' \u00B7 CC' : '') + '</div><div class="b"></div>';
  const b = d.querySelector('.b');
  const mk = (tx, f, cls) => { const x = document.createElement('button'); x.textContent = tx; if (cls) x.className = cls; x.onclick = f; b.appendChild(x); return x; };
  mk('\u25B6 Play', async ev => { const bt = ev.currentTarget; bt.disabled = true; try { await ensureLocal(ep, 'Fetching'); playEp(ep); } catch (e) { msg('libmsg', 'Could not open: ' + (e.message || e), 'err'); } bt.disabled = false; }, 'primary');
  if (ep.where === 'phone') {
    const queued = upNext.includes(ep.id);
    mk(queued ? '\u2713 In Up next' : '+ Up next', () => { if (queued) upNext = upNext.filter(x => x !== ep.id); else upNext.push(ep.id); changedQueue(); });
  }
  mk(playedIds.has(ep.id) ? 'Mark unplayed' : 'Mark played', () => { setPlayed(ep.id, !playedIds.has(ep.id)); renderLib(); });
  if (ep.where === 'phone' && A.libRename) mk('Rename', () => { renaming = renaming === ep.id ? null : ep.id; renderLib(); });
  mk('Save to Downloads', async ev => {
    const bt = ev.currentTarget; bt.disabled = true;
    try {
      await ensureLocal(ep, 'Fetching'); msg('libmsg', 'Saving...'); await sleep(30);
      const r = String(A.libExport(ep.id, safeName(ep.show ? ep.show + ' - ' + ep.title : ep.title) + '.' + (ep.fmt || 'mp3')));
      msg('libmsg', r.startsWith('OK:') ? 'Saved to Downloads: ' + r.slice(3) : 'Could not save: ' + r.replace(/^ERR:?\s*/, ''), r.startsWith('OK:') ? 'ok' : 'err');
    } catch (e) { msg('libmsg', 'Could not save: ' + (e.message || e), 'err'); }
    bt.disabled = false;
  });
  const del = mk('Delete', () => {
    if (!del.classList.contains('arm')) { del.classList.add('arm'); del.textContent = 'Tap again to delete'; setTimeout(() => { del.classList.remove('arm'); del.textContent = 'Delete'; }, 3000); return; }
    if (nowId === ep.id) plClose();
    const r = String(A.libDelete(ep.id)); ls('vs_pos_' + ep.id, null); capsCache.delete(ep.id);
    upNext = upNext.filter(x => x !== ep.id); saveUp(); setPlayed(ep.id, false);
    FOLDER_EPS = FOLDER_EPS.filter(e => e.id !== ep.id); if (r.startsWith('ERR')) msg('libmsg', 'Delete problem: ' + r.slice(4), 'err'); renderLib();
  }, 'danger');
  if (renaming === ep.id) {
    const form = document.createElement('div'); form.className = 'rename';
    form.innerHTML = '<label>Title</label><input type="text" class="rt"><label>Show</label><input type="text" class="rs"><div class="b"><button class="primary rsave">Save name</button><button class="rcancel">Cancel</button></div>';
    form.querySelector('.rt').value = ep.title || ''; form.querySelector('.rs').value = ep.show || '';
    form.querySelector('.rcancel').onclick = () => { renaming = null; renderLib(); };
    form.querySelector('.rsave').onclick = () => {
      const t = form.querySelector('.rt').value.trim(), s = form.querySelector('.rs').value.trim();
      if (!t) { msg('libmsg', 'A title is needed.', 'err'); return; }
      const r = String(A.libRename(ep.id, t, s));
      if (r.startsWith('ERR')) { msg('libmsg', 'Could not rename: ' + r.slice(4), 'err'); return; }
      if (curEp && curEp.id === ep.id) { curEp.title = t; curEp.show = s; $('nowtitle').textContent = t; }
      renaming = null; msg('libmsg', 'Renamed.', 'ok'); renderLib();
    };
    d.appendChild(form);
  }
  return d;
}

/* toolbar */
$('libsort').value = ls('vs_libsort') || 'new';
$('libgroup').checked = ls('vs_libgroup') !== '0';
$('libq').oninput = () => renderLib();
$('libsort').onchange = () => { ls('vs_libsort', $('libsort').value); renderLib(); };
$('libgroup').onchange = () => { ls('vs_libgroup', $('libgroup').checked ? '1' : '0'); renderLib(); };
document.querySelectorAll('#libfilter button').forEach(b => {
  b.classList.toggle('on', b.dataset.f === (ls('vs_libf') || 'all'));
  b.onclick = () => { ls('vs_libf', b.dataset.f); document.querySelectorAll('#libfilter button').forEach(x => x.classList.toggle('on', x === b)); renderLib(); };
});
$('upclear').onclick = () => { upNext = []; changedQueue(); };
$('auto_next').checked = autoNext();
$('auto_next').onchange = () => { ls('vs_auto', $('auto_next').checked ? '1' : '0'); if (curEp) syncQueue(); };
