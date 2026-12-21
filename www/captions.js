'use strict';
/*
 * Captions: sentence-level cues for an episode.
 *   caps = { v:1, approx:false, secs:[[sectionTitle, startSec],...], cues:[[startSec, endSec, 'E'|'G', text, sectionIndex, firstOfLine(1|0)],...] }
 * Built exactly at build time (each line's audio length is known). For older episodes an approximate
 * version can be made from the saved script (timing spread by character count).
 */
const CAP = (function () {
  const NAMES = { E: 'Emma', G: 'George' };
  const ABBR = /\b(?:Mr|Mrs|Ms|Dr|St|Mt|No|vs|etc|Jr|Sr|Co|Ltd|Inc)$/i;
  const r2 = x => Math.round(x * 100) / 100;

  /** Split one spoken line into sentences. Keeps "3.5", "Mr. Smith" and "U.S.A" together. */
  function sentences(t) {
    const out = []; let s = 0;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (c === '.' || c === '!' || c === '?' || c === '\u2026') {
        let j = i + 1;
        while (j < t.length && /[.!?\u2026"'\u201D\u2019)\]]/.test(t[j])) j++;
        if (j < t.length && !/\s/.test(t[j])) { i = j - 1; continue; }
        if (c === '.' && ABBR.test(t.slice(s, i))) { i = j - 1; continue; }
        const seg = t.slice(s, j).trim(); if (seg) out.push(seg);
        s = j; i = j - 1;
      }
    }
    const tail = t.slice(s).trim(); if (tail) out.push(tail);
    return out.length ? out : [t.trim()];
  }

  /** Very short fragments ("Right.") ride along with the next sentence so captions do not flicker. */
  function merged(list) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      let cur = list[i];
      while (cur.length < 18 && i + 1 < list.length) { cur += ' ' + list[++i]; }
      out.push(cur);
    }
    return out;
  }

  /**
   * lines: [{spk, t, first, si, title}]   spans: [[startSec, endSec]] one per line (same order)
   */
  function make(lines, spans, approx) {
    const cues = [], secs = [];
    lines.forEach((l, i) => {
      const a = spans[i][0], b = Math.max(spans[i][1], a + 0.05);
      if (l.first) secs.push([l.title || '', r2(a)]);
      const ss = merged(sentences(l.t)), w = ss.map(s => s.length + 8), tot = w.reduce((x, y) => x + y, 0);
      let at = a;
      ss.forEach((s, k) => {
        const d = (b - a) * w[k] / tot;
        cues.push([r2(at), r2(at + d), l.spk, s, l.si, k === 0 ? 1 : 0]);
        at += d;
      });
    });
    return { v: 1, approx: !!approx, secs, cues };
  }

  /** Guess where each line sits when only the total length is known (older episodes). Mirrors the build's silences. */
  function approxSpans(lines, total) {
    const gaps = lines.map((l, i) => i === 0 ? 0 : (l.si !== lines[i - 1].si ? 0.9 : (lines[i - 1].spk === l.spk ? 0.28 : 0.42)));
    const fixed = 0.8 + 1.5 + gaps.reduce((a, b) => a + b, 0), chars = lines.reduce((n, l) => n + l.t.length, 0);
    const per = Math.max(0.01, total - fixed) / Math.max(1, chars);
    let at = 0.8;
    return lines.map((l, i) => { at += gaps[i]; const a = at; at += l.t.length * per; return [a, at]; });
  }

  /** Index of the cue that is current at time t (seconds); -1 before the first cue. */
  function at(cues, t) {
    let lo = 0, hi = cues.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (cues[m][0] <= t + 0.05) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }

  /** Index of the section that is current at time t; -1 if none. */
  function secAt(secs, t) {
    let r = secs.length ? 0 : -1;
    for (let i = 0; i < secs.length; i++) if (secs[i][1] <= t + 0.25) r = i;
    return r;
  }

  const pad = (n, w) => String(n).padStart(w, '0');
  function srtTime(s) {
    const ms = Math.round(s * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, x = Math.floor(ms / 1000) % 60;
    return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(x, 2) + ',' + pad(ms % 1000, 3);
  }

  function toSrt(caps) {
    return caps.cues.map((c, i) => (i + 1) + '\n' + srtTime(c[0]) + ' --> ' + srtTime(Math.max(c[1], c[0] + 0.3)) + '\n'
      + (c[5] ? NAMES[c[2]] + ': ' : '') + c[3] + '\n').join('\n');
  }

  function toText(caps, title) {
    const out = []; let si = -1, para = null;
    if (title) out.push(title, '');
    caps.cues.forEach(c => {
      if (c[4] !== si) {
        si = c[4]; para = null;
        const st = caps.secs[si] && caps.secs[si][0];
        if (st && caps.secs.length > 1) out.push('', '## ' + st, '');
      }
      if (c[5] || para === null) { para = (NAMES[c[2]] || c[2]) + ': ' + c[3]; out.push(para); }
      else out[out.length - 1] += ' ' + c[3];
    });
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  return { NAMES, sentences, make, approxSpans, at, secAt, toSrt, toText };
})();
if (typeof module !== 'undefined') module.exports = CAP;
