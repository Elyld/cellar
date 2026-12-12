// Cellar — frontend. Vanilla JS, no build step.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 86400000;
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const pdate = (s) => new Date(s.slice(0, 10) + 'T00:00:00');
const addDays = (d, n) => new Date(d.getTime() + n * DAY);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmt = (d) => { const x = (d instanceof Date) ? d : pdate(d); return `${MONTHS[x.getMonth()]} ${x.getDate()}`; };
const localISO = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtFull = (d) => { const x = (d instanceof Date) ? d : pdate(d); return `${MONTHS[x.getMonth()]} ${x.getDate()}, ${x.getFullYear()}`; };
const rel = (n) => n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`;

let STYLES = {};
let CACHE = { batches: [], stats: null };

async function api(path, method = 'GET', body) {
  const opt = { method, headers: {}, cache: 'no-store' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(path, opt);
  if (!r.ok) throw new Error((await r.text()).slice(0, 300) || r.statusText);
  return r.status === 204 ? null : r.json();
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2300);
}

// ---------------------------------------------------------------- bits
function ring(pct, size = 62, color = '#d99a3d') {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  const off = c * (1 - Math.min(pct, 100) / 100);
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="#262b26" stroke-width="4"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="4"
      stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" stroke-linecap="round"
      transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="50%" dy=".36em" text-anchor="middle" fill="#e8e3d6" font-size="${size < 50 ? 10 : 12}">
      ${Math.round(pct)}%</text></svg>`;
}

const PHASE = {
  fresh: ['#61675f', 'just set'],
  starting: ['#6f8fa8', 'starting'],
  working: ['#7ea386', 'working'],
  closing: ['#d99a3d', 'closing in'],
  ready: ['#e0a93f', 'ready'],
  done: ['#7ea386', 'finished'],
  failed: ['#b8544a', 'failed'],
  abandoned: ['#5a5f58', 'abandoned'],
};

function chip(b) {
  const sm = STYLES[b.style] || { label: b.style };
  const ph = PHASE[b.forecast.phase] || PHASE.fresh;
  return `<span class="chip"><span class="dot" style="background:${ph[0]}"></span>${esc(sm.label)}</span>`;
}

// ---------------------------------------------------------------- stats strip
function strip() {
  const s = CACHE.stats || { active: 0, ready: 0, total: 0, avg_finish_days: null };
  return `<div class="strip">
    <div class="tile card"><div class="label">active</div><div class="n">${s.active}</div></div>
    <div class="tile card amber"><div class="label">ready now</div><div class="n">${s.ready}</div></div>
    <div class="tile card"><div class="label">batches all time</div><div class="n">${s.total}</div></div>
    <div class="tile card brine"><div class="label">avg finish</div><div class="n">${s.avg_finish_days ?? '—'}<small>days</small></div></div>
  </div>`;
}

// ---------------------------------------------------------------- timeline
function timeline(batches) {
  const live = batches.filter(b => b.status === 'active');
  if (!live.length) return '';
  const t = today0();
  const d0 = addDays(t, -60), d1 = addDays(t, 45);
  const rowH = 27, top = 26, H = top + live.length * rowH + 14;
  const W = 1080, L = 176, R = W - 16;
  const sc = (dt) => L + ((dt - d0) / DAY) * ((R - L) / ((d1 - d0) / DAY));

  let ticks = '';
  for (let i = -60; i <= 45; i += 15) {
    const d = addDays(t, i), x = sc(d);
    ticks += `<line x1="${x}" y1="${top - 6}" x2="${x}" y2="${H - 10}" stroke="#1e231f"/>
      <text x="${x}" y="${top - 12}" text-anchor="middle" fill="#61675f" font-family="ui-monospace,monospace" font-size="9">${fmt(d)}</text>`;
  }

  let rows = '';
  live.forEach((b, i) => {
    const y = top + i * rowH;
    const start = pdate(b.start_date);
    const eta = b.forecast.eta ? pdate(b.forecast.eta) : addDays(start, b.target_days);
    const x0 = sc(start);
    const xRaw = sc(eta);
    const overflow = xRaw > R;
    const x1 = Math.max(Math.min(xRaw, R), x0 + 8);
    const xn = Math.min(Math.max(sc(t), x0), x1);
    const done = b.forecast.phase === 'ready';
    const col = done ? '#e0a93f' : '#7ea386';
    rows += `<g class="bar" data-id="${b.id}">
      <rect class="bg" x="0" y="${y - 2}" width="${W}" height="${rowH - 4}" fill="transparent"/>
      <text class="rowlabel" x="0" y="${y + 14}">${esc(b.name.length > 25 ? b.name.slice(0, 24) + '…' : b.name)}</text>
      <rect x="${x0}" y="${y + 3}" width="${x1 - x0}" height="13" fill="#1b201c" stroke="#2b312b" rx="1"/>
      <rect x="${x0}" y="${y + 3}" width="${Math.max(2, xn - x0)}" height="13" fill="${col}" opacity=".85" rx="1"/>
      ${overflow
        ? `<path d="M${x1 - 9} ${y + 6} l5 3.5 l-5 3.5" fill="none" stroke="#61675f" stroke-width="1.4"/>
           <text x="${x1 - 14}" y="${y + 13}" text-anchor="end" fill="#8b9187" font-family="ui-monospace,monospace" font-size="9.5">${fmt(eta)} ›</text>`
        : `<text x="${x1 + 7}" y="${y + 13}" fill="#8b9187" font-family="ui-monospace,monospace" font-size="9.5">${fmt(eta)}</text>`}
    </g>`;
  });

  const xt = sc(t);
  return `<div class="card tl noprint">
    <div class="label" style="margin-bottom:10px">timeline · 60 days back / 45 forward</div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMin meet" class="axis">
      ${ticks}${rows}
      <line x1="${xt}" y1="${top - 18}" x2="${xt}" y2="${H - 10}" stroke="#d99a3d" stroke-width="1" stroke-dasharray="3 3"/>
      <text x="${xt}" y="${H - 1}" text-anchor="middle" fill="#d99a3d" font-family="ui-monospace,monospace" font-size="9">NOW</text>
    </svg>
  </div>`;
}

// ---------------------------------------------------------------- views
function viewCellar() {
  const bs = CACHE.batches;
  const active = bs.filter(b => b.status === 'active');
  const closed = bs.filter(b => b.status !== 'active');
  let html = strip() + timeline(bs);

  html += `<h2 class="viewtitle">In the cellar <span style="color:var(--dim);font-family:var(--mono);font-size:11px;letter-spacing:.2em;margin-left:8px">// ${active.length}</span></h2>`;
  if (!active.length) {
    html += `<div class="card empty">
      <svg width="46" height="46" viewBox="0 0 32 32"><rect x="6.5" y="5.5" width="19" height="4.4" rx="1.2" fill="none" stroke="#d99a3d" stroke-width="1.4"/><path d="M8.6 10.4h14.8l-1.7 14.1a2.2 2.2 0 0 1-2.2 1.9h-7a2.2 2.2 0 0 1-2.2-1.9z" fill="none" stroke="#7ea386" stroke-width="1.4"/></svg>
      <div>Nothing fermenting. <a href="#/add" style="color:var(--amber)">Start a batch</a>.</div></div>`;
  } else {
    html += `<div class="grid">${active.map(card).join('')}</div>`;
  }
  if (closed.length) {
    html += `<h2 class="viewtitle">Archive <span style="color:var(--dim);font-family:var(--mono);font-size:11px;letter-spacing:.2em;margin-left:8px">// ${closed.length}</span></h2>
      <div class="grid">${closed.map(card).join('')}</div>`;
  }
  return html;
}

function card(b) {
  const f = b.forecast, sm = STYLES[b.style] || { label: b.style };
  const ph = PHASE[f.phase] || PHASE.fresh;
  const eta = f.eta ? fmt(f.eta) : '—';
  const ready = f.phase === 'ready';
  return `<div class="batch card ${ready ? 'ready' : ''}" data-id="${b.id}">
    <div class="top">
      <div style="flex:1;min-width:0">
        <h3 class="nm">${esc(b.name)}</h3>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          ${chip(b)}
          <span class="label" style="letter-spacing:.12em;color:${ph[0]}">${ph[1]}</span>
        </div>
      </div>
      ${ring(f.progress_pct, 58, ready ? '#e0a93f' : '#7ea386')}
    </div>
    <div class="meta">
      ${b.status === 'active'
        ? `<span>day <b>${f.days_elapsed}</b> of ${b.target_days}</span>`
        : `<span>ran <b>${f.days_elapsed}</b>d · target ${b.target_days}d</span>`}
      <span>kinetic <b>${f.kinetic_days}</b></span>
      ${b.salt_pct != null ? `<span>salt <b>${b.salt_pct}%</b></span>` : ''}
      ${b.last_ph != null ? `<span>pH <b style="color:${b.ph_ok === false ? 'var(--red)' : 'var(--ink)'}">${b.last_ph}</b></span>` : ''}
      <span>${f.current_temp_f}°F</span>
    </div>
    <div class="eta">${b.status === 'active'
      ? (ready ? `Ready — <b>${eta}</b>` : `Est. ready <b>${eta}</b> · ${f.remaining_days} kinetic days left`)
      : `${b.status}${b.finished_date ? ' · ' + fmt(b.finished_date) : ''}${b.rating ? ' · ' + '★'.repeat(b.rating) : ''}`}</div>
  </div>`;
}

function viewBatch(id) {
  const b = CACHE.batches.find(x => String(x.id) === String(id));
  if (!b) return `<div class="card empty">Batch not found. <a href="#/cellar" style="color:var(--amber)">Back to the cellar</a>.</div>`;
  const f = b.forecast, sm = STYLES[b.style] || { label: b.style, note: '' };
  const ph = PHASE[f.phase] || PHASE.fresh;
  const ahead = f.ahead_behind_days;

  const gait = (v, cap, col = '#d99a3d') => `<div class="gauge card"><div class="cap">${cap}</div><div class="v" style="color:${col}">${v}</div></div>`;

  let reads = b.readings.slice().sort((x, y) => (x.ts < y.ts ? 1 : -1));
  const readRows = reads.map(r => `<tr>
    <td class="mono">${fmt(r.ts)}</td>
    <td class="mono">${r.temp_f != null ? r.temp_f + '°' : '—'}</td>
    <td class="mono" style="color:${r.ph != null && b.ph_target && r.ph > b.ph_target ? 'var(--red)' : 'inherit'}">${r.ph ?? '—'}</td>
    <td class="mono">${r.activity != null ? '●'.repeat(r.activity) + '○'.repeat(Math.max(0, 5 - r.activity)) : '—'}</td>
    <td style="color:var(--muted)">${esc(r.note)}</td>
    <td style="text-align:right"><button class="tiny" data-delread="${r.id}">del</button></td>
  </tr>`).join('') || `<tr><td colspan="6" style="color:var(--dim);padding:20px 9px">No readings yet — log the first one.</td></tr>`;

  const phNote = b.ph_target
    ? (b.last_ph == null ? `Target pH ≤ ${b.ph_target} — not measured yet.`
      : b.ph_ok ? `pH ${b.last_ph} — under the ${b.ph_target} ceiling. Safe.`
        : `pH ${b.last_ph} — still above the ${b.ph_target} ceiling. Give it more time.`)
    : '';

  return `<div style="display:flex;gap:12px;align-items:center;margin-top:26px">
      <span class="backlink" onclick="location.hash='#/cellar'">← cellar</span>
    </div>
  <div class="detailhead">
    <div style="flex:1">
      <h2>${esc(b.name)}</h2>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        ${chip(b)}
        <span class="label" style="color:${ph[0]}">${ph[1]}</span>
        ${b.vessel ? `<span class="label">${esc(b.vessel)}</span>` : ''}
        <span class="label">started ${fmt(b.start_date)}</span>
      </div>
    </div>
    ${ring(f.progress_pct, 76, f.phase === 'ready' ? '#e0a93f' : '#7ea386')}
  </div>

  <div class="gaugegrid">
    ${gait(f.days_elapsed, 'days elapsed')}
    ${gait(f.kinetic_days + ' / ' + b.target_days, 'kinetic vs target')}
    ${gait(f.remaining_days ?? '—', 'kinetic days left')}
    ${gait(f.eta ? fmt(f.eta) : '—', 'est. ready', '#e0a93f')}
  </div>

  <div class="two-col">
    <div class="card panel">
      <div class="label" style="margin-bottom:12px">readings</div>
      <table class="readings">
        <thead><tr><th>date</th><th>temp</th><th>pH</th><th>activity</th><th>note</th><th></th></tr></thead>
        <tbody>${readRows}</tbody>
      </table>
      <div style="margin-top:20px;border-top:1px solid var(--line);padding-top:16px">
        <div class="label" style="margin-bottom:10px">log a reading</div>
        <form class="stack" id="readform">
          <div class="frow three">
            <input type="number" step="0.1" name="temp_f" placeholder="temp °F" value="${f.current_temp_f}">
            <input type="number" step="0.01" name="ph" placeholder="pH">
            <select name="activity">
              <option value="">activity</option>
              <option value="0">0 · dead</option><option value="1">1 · faint</option>
              <option value="2">2 · some</option><option value="3">3 · steady</option>
              <option value="4">4 · vigorous</option><option value="5">5 · violent</option>
            </select>
          </div>
          <input name="note" placeholder="what you see / smell / taste">
          <div><button class="act" type="submit">log reading</button></div>
        </form>
      </div>
    </div>

    <div>
      <div class="card panel" style="margin-bottom:12px">
        <div class="label" style="margin-bottom:12px">engine</div>
        <div style="display:grid;gap:9px;font-size:13px">
          <div style="display:flex;justify-content:space-between"><span style="color:var(--muted)">current rate</span><span class="mono">${f.rate}× ref</span></div>
          <div style="display:flex;justify-content:space-between"><span style="color:var(--muted)">avg temp</span><span class="mono">${f.avg_temp_f}°F</span></div>
          <div style="display:flex;justify-content:space-between"><span style="color:var(--muted)">vs. 68°F schedule</span><span class="mono" style="color:${ahead > 0 ? 'var(--brine)' : ahead < 0 ? 'var(--red)' : 'inherit'}">${ahead > 0 ? ahead + 'd ahead' : ahead < 0 ? (-ahead) + 'd behind' : 'on schedule'}</span></div>
          ${b.salt_pct != null ? `<div style="display:flex;justify-content:space-between"><span style="color:var(--muted)">salt</span><span class="mono" style="color:${b.salinity_ok === false ? 'var(--red)' : 'inherit'}">${b.salt_pct}%${sm.salt ? ' / ' + sm.salt + '% target' : ''}</span></div>` : ''}
        </div>
        ${phNote ? `<div class="verdict ${b.ph_ok === false ? 'bad' : ''}" style="margin-top:14px">${phNote}</div>` : ''}
        ${sm.note ? `<div class="hint" style="margin-top:12px;font-size:12px">${esc(sm.note)}</div>` : ''}
      </div>

      <div class="card panel">
        <div class="label" style="margin-bottom:12px">manage</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          <button class="act ghost" id="btn-edit">edit</button>
          ${b.status === 'active' ? `<button class="act" id="btn-finish">finish</button>` : ''}
          <button class="act ghost" onclick="printLabels([${b.id}])">jar label</button>
          <button class="act danger" id="btn-del">delete</button>
        </div>
        ${b.verdict ? `<div class="verdict" style="margin-top:14px">${esc(b.verdict)}</div>` : ''}
        ${b.notes ? `<div class="hint" style="margin-top:14px;font-size:12px;white-space:pre-wrap">${esc(b.notes)}</div>` : ''}
      </div>
    </div>
  </div>`;
}

function viewAdd() {
  const opts = Object.entries(STYLES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
  return `<h2 class="viewtitle">Start a batch</h2>
  <div class="card panel" style="max-width:640px">
    <form class="stack" id="addform">
      <div class="frow"><label class="label">name</label>
        <input name="name" placeholder="Kraut batch 13 — caraway" required autofocus></div>
      <div class="frow two"><div><label class="label">style</label><select name="style" id="styleSel">${opts}</select></div>
        <div><label class="label">vessel</label><input name="vessel" placeholder="3L crock"></div></div>
      <div class="frow three">
        <div><label class="label">start date</label><input type="date" name="start_date" id="startDate"></div>
        <div><label class="label">target days @ 68°F</label><input type="number" step="0.5" name="target_days" id="tDays" value="14"></div>
        <div><label class="label">salt %</label><input type="number" step="0.1" name="salt_pct" id="tSalt" value="2"></div>
      </div>
      <div class="frow two">
        <div><label class="label">expected temp °F</label><input type="number" step="1" name="temp_f" id="tTemp" value="68"></div>
        <div><label class="label" style="color:var(--dim)" id="styleHint">&nbsp;</label></div>
      </div>
      <div class="frow"><label class="label">notes</label><textarea name="notes" placeholder="Ingredients, method, what you changed from last time."></textarea></div>
      <div style="display:flex;gap:8px"><button class="act" type="submit">set it going</button>
        <button class="act ghost" type="button" onclick="location.hash='#/cellar'">cancel</button></div>
    </form>
  </div>`;
}

function viewCalc() {
  const opts = Object.entries(STYLES).filter(([k, v]) => v.salt > 0).map(([k, v]) => `<option value="${k}">${esc(v.label)} — ${v.salt}%</option>`).join('');
  return `<h2 class="viewtitle">Salt / brine calculator</h2>
  <div class="two-col" style="max-width:1000px">
    <div class="card panel">
      <form class="stack" id="calcform">
        <div class="frow"><label class="label">style target</label><select name="style" id="cStyle">${opts}</select></div>
        <div class="frow two">
          <div><label class="label">food weight (g)</label><input type="number" step="1" name="food" id="cFood" value="1000"></div>
          <div><label class="label">water added (g)</label><input type="number" step="1" name="water" id="cWater" value="0"></div>
        </div>
        <div class="frow two">
          <div><label class="label">target salt %</label><input type="number" step="0.1" name="pct" id="cPct" value="2.0"></div>
          <div><label class="label">cure #2 (for meat)</label><input type="number" step="0.01" name="cure" id="cCure" placeholder="0.25"></div>
        </div>
      </form>
    </div>
    <div>
      <div class="calc-out" id="calcOut"></div>
      <div class="verdict" id="calcVerdict"></div>
      <div class="hint" style="margin-top:14px;font-size:12px">
        <b style="color:var(--ink)">Dry salt</b> = salt ÷ food weight. <b style="color:var(--ink)">Equilibrium brine</b>
        = salt ÷ (water + food), which is the number that matters when the food is under water.
        Cure #2 at 0.25% of total weight is the standard for long cured meats — never guess it.
      </div>
    </div>
  </div>`;
}

function viewStats() {
  const s = CACHE.stats || {};
  const max = Math.max(...(s.by_style || []).map(x => x.total), 1);
  const rows = (s.by_style || []).map(r => {
    const pct = (n) => (n / max) * 100;
    const goodW = pct(r.good);
    const badW = pct(r.done - r.good);
    const actW = pct(r.total - r.done);
    return `<div class="row">
      <div style="font-size:13px">${esc(r.label)}</div>
      <div class="track" title="${r.good} finished well · ${r.done - r.good} failed · ${r.total - r.done} running">
        <i style="width:${goodW}%;background:#7ea386"></i>
        <i style="width:${badW}%;background:#b8544a"></i>
        <i style="width:${actW}%;background:#3d5443"></i></div>
      <div class="num">${r.total}${r.avg_days ? ' · ' + r.avg_days + 'd' : ''}</div>
    </div>`;
  }).join('') || '<div class="hint">No batches yet.</div>';

  return `${strip()}
  <h2 class="viewtitle">By style</h2>
  <div class="card panel sbar">${rows}</div>
  <div class="hint" style="margin-top:10px;font-size:12px">green = finished well · red = failed or dumped · olive = still running. Bar length is relative to your most-used style. Right side: batch count and average days to finish.</div>

  <h2 class="viewtitle">Data</h2>
  <div class="card panel">
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="act ghost" id="btn-export2">export json</button>
      <button class="act ghost" id="btn-import2">import json</button>
      <button class="act ghost" id="btn-demo">load sample data</button>
      <button class="act danger" id="btn-democlr">clear sample data</button>
    </div>
    <div class="hint" style="margin-top:14px;font-size:12px">
      ${s.readings ?? 0} readings logged. Sample data is flagged and removable — your own batches are never touched by the clear button.
    </div>
  </div>`;
}

// ---------------------------------------------------------------- render
function render() {
  const hash = location.hash || '#/cellar';
  const [, route, arg] = hash.split('/');
  const navItems = [['cellar', 'cellar'], ['add', 'new batch'], ['calc', 'calculator'], ['stats', 'stats']];
  $('#nav').innerHTML = navItems.map(([k, l]) =>
    `<button data-nav="${k}" class="${(route || 'cellar') === k || (route === 'batch' && k === 'cellar') ? 'on' : ''}">${l}</button>`).join('');
  $('#nav').querySelectorAll('[data-nav]').forEach(b => b.onclick = () => { location.hash = '#/' + b.dataset.nav; });

  let html = '';
  if (route === 'batch') html = viewBatch(arg);
  else if (route === 'add') html = viewAdd();
  else if (route === 'calc') html = viewCalc();
  else if (route === 'stats') html = viewStats();
  else html = viewCellar();
  $('#view').innerHTML = html;

  bind();
  $('#footstats').textContent = `${CACHE.batches.length} batches · ${CACHE.stats?.readings ?? 0} readings`;
}

function bind() {
  document.querySelectorAll('.batch').forEach(c => c.onclick = () => { location.hash = '#/batch/' + c.dataset.id; });
  document.querySelectorAll('g.bar').forEach(g => g.onclick = () => { location.hash = '#/batch/' + g.dataset.id; });

  const add = $('#addform');
  if (add) {
    const sd = $('#startDate'); if (sd && !sd.value) sd.value = localISO();
    const sel = $('#styleSel');
    const applyStyle = () => {
      const s = STYLES[sel.value] || {};
      $('#tDays').value = s.days ?? 14;
      $('#tSalt').value = s.salt ?? 2;
      $('#styleHint').textContent = s.note ? s.note.slice(0, 60) : '';
    };
    sel.onchange = applyStyle; applyStyle();
    add.onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(add).entries());
      fd.target_days = parseFloat(fd.target_days); fd.salt_pct = parseFloat(fd.salt_pct); fd.temp_f = parseFloat(fd.temp_f);
      try { const b = await api('/api/batches', 'POST', fd); await refresh(); location.hash = '#/batch/' + b.id; }
      catch (err) { toast('error: ' + err.message); }
    };
  }

  const rf = $('#readform');
  if (rf) {
    rf.onsubmit = async (e) => {
      e.preventDefault();
      const id = location.hash.split('/')[2];
      const fd = Object.fromEntries(new FormData(rf).entries());
      const body = {};
      if (fd.temp_f !== '') body.temp_f = parseFloat(fd.temp_f);
      if (fd.ph !== '') body.ph = parseFloat(fd.ph);
      if (fd.activity !== '') body.activity = parseInt(fd.activity);
      if (fd.note) body.note = fd.note;
      try { await api(`/api/batch/${id}/readings`, 'POST', body); await refresh(); render(); toast('reading logged'); }
      catch (err) { toast('error: ' + err.message); }
    };
  }

  document.querySelectorAll('[data-delread]').forEach(b => b.onclick = async (e) => {
    e.stopPropagation();
    await api('/api/reading/' + b.dataset.delread, 'DELETE');
    await refresh(); render(); toast('reading removed');
  });

  const bid = location.hash.split('/')[2];
  if ($('#btn-del')) $('#btn-del').onclick = () => {
    if (!confirm('Delete this batch and all its readings? This cannot be undone.')) return;
    api('/api/batch/' + bid, 'DELETE').then(async () => { await refresh(); render(); location.hash = '#/cellar'; toast('batch deleted'); });
  };
  if ($('#btn-edit')) $('#btn-edit').onclick = () => editModal(bid);
  if ($('#btn-finish')) $('#btn-finish').onclick = () => finishModal(bid);

  const cf = $('#calcform');
  if (cf) {
    const recalc = () => {
      const food = parseFloat($('#cFood').value) || 0;
      const water = parseFloat($('#cWater').value) || 0;
      const pct = parseFloat($('#cPct').value) || 0;
      const dry = food * pct / 100;
      const total = food + water;
      const eq = total * pct / 100;
      const pctDry = food ? (dry / food) * 100 : 0;
      const pctEq = total ? (eq / total) * 100 : 0;
      const cure = parseFloat($('#cCure').value);
      $('#calcOut').innerHTML = `
        <div class="cell"><div class="label">dry salt (no water)</div><div class="big">${dry.toFixed(1)} g</div>
          <div class="hint" style="font-size:11px">${pctDry.toFixed(2)}% of food</div></div>
        <div class="cell"><div class="label">equilibrium brine salt</div><div class="big">${eq.toFixed(1)} g</div>
          <div class="hint" style="font-size:11px">${pctEq.toFixed(2)}% of ${total.toFixed(0)} g total${cure ? ` · + ${(total * cure / 100).toFixed(2)} g cure #2` : ''}</div></div>`;
      const style = STYLES[$('#cStyle').value] || {};
      const diff = pct - (style.salt || 0);
      const cls = Math.abs(diff) > Math.max(0.6, (style.salt || 0) * 0.3) ? 'bad' : '';
      $('#calcVerdict').className = 'verdict ' + cls;
      $('#calcVerdict').innerHTML = style.salt
        ? `<b>${esc(style.label)}</b> wants about <b>${style.salt}%</b>. You're at <b>${pct.toFixed(1)}%</b> — ${Math.abs(diff) < 0.15 ? 'right on it.' : diff > 0 ? `${diff.toFixed(1)} points salty.` : `${(-diff).toFixed(1)} points light; under-salted ferments go soft and invite trouble.`}`
        : 'Pick a style for a target comparison.';
    };
    cf.oninput = recalc;
    $('#cStyle').oninput = () => { const s = STYLES[$('#cStyle').value]; if (s) $('#cPct').value = s.salt; recalc(); };
    recalc();
  }

  ['btn-export2', 'btn-import2', 'btn-demo', 'btn-democlr'].forEach(k => {
    const el = $('#' + k); if (el) el.onclick = () => ({
      'btn-export2': doExport, 'btn-import2': doImport,
      'btn-demo': async () => { await api('/api/demo/seed', 'POST'); await refresh(); render(); toast('sample data loaded'); },
      'btn-democlr': async () => {
        if (!confirm('Remove all sample batches?')) return;
        const r = await api('/api/demo/clear', 'POST'); await refresh(); render(); toast(`${r.cleared} sample batches cleared`);
      }
    })[k]();
  });
}

function editModal(bid) {
  const b = CACHE.batches.find(x => String(x.id) === String(bid));
  const m = document.createElement('div');
  m.className = 'modal-bg';
  m.innerHTML = `<div class="modal"><h3>Edit batch</h3><form class="stack" id="editform">
    <div class="frow"><label class="label">name</label><input name="name" value="${esc(b.name)}"></div>
    <div class="frow two"><div><label class="label">vessel</label><input name="vessel" value="${esc(b.vessel || '')}"></div>
      <div><label class="label">start date</label><input type="date" name="start_date" value="${b.start_date.slice(0, 10)}"></div></div>
    <div class="frow three">
      <div><label class="label">target days</label><input type="number" step="0.5" name="target_days" value="${b.target_days}"></div>
      <div><label class="label">salt %</label><input type="number" step="0.1" name="salt_pct" value="${b.salt_pct ?? ''}"></div>
      <div><label class="label">temp °F</label><input type="number" step="1" name="temp_f" value="${b.temp_f}"></div></div>
    <div class="frow"><label class="label">notes</label><textarea name="notes">${esc(b.notes || '')}</textarea></div>
    <div style="display:flex;gap:8px"><button class="act" type="submit">save</button>
      <button class="act ghost" type="button" data-close>cancel</button></div>
  </form></div>`;
  document.getElementById('modals').appendChild(m);
  m.querySelector('[data-close]').onclick = () => m.remove();
  m.onclick = (e) => { if (e.target === m) m.remove(); };
  m.querySelector('#editform').onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target).entries());
    ['target_days', 'salt_pct', 'temp_f'].forEach(k => { fd[k] = fd[k] === '' ? null : parseFloat(fd[k]); });
    Object.keys(fd).forEach(k => { if (fd[k] === null) delete fd[k]; });
    await api('/api/batch/' + bid, 'PATCH', fd);
    m.remove(); await refresh(); render(); toast('saved');
  };
}

function finishModal(bid) {
  const m = document.createElement('div');
  m.className = 'modal-bg';
  m.innerHTML = `<div class="modal"><h3>Close the batch</h3><form class="stack" id="finform">
    <div class="frow"><label class="label">outcome</label><select name="status">
      <option value="done">finished — good</option><option value="failed">failed / dumped</option>
      <option value="abandoned">abandoned</option></select></div>
    <div class="frow two"><div><label class="label">finished</label><input type="date" name="finished_date"></div>
      <div><label class="label">rating</label><select name="rating">
        <option value="">—</option><option value="5">5 · do it again</option><option value="4">4</option>
        <option value="3">3</option><option value="2">2</option><option value="1">1 · never again</option></select></div></div>
    <div class="frow"><label class="label">verdict — what you'd change</label><textarea name="verdict" placeholder="Two days shorter next time; more garlic."></textarea></div>
    <div style="display:flex;gap:8px"><button class="act" type="submit">close batch</button>
      <button class="act ghost" type="button" data-close>cancel</button></div>
  </form></div>`;
  document.getElementById('modals').appendChild(m);
  m.querySelector('input[name=finished_date]').value = localISO();
  m.querySelector('[data-close]').onclick = () => m.remove();
  m.onclick = (e) => { if (e.target === m) m.remove(); };
  m.querySelector('#finform').onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target).entries());
    const body = { status: fd.status, finished_date: fd.finished_date, verdict: fd.verdict };
    if (fd.rating) body.rating = parseInt(fd.rating);
    await api('/api/batch/' + bid, 'PATCH', body);
    m.remove(); await refresh(); render(); toast('batch closed');
  };
}

function printLabels(ids) {
  const list = ids ? CACHE.batches.filter(b => ids.includes(b.id)) : CACHE.batches.filter(b => b.status === 'active');
  if (!list.length) return toast('nothing to label');
  const cards = list.map(b => {
    const sm = STYLES[b.style] || { label: b.style };
    return `<div class="jarlabel">
      <div style="font-family:Georgia,serif;font-size:16px;line-height:1.25;margin-bottom:7px">${esc(b.name)}</div>
      <div style="font-family:ui-monospace,monospace;font-size:9.5px;letter-spacing:.1em;text-transform:uppercase;color:#555">${esc(sm.label)}${b.vessel ? ' · ' + esc(b.vessel) : ''}</div>
      <div style="display:flex;gap:16px;margin-top:11px;font-family:ui-monospace,monospace;font-size:11px">
        <span>start ${fmt(b.start_date)}</span>
        ${b.salt_pct != null ? `<span>salt ${b.salt_pct}%</span>` : ''}
        <span>ready ~${b.forecast.eta ? fmt(b.forecast.eta) : '?'}</span>
      </div>
      <div style="height:5px;background:#ddd6c4;margin-top:10px;overflow:hidden"><div style="height:100%;width:${Math.min(100, b.forecast.progress_pct)}%;background:#8a6428"></div></div>
      <div style="font-family:ui-monospace,monospace;font-size:9px;margin-top:5px;color:#666">CELLAR · ${b.forecast.progress_pct}% · day ${b.forecast.days_elapsed}</div>
    </div>`;
  }).join('');
  const m = document.createElement('div');
  m.className = 'modal-bg';
  m.innerHTML = `<div class="modal wide"><div class="noprint" style="display:flex;align-items:center;margin-bottom:16px">
      <h3 style="margin:0">Jar labels</h3>
      <div style="margin-left:auto;display:flex;gap:8px">
        <button class="act" onclick="window.print()">print</button>
        <button class="act ghost" data-close>close</button></div></div>
    <div class="labelgrid">${cards}</div></div>`;
  document.getElementById('modals').appendChild(m);
  m.querySelector('[data-close]').onclick = () => m.remove();
  m.onclick = (e) => { if (e.target === m) m.remove(); };
}

async function doExport() {
  const data = await api('/api/export');
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cellar-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
}

function doImport() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const text = await inp.files[0].text();
    try {
      const r = await api('/api/import', 'POST', JSON.parse(text));
      await refresh(); render(); toast(`imported ${r.imported_batches} batches`);
    } catch (e) { toast('import failed: ' + e.message); }
  };
  inp.click();
}

async function refresh() {
  const [batches, stats] = await Promise.all([api('/api/batches'), api('/api/stats')]);
  CACHE.batches = batches; CACHE.stats = stats;
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

(async () => {
  STYLES = await api('/api/styles');
  await refresh();
  render();
  $('#btn-labels').onclick = () => printLabels(null);
  $('#btn-export').onclick = doExport;
  $('#btn-import').onclick = doImport;
  window.printLabels = printLabels;
})().catch(e => { $('#view').innerHTML = `<div class="card empty">Could not load: ${esc(e.message)}</div>`; });
