import { METRICS, summarize } from '@/features/compare/summary';
import type { Session } from '@/features/session/types';
import { dark, light, type Tokens } from '@/features/tracks/tokens';

// Session report: one self-contained HTML file a teammate can open in any
// browser, without the app. It shows the key numbers, a timeline of bitrate,
// buffer, stalls, markers and errors, the variant ladder, the slowest
// requests and the event log, and carries the full session export inside it,
// so Compare can still load it and the raw JSON is one click away.
//
// Everything from the stream (URL, playlist values, error messages) is
// escaped before it goes into the page. The page loads nothing from the
// network and only runs the small script that saves the embedded JSON.

/** What sessionStore.toExport() returns and Export JSON writes. */
export type SessionExport = Session & {
  format: 'stream-debugger-session';
  version: number;
  exportedAt: string;
  platform?: string;
  userAgent?: string;
  app?: { name?: string; version?: string | null };
};

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

function host(url: string) {
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return m ? m[1] : url;
}

function clock(sec: number, tenths = false) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  const ss = tenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${String(m).padStart(2, '0')}:${ss}`;
}

const mbps = (bps: number | null | undefined) => (bps ? `${(bps / 1e6).toFixed(2)} Mbps` : '–');
const kb = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(2)} MB` : `${Math.round(b / 1e3)} kB`);

function utc(ts: number) {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '–' : `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

function vars(t: Tokens) {
  return [
    `--bg:${t.bg}`,
    `--surface:${t.surface}`,
    `--raised:${t.raised}`,
    `--line:${t.line}`,
    `--line-soft:${t.lineSoft}`,
    `--text:${t.text}`,
    `--text2:${t.text2}`,
    `--text3:${t.text3}`,
    `--select:${t.select}`,
    `--bad:${t.bad}`,
    `--warn:${t.warn}`,
    `--bar:${t.bar}`,
    `--bar-soft:${t.barSoft}`,
    `--v0:${t.variant[0]}`,
    `--v1:${t.variant[1]}`,
    `--v2:${t.variant[2]}`,
  ].join(';');
}

const CSS = `
:root{${vars(light)};color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{${vars(dark)}}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.5 Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:1080px;margin:0 auto;padding:28px 20px 48px}
.mono,code,td.n,th.n{font-family:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
h1{font-size:18px;font-weight:500;margin:0}
h2{font-size:13px;font-weight:500;margin:0;padding:22px 0 8px;border-bottom:1px solid var(--line)}
.sub{color:var(--text3);font-size:12px}
.url{font-size:12px;color:var(--text2);word-break:break-all;margin:4px 0 0}
.meta{display:flex;flex-wrap:wrap;gap:4px 18px;margin-top:10px;color:var(--text2);font-size:12px}
.meta b{font-weight:400;color:var(--text3);margin-right:4px}
.kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));border-left:1px solid var(--line-soft)}
.kpi{padding:10px 12px;border-right:1px solid var(--line-soft);border-bottom:1px solid var(--line-soft)}
.kpi .l{color:var(--text3);font-size:12px}
.kpi .v{font-family:"Geist Mono",ui-monospace,Menlo,Consolas,monospace;font-size:15px;margin-top:2px}
.bad{color:var(--bad)}.warn{color:var(--warn)}
svg{display:block;width:100%;height:auto}
svg text{font:11px "Geist Mono",ui-monospace,Menlo,Consolas,monospace;fill:var(--text3)}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;color:var(--text3);font-size:12px;padding-top:6px}
.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
table{width:100%;border-collapse:collapse;font-size:12px}
th{font-weight:400;color:var(--text3);text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
td{padding:5px 8px;border-bottom:1px solid var(--line-soft);vertical-align:top}
th.n,td.n{text-align:right;white-space:nowrap}
td.u{font-family:"Geist Mono",ui-monospace,Menlo,Consolas,monospace;word-break:break-all;color:var(--text2)}
.scroll{overflow-x:auto}
details{margin-top:8px}
summary{cursor:pointer;color:var(--text2);font-size:12px;padding:6px 0}
.empty{color:var(--text3);font-size:12px;padding:10px 0}
footer{margin-top:28px;padding-top:12px;border-top:1px solid var(--line);color:var(--text3);font-size:12px;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}
button{font:inherit;font-size:12px;color:var(--text);background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:5px 10px;cursor:pointer}
button:hover{background:var(--raised)}
@media print{button{display:none}details{display:block}details>*{display:block}}
`;

// ---- timeline ----

const W = 1000;
const LABEL = 96;
const PLOT = W - LABEL - 8;

interface Lane {
  label: string;
  h: number;
  body: (x: (t: number) => number, y0: number, h: number) => string;
}

/** Keep at most one point per plot pixel; `pick` chooses which one stands for the pixel. */
function thin<T extends { t: number }>(list: T[], x: (t: number) => number, pick: (a: T, b: T) => T): T[] {
  const out: T[] = [];
  let px = -1;
  for (const it of list) {
    const p = Math.round(x(it.t));
    if (p === px && out.length) out[out.length - 1] = pick(out[out.length - 1], it);
    else {
      out.push(it);
      px = p;
    }
  }
  return out;
}

function stepPath(points: { t: number; v: number | null }[], x: (t: number) => number, y: (v: number) => number, end: number) {
  let d = '';
  let open = false;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.v === null) {
      open = false;
      continue;
    }
    const nx = i + 1 < points.length ? points[i + 1].t : end;
    d += `${open ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}H${x(nx).toFixed(1)}`;
    open = true;
  }
  return d;
}

function timeline(s: SessionExport): string {
  const samples = s.samples;
  const end = Math.max(10, samples.length ? samples[samples.length - 1].t : 0, ...s.stalls.map((x) => x.end ?? x.start));
  const x = (t: number) => LABEL + (Math.max(0, Math.min(end, t)) / end) * PLOT;
  const errors = s.events.filter((e) => e.level !== 'info');
  const maxVariant = Math.max(1, s.variants.length - 1);
  const rung = (i: number | null) => (i === null ? 'var(--bar)' : `var(--v${Math.min(2, Math.round((i / maxVariant) * 2))})`);

  const lanes: Lane[] = [];

  lanes.push({
    label: 'Bitrate',
    h: 56,
    body: (xx, y0, h) => {
      const pts = thin(samples, xx, (_a, b) => b).map((p) => ({ t: p.t, v: p.bitrate, variant: p.variant }));
      const max = Math.max(1, ...pts.map((p) => p.v ?? 0)) * 1.1;
      const y = (v: number) => y0 + h - 4 - (v / max) * (h - 8);
      // Variant bands under the line, shaded by ladder rung.
      let bands = '';
      for (let i = 0; i < pts.length; i++) {
        if (pts[i].v === null) continue;
        const nx = i + 1 < pts.length ? pts[i + 1].t : samples[samples.length - 1].t;
        const w = Math.max(0.5, xx(nx) - xx(pts[i].t));
        bands += `<rect x="${xx(pts[i].t).toFixed(1)}" y="${y(pts[i].v as number).toFixed(1)}" width="${w.toFixed(1)}" height="${(y0 + h - 4 - y(pts[i].v as number)).toFixed(1)}" style="fill:${rung(pts[i].variant)}"/>`;
      }
      const line = stepPath(pts, xx, y, samples.length ? samples[samples.length - 1].t : 0);
      return `${bands}<path d="${line}" style="fill:none;stroke:var(--text2)" stroke-width="1.2"/><text x="${LABEL + PLOT}" y="${y0 + 11}" text-anchor="end">${esc(mbps(max / 1.1))} max</text>`;
    },
  });

  lanes.push({
    label: 'Buffer',
    h: 48,
    body: (xx, y0, h) => {
      // Keep the lowest buffer in each pixel, so short dips stay visible.
      const pts = thin(samples, xx, (a, b) => (b.buffer < a.buffer ? { ...b, t: a.t } : a));
      const max = Math.max(1, ...pts.map((p) => p.buffer)) * 1.1;
      const y = (v: number) => y0 + h - 4 - (Math.max(0, v) / max) * (h - 8);
      if (!pts.length) return '';
      let d = `M${xx(pts[0].t).toFixed(1)},${y0 + h - 4}`;
      for (const p of pts) d += `L${xx(p.t).toFixed(1)},${y(p.buffer).toFixed(1)}`;
      d += `L${xx(pts[pts.length - 1].t).toFixed(1)},${y0 + h - 4}Z`;
      return `<path d="${d}" style="fill:var(--bar-soft);stroke:var(--bar)" stroke-width="1"/><text x="${LABEL + PLOT}" y="${y0 + 11}" text-anchor="end">${(max / 1.1).toFixed(1)} s max</text>`;
    },
  });

  if (samples.some((p) => p.latency !== null)) {
    lanes.push({
      label: 'Latency',
      h: 40,
      body: (xx, y0, h) => {
        const pts = thin(samples, xx, (_a, b) => b).map((p) => ({ t: p.t, v: p.latency }));
        const max = Math.max(1, ...pts.map((p) => p.v ?? 0)) * 1.1;
        const y = (v: number) => y0 + h - 4 - (v / max) * (h - 8);
        return `<path d="${stepPath(pts, xx, y, samples[samples.length - 1].t)}" style="fill:none;stroke:var(--select)" stroke-width="1.2"/><text x="${LABEL + PLOT}" y="${y0 + 11}" text-anchor="end">${(max / 1.1).toFixed(1)} s max</text>`;
      },
    });
  }

  if (s.segments.length) {
    lanes.push({
      label: 'Segments',
      h: 28,
      body: (xx, y0, h) => {
        // One tick per download; tall and red when it took longer than the media it carries.
        return s.segments
          .map((g) => {
            const slow = g.duration > 0 && g.loadMs / 1000 > g.duration;
            const tall = slow ? h - 6 : Math.max(3, Math.min(h - 6, (g.loadMs / 1000 / Math.max(0.5, g.duration)) * (h - 6)));
            return `<rect x="${xx(g.t).toFixed(1)}" y="${(y0 + h - 3 - tall).toFixed(1)}" width="1.5" height="${tall.toFixed(1)}" style="fill:${slow ? 'var(--bad)' : 'var(--bar)'}"><title>#${esc(g.sn)} · ${Math.round(g.loadMs)} ms · ${esc(kb(g.bytes))}</title></rect>`;
          })
          .join('');
      },
    });
  }

  const markerT = (m: SessionExport['markers'][number]) => {
    // Markers carry media time or program date-time; map to session time through the samples.
    if (m.mediaTime !== null) {
      const hit = samples.find((p) => p.mediaTime >= (m.mediaTime as number));
      if (hit) return hit.t;
    }
    if (m.pdt !== null) {
      const hit = samples.find((p) => p.liveTs !== null && (p.liveTs as number) >= (m.pdt as number));
      if (hit) return hit.t;
    }
    return null;
  };
  const placedMarkers = s.markers.map((m) => ({ m, t: markerT(m) })).filter((p): p is { m: (typeof s.markers)[number]; t: number } => p.t !== null);
  if (placedMarkers.length) {
    lanes.push({
      label: 'Ad breaks',
      h: 22,
      body: (xx, y0, h) =>
        placedMarkers
          .map(({ m, t }) => {
            const w = m.duration ? Math.max(2, xx(t + m.duration) - xx(t)) : 2;
            return `<rect x="${xx(t).toFixed(1)}" y="${y0 + 4}" width="${w.toFixed(1)}" height="${h - 8}" style="fill:var(--select)" opacity="0.7"><title>${esc(m.label)} · ${clock(t, true)}</title></rect>`;
          })
          .join(''),
    });
  }

  lanes.push({
    label: 'Problems',
    h: 22,
    body: (xx, y0, h) =>
      errors
        .map((e) => `<circle cx="${xx(e.t).toFixed(1)}" cy="${y0 + h / 2}" r="3.5" style="fill:var(--${e.level === 'error' ? 'bad' : 'warn'})"><title>${clock(e.t, true)} · ${esc(e.message)}</title></circle>`)
        .join(''),
  });

  const AXIS = 20;
  const total = lanes.reduce((a, l) => a + l.h, 0) + AXIS;
  let y = 0;
  let body = '';
  for (const l of lanes) {
    body += `<line x1="0" x2="${W}" y1="${y + l.h}" y2="${y + l.h}" style="stroke:var(--line-soft)"/>`;
    body += `<text x="0" y="${y + l.h / 2 + 4}" style="font-family:Geist,ui-sans-serif,system-ui,sans-serif;font-size:12px">${l.label}</text>`;
    body += l.body(x, y, l.h);
    y += l.h;
  }

  // Stalls cross every lane, drawn last so they sit on top.
  const stallRects = s.stalls
    .map((st) => {
      const e = st.end ?? end;
      return `<rect x="${x(st.start).toFixed(1)}" y="0" width="${Math.max(2, x(e) - x(st.start)).toFixed(1)}" height="${y}" style="fill:var(--bad)" opacity="0.18"><title>Stall at ${clock(st.start, true)} · ${(e - st.start).toFixed(1)} s</title></rect>`;
    })
    .join('');

  // Axis: about eight round ticks.
  const steps = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const step = steps.find((v) => end / v <= 8) ?? 3600;
  let axis = '';
  for (let t = 0; t <= end + 0.001; t += step) {
    axis += `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="0" y2="${y}" style="stroke:var(--line-soft)"/><text x="${x(t).toFixed(1)}" y="${y + 14}" text-anchor="middle">${clock(t)}</text>`;
  }

  return `<svg viewBox="0 0 ${W} ${total}" role="img" aria-label="Session timeline">${axis}${body}${stallRects}</svg>`;
}

// ---- tables ----

function table(head: string[], rows: string[][], numeric: boolean[]): string {
  const th = head.map((h, i) => `<th${numeric[i] ? ' class="n"' : ''}>${h}</th>`).join('');
  const tr = rows.map((r) => `<tr>${r.map((c, i) => `<td${numeric[i] ? ' class="n"' : ''}>${c}</td>`).join('')}</tr>`).join('');
  return `<div class="scroll"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`;
}

function segmentRows(list: SessionExport['segments'], variants: SessionExport['variants']) {
  return list.map((g) => {
    const v = g.variant !== null ? variants[g.variant] : undefined;
    const slow = g.duration > 0 && g.loadMs / 1000 > g.duration;
    return [
      clock(g.t, true),
      esc(g.sn),
      v?.height ? `${v.height}p` : g.variant !== null ? `#${g.variant}` : '–',
      esc(kb(g.bytes)),
      g.ttfbMs !== null ? `${Math.round(g.ttfbMs)} ms` : '–',
      `<span${slow ? ' class="bad"' : ''}>${Math.round(g.loadMs)} ms</span>`,
      `${g.duration.toFixed(2)} s`,
    ];
  });
}

const SEG_HEAD = ['At', 'Seq', 'Variant', 'Size', 'First byte', 'Load', 'Media'];
const SEG_NUM = [true, true, false, true, true, true, true];

function eventRows(list: SessionExport['events']) {
  return list.map((e) => [clock(e.t, true), esc(e.kind), `<span class="${e.level === 'error' ? 'bad' : e.level === 'warn' ? 'warn' : ''}">${esc(e.message)}</span>`]);
}

// ---- page ----

export function buildReportHtml(s: SessionExport): string {
  const summary = summarize(s, { platform: s.platform ?? null, appVersion: s.app?.version ?? null });
  const samples = s.samples;
  const watched = samples.length ? samples[samples.length - 1].t : 0;
  const title = `${host(s.url) || 'Session'} · ${utc(s.startedAt)}`;

  const kpis = METRICS.map((m) => ({ m, v: m.get(summary) }))
    .filter(({ m, v }) => v !== null && m.key !== 'droppedPct')
    .map(({ m, v }) => {
      const n = v as number;
      const tone = (m.key === 'stalls' || m.key === 'errors' || m.key === 'stallSec' || m.key === 'rebuffer') && n > 0 ? 'bad' : m.key === 'warnings' && n > 0 ? 'warn' : '';
      let label = m.label;
      if (m.key === 'throughput' && summary.throughputEstimated) label += ' (est.)';
      return `<div class="kpi"><div class="l">${esc(label)}</div><div class="v ${tone}">${esc(m.fmt(n))}</div></div>`;
    })
    .concat(summary.topResolution ? [`<div class="kpi"><div class="l">Top resolution</div><div class="v">${esc(summary.topResolution)}</div></div>`] : [])
    .join('');

  // Time spent on each variant, from the samples.
  const onVariant = new Map<number, number>();
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i].variant;
    const nx = samples[i + 1];
    if (v === null || !nx) continue;
    onVariant.set(v, (onVariant.get(v) ?? 0) + Math.max(0, nx.t - samples[i].t));
  }
  const ladder = s.variants.length
    ? table(
        ['#', 'Resolution', 'Bandwidth', 'Codecs', 'FPS', 'Played'],
        s.variants.map((v, i) => [
          String(v.index ?? i),
          v.width && v.height ? `${v.width}×${v.height}` : '–',
          mbps(v.bandwidth),
          `<span class="mono">${esc(v.codecs ?? '–')}</span>`,
          v.frameRate ? String(v.frameRate) : '–',
          onVariant.get(i) ? `${(((onVariant.get(i) as number) / Math.max(1, watched)) * 100).toFixed(0)} %` : '–',
        ]),
        [true, false, true, false, true, true],
      )
    : '<div class="empty">No master playlist variants were recorded.</div>';

  const stalls = s.stalls.length
    ? table(
        ['Start', 'Length', 'Buffer before'],
        s.stalls.map((st) => {
          const before = [...samples].reverse().find((p) => p.t <= st.start);
          return [clock(st.start, true), st.end === null ? 'still stalled' : `${(st.end - st.start).toFixed(1)} s`, before ? `${before.buffer.toFixed(1)} s` : '–'];
        }),
        [true, true, true],
      )
    : '<div class="empty">No stalls.</div>';

  const markers = s.markers.length
    ? `<h2>Ad breaks and markers <span class="sub">${s.markers.length}</span></h2>${table(
        ['Marker', 'Media time', 'Program time', 'Length'],
        s.markers.map((m) => [esc(m.label), m.mediaTime !== null ? clock(m.mediaTime, true) : '–', m.pdt !== null ? utc(m.pdt) : '–', m.duration ? `${m.duration.toFixed(1)} s` : '–']),
        [false, true, true, true],
      )}`
    : '';

  const slowest = [...s.segments].sort((a, b) => b.loadMs - a.loadMs).slice(0, 10);
  const requests = s.segments.length
    ? `${table(SEG_HEAD, segmentRows(slowest, s.variants), SEG_NUM)}${
        s.segments.length > slowest.length ? `<details><summary>All ${s.segments.length} requests</summary>${table(SEG_HEAD, segmentRows(s.segments, s.variants), SEG_NUM)}</details>` : ''
      }`
    : `<div class="empty">${s.platform === 'web' ? 'No segment requests were recorded.' : 'The native player does not report segment requests. Throughput above is estimated from buffer growth.'}</div>`;

  const problems = s.events.filter((e) => e.level !== 'info');
  const events = `${problems.length ? table(['At', 'Kind', 'Message'], eventRows(problems), [true, false, false]) : '<div class="empty">No errors or warnings.</div>'}${
    s.events.length ? `<details><summary>Full event log (${s.events.length})</summary>${table(['At', 'Kind', 'Message'], eventRows(s.events), [true, false, false])}</details>` : ''
  }`;

  const p = s.props;
  const meta: [string, string][] = [
    ['Recorded', utc(s.startedAt)],
    ['Watched', clock(watched)],
    ['Type', p.isLive ? 'Live' : 'VOD'],
    ['Engine', p.engine || '–'],
    ['Video', [p.videoCodec, p.width && p.height ? `${p.width}×${p.height}` : null, p.frameRate ? `${p.frameRate} fps` : null].filter(Boolean).join(' · ') || '–'],
    ['Audio', p.audioCodec || '–'],
    ['Platform', s.platform || '–'],
    ['App', [s.app?.name, s.app?.version].filter(Boolean).join(' ') || '–'],
  ];

  // The full export rides along for Compare and for scripts. "<" is escaped
  // so no value can close the script element early.
  const payload = JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const jsonName = `session-${new Date(s.startedAt).toISOString().replace(/[:.]/g, '-')}.json`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<meta name="generator" content="Stream Debugger">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header>
<div class="sub">Stream Debugger session report</div>
<h1>${esc(host(s.url) || 'No stream')}</h1>
<p class="url mono">${esc(s.url)}</p>
<div class="meta">${meta.map(([k, v]) => `<span><b>${k}</b>${esc(v)}</span>`).join('')}</div>
</header>
<h2>Key numbers</h2>
<div class="kpis">${kpis}</div>
<h2>Timeline</h2>
${samples.length ? timeline(s) : '<div class="empty">No playback samples were recorded.</div>'}
<div class="legend"><span><i class="sw" style="background:var(--v2)"></i>Variant rung</span><span><i class="sw" style="background:var(--bad);opacity:.4"></i>Stall</span><span><i class="sw" style="background:var(--bad)"></i>Slow segment or error</span><span><i class="sw" style="background:var(--warn)"></i>Warning</span><span><i class="sw" style="background:var(--select)"></i>Latency, ad break</span></div>
<h2>Variants <span class="sub">${s.variants.length}</span></h2>
${ladder}
<h2>Stalls <span class="sub">${s.stalls.length}</span></h2>
${stalls}
${markers}
<h2>Slowest requests <span class="sub">${s.segments.length} total</span></h2>
${requests}
<h2>Errors and warnings <span class="sub">${problems.length}</span></h2>
${events}
<footer>
<span>Exported ${esc(utc(Date.parse(s.exportedAt)))}${s.userAgent ? ` · <span class="mono">${esc(s.userAgent)}</span>` : ''}</span>
<button type="button" id="save-json">Download raw JSON</button>
<span>Open this file in Stream Debugger's Compare screen to compare it with another session.</span>
</footer>
</main>
<script type="application/json" id="stream-debugger-session">${payload}</script>
<script>
document.getElementById('save-json').addEventListener('click', function () {
  var text = document.getElementById('stream-debugger-session').textContent;
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(JSON.parse(text), null, 2)], { type: 'application/json' }));
  a.download = ${JSON.stringify(jsonName)};
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});
</script>
</body>
</html>
`;
}

