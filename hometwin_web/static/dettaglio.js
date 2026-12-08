'use strict';
// Due cose che vivono sopra la Casa:
//  1. la scheda di un tasto (consumo, grafico, registro di accensioni e
//     spegnimenti degli ultimi tre giorni, piu' indietro a richiesta);
//  2. la modifica dei riquadri della Casa (sposta e ridimensiona).

// ---------- scheda del tasto --------------------------------------------------

const DETAIL_DAYS = 3;      // quanto registro si mostra subito
const OLDER_DAYS = 7;       // quanto se ne aggiunge a ogni richiesta

function detailable(entity) {
  const domain = entity.id.split('.')[0];
  if (['switch', 'light', 'fan', 'input_boolean'].includes(domain)) return entity.controlAs !== 'button' && !entity.pulseSeconds;
  const unit = String((entity.attributes || {}).unit_of_measurement || '').toLowerCase();
  return domain === 'sensor' && (unit === 'w' || unit === 'kw');
}

async function fetchDetail(id, start, end) {
  const query = 'api/detail?entity=' + encodeURIComponent(id) + (start ? '&start=' + start : '') + (end ? '&end=' + end : '');
  const response = await fetch(query, { credentials: 'same-origin' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Storico non disponibile');
  return data;
}

async function openDetail(id) {
  S.detail = { id, data: null, older: [], start: null, loading: true, loadingOlder: false, error: null };
  renderDetail();
  try {
    const data = await fetchDetail(id);
    if (!S.detail || S.detail.id !== id) return;
    S.detail.data = data;
    S.detail.start = data.start;
  } catch (error) {
    if (S.detail && S.detail.id === id) S.detail.error = error.message;
  }
  if (S.detail && S.detail.id === id) { S.detail.loading = false; renderDetail(); }
}

async function loadOlderDetail() {
  const detail = S.detail;
  if (!detail || detail.loadingOlder || !detail.start) return;
  detail.loadingOlder = true;
  renderDetail();
  try {
    const end = detail.start, start = end - OLDER_DAYS * 86400;
    const data = await fetchDetail(detail.id, start, end);
    if (S.detail !== detail) return;
    detail.older = data.events.concat(detail.older);
    detail.start = data.start;
  } catch (error) {
    toast(error.message);
  }
  detail.loadingOlder = false;
  renderDetail();
}

function closeDetail() { S.detail = null; renderDetail(); }

// Gli scatti veri: una presa che sparisce e torna non e' uno scatto.
function transitions(events) {
  const list = [];
  events.forEach((event) => {
    const state = event[1];
    if (state !== 'on' && state !== 'off') return;
    if (list.length && list[list.length - 1].state === state) return;
    list.push({ t: event[0], state });
  });
  return list;
}

function dayLabel(seconds) {
  const date = new Date(seconds * 1000), today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (date.toDateString() === today.toDateString()) return 'Oggi';
  if (date.toDateString() === yesterday.toDateString()) return 'Ieri';
  return date.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
}
const clock = (seconds) => new Date(seconds * 1000).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

// Curva a gradini dei Watt nel periodo: la misura della presa se c'e',
// altrimenti la stima per il tempo in cui il tasto e' stato acceso.
function detailSeries(data) {
  if (data.power && data.power.length) return { points: data.power, measured: true };
  const watts = data.estW || 1;
  const points = transitions(data.events).map((item) => [item.t, item.state === 'on' ? watts : 0]);
  return { points, measured: false, binary: !data.estW };
}

function detailChart(data, series) {
  const W = 720, H = 220, left = 44, right = 10, top = 12, bottom = 24;
  const points = series.points;
  if (!points.length) return '<div class="chart-empty">Nessun dato nel periodo.</div>';
  const start = data.start, end = data.end;
  const peak = Math.max.apply(null, points.map((p) => p[1]).concat([1]));
  const topValue = series.binary ? 1.25 : peak * 1.12;
  const x = (t) => left + (Math.max(start, Math.min(end, t)) - start) / (end - start) * (W - left - right);
  const y = (v) => top + (1 - v / topValue) * (H - top - bottom);
  let line = 'M' + x(points[0][0]).toFixed(1) + ' ' + y(points[0][1]).toFixed(1);
  for (let i = 1; i < points.length; i++) line += ' H' + x(points[i][0]).toFixed(1) + ' V' + y(points[i][1]).toFixed(1);
  line += ' H' + x(end).toFixed(1);
  const area = line + ' V' + y(0).toFixed(1) + ' H' + x(points[0][0]).toFixed(1) + ' Z';
  let grid = '';
  if (series.binary) {
    grid += '<text class="axis" x="' + (left - 8) + '" y="' + (y(1) + 4).toFixed(1) + '" text-anchor="end">on</text>'
      + '<text class="axis" x="' + (left - 8) + '" y="' + (y(0) + 4).toFixed(1) + '" text-anchor="end">off</text>';
  } else {
    const raw = topValue / 4, magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((m) => m * magnitude).find((v) => v >= raw) || raw;
    for (let v = 0; v <= topValue; v += step) {
      grid += '<line class="grid" x1="' + left + '" x2="' + (W - right) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/>'
        + '<text class="axis" x="' + (left - 8) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end">' + (v >= 1000 ? fmtNumber(v / 1000, 1) + 'k' : fmtNumber(v, 0)) + '</text>';
    }
  }
  const midnight = new Date(start * 1000); midnight.setHours(24, 0, 0, 0);
  for (let t = midnight.getTime() / 1000; t < end; t += 86400) {
    grid += '<line class="grid" x1="' + x(t).toFixed(1) + '" x2="' + x(t).toFixed(1) + '" y1="' + top + '" y2="' + (H - bottom) + '"/>'
      + '<text class="axis" x="' + (x(t) + 4).toFixed(1) + '" y="' + (H - 6) + '">' + new Date(t * 1000).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric' }) + '</text>';
  }
  return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Consumo negli ultimi ' + DETAIL_DAYS + ' giorni">'
    + grid + '<path d="' + area + '" fill="#22D3EE" fill-opacity=".20"/><path d="' + line + '" fill="none" stroke="#22D3EE" stroke-width="2" stroke-linejoin="round"/>'
    + (series.binary ? '' : '<text class="axis" x="8" y="' + (top + 2) + '">W</text>') + '</svg>';
}

// Energia della curva a gradini, in kWh.
function seriesEnergy(points, end) {
  let energy = 0;
  for (let i = 0; i < points.length; i++) {
    const next = i + 1 < points.length ? points[i + 1][0] : end;
    energy += points[i][1] * Math.max(0, next - points[i][0]) / 3600000;
  }
  return energy;
}

function detailLog(detail, data) {
  // I cicli di lavoro, per gli elettrodomestici dietro una presa che misura.
  if (data.cycles && data.cycles.cycles && data.cycles.cycles.length) {
    const rows = data.cycles.cycles.slice().reverse().map((cycle) =>
      '<p><span><b>' + esc(dayLabel(cycle.start)) + ' · ' + clock(cycle.start) + ' – ' + clock(cycle.end) + '</b>'
      + '<small>' + (cycle.open ? 'forse ancora in corso · ' : '') + fmtDuration(cycle.minutes * 60) + ' di lavoro · ' + fmtNumber(cycle.kWh, 2) + ' kWh</small></span>'
      + '<em>media ' + fmtPower(cycle.avgW) + '</em></p>').join('');
    return '<h3 data-key="log-title">Cicli di lavoro <small>ultimi 7 giorni</small></h3><div class="sheet-log" data-key="log">' + rows + '</div>';
  }
  if (!data.events.length && data.power) return '';
  const list = transitions(detail.older.concat(data.events));
  let html = '', day = null;
  // Il primo elemento e' lo stato all'inizio del periodo, non uno scatto.
  for (let i = list.length - 1; i >= 1; i--) {
    const item = list[i], label = dayLabel(item.t);
    if (label !== day) { html += '<h4>' + esc(label) + '</h4>'; day = label; }
    const lasted = item.t - list[i - 1].t;
    html += '<p class="' + item.state + '"><i></i><span><b>' + clock(item.t) + ' · ' + (item.state === 'on' ? 'Acceso' : 'Spento') + '</b>'
      + '<small>' + (item.state === 'on' ? 'dopo ' + fmtDuration(lasted) + ' spento' : 'è rimasto acceso ' + fmtDuration(lasted)) + '</small></span></p>';
  }
  if (!html) html = '<p class="none">Nessuna accensione o spegnimento in questo periodo.</p>';
  const days = Math.round((data.end - detail.start) / 86400);
  return '<h3 data-key="log-title">Accensioni e spegnimenti <small>ultimi ' + days + ' giorni</small></h3><div class="sheet-log" data-key="log">' + html + '</div>'
    + '<button class="sheet-more" data-key="more" data-detail-older ' + (detail.loadingOlder ? 'disabled' : '') + '>'
    + (detail.loadingOlder ? 'Carico…' : 'Mostra i ' + OLDER_DAYS + ' giorni precedenti') + '</button>';
}

function renderDetail() {
  const wrap = document.getElementById('detail');
  if (!wrap) return;
  const detail = S.detail;
  const entity = detail && S.snap ? S.snap.entities.find((e) => e.id === detail.id) : null;
  wrap.hidden = !entity;
  document.body.classList.toggle('sheet-open', Boolean(entity));
  if (!entity) return;
  const data = detail.data;
  const domain = entity.id.split('.')[0];
  const available = !['unavailable', 'unknown'].includes(entity.state);
  const on = entity.state === 'on';
  const switchable = ['switch', 'light', 'fan', 'input_boolean'].includes(domain);
  let stateLine = !available ? 'Non raggiungibile' : switchable ? (on ? 'Acceso' : 'Spento') : '';
  if (available && switchable && entity.changed) stateLine += ' da ' + fmtDuration(ageSeconds(entity.changed));

  // Da dove viene il numero: qui c'e' lo spazio per dirlo per intero.
  let watts = null, source = 'Consumo non ancora identificato';
  if (entity.nowW != null) { watts = entity.nowW; source = entity.nowPresumed ? 'adesso · dedotto dal contatore generale, la presa non aggiorna la misura' : 'adesso · misurato dalla presa'; }
  else if (entity.estCycle) { watts = entity.estW; source = 'media su ' + (entity.estSamples === 1 ? 'un ciclo completo' : entity.estSamples + ' cicli completi') + ', dall’avvio alla fine'; }
  else if (entity.estW != null) {
    watts = entity.estW;
    source = 'stimato su ' + (entity.estSamples === 1 ? '1 misura' : entity.estSamples + ' misure') + ' del contatore'
      + (entity.estShared ? ' · media del gruppo: finora è scattato solo insieme ad altri ' + entity.estShared : '');
  } else if (domain === 'sensor') { const value = Number(entity.state); if (!isNaN(value)) { watts = value * (String((entity.attributes || {}).unit_of_measurement).toLowerCase() === 'kw' ? 1000 : 1); source = 'adesso · misurato'; } }

  let html = '<div class="sheet-head" data-key="head"><div><h2>' + esc(entity.name) + '</h2><p>' + esc(stateLine) + '</p></div>'
    + (switchable && available ? '<button class="toggle' + (on ? ' on' : '') + '" role="switch" aria-checked="' + on + '" data-act="toggle" data-id="' + esc(entity.id) + '" aria-label="' + esc(entity.name) + '"><span></span></button>' : '')
    + '<button class="sheet-close" data-detail-close aria-label="Chiudi">✕</button></div>';
  html += '<div class="sheet-watts" data-key="watts"><b>' + (watts != null ? fmtPower(watts) : '—') + '</b><small>' + esc(source) + '</small></div>';

  if (detail.loading) html += '<p class="sheet-wait" data-key="wait">Carico lo storico…</p>';
  else if (detail.error) html += '<p class="sheet-wait" data-key="wait">' + esc(detail.error) + '</p>';
  else if (data) {
    const series = detailSeries(data);
    const list = transitions(data.events);
    let onSeconds = 0, switchOns = 0;
    list.forEach((item, i) => {
      if (item.state !== 'on') return;
      if (i > 0) switchOns += 1;
      onSeconds += (i + 1 < list.length ? list[i + 1].t : data.end) - item.t;
    });
    const tiles = [];
    const cycles = data.cycles && data.cycles.avgW ? data.cycles : null;
    if (cycles) {
      tiles.push(['Ciclo medio', fmtPower(cycles.avgW), 'dall’avvio alla fine']);
      tiles.push(['Durata', fmtDuration(cycles.minutes * 60), 'di lavoro']);
      tiles.push(['Energia', fmtNumber(cycles.kWh, 2) + ' kWh', 'a ciclo']);
    }
    if (list.length && !cycles) {
      tiles.push(['Accensioni', String(switchOns), 'in ' + DETAIL_DAYS + ' giorni']);
      tiles.push(['Acceso per', fmtDuration(onSeconds), 'in ' + DETAIL_DAYS + ' giorni']);
    }
    if (!series.binary) {
      const energy = seriesEnergy(series.points, data.end);
      tiles.push(['Energia', (series.measured ? '' : 'circa ') + fmtNumber(energy, energy < 10 ? 2 : 1) + ' kWh', (series.measured ? 'misurata' : 'stimata') + ' in ' + DETAIL_DAYS + ' giorni']);
    }
    html += '<div class="tiles" data-key="tiles">' + tiles.map((t) => '<div><span>' + t[0] + '</span><b>' + esc(t[1]) + '</b><small>' + esc(t[2]) + '</small></div>').join('') + '</div>';
    html += '<h3 data-key="chart-title">' + (series.binary ? 'Quando è stato acceso' : 'Consumo') + ' <small>ultimi ' + DETAIL_DAYS + ' giorni'
      + (series.measured || series.binary ? '' : ' · stima per il tempo acceso') + '</small></h3>'
      + '<div class="chart-wrap" data-key="chart">' + detailChart(data, series) + '</div>';
    html += detailLog(detail, data);
  }
  patch(document.getElementById('detail-body'), html);
}

document.addEventListener('click', (event) => {
  if (event.target.closest('[data-detail-close]') || event.target.id === 'detail') { closeDetail(); return; }
  if (event.target.closest('[data-detail-older]')) loadOlderDetail();
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && S.detail) closeDetail(); });

// ---------- modifica dei riquadri della Casa ----------------------------------

const GRID_COLUMNS = 12, MIN_SPAN = 3, MIN_HEIGHT = 80;

function redrawEditing() {
  S.forceRender = true;
  render();
  S.forceRender = false;
  placeDragged();
}

async function savePanel(layout) {
  const mode = panelMode();
  try {
    const response = await fetch('api/panel', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, layout }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Disposizione non salvata');
    if (S.snap) S.snap.panel = result.panel;
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
}

async function toggleEditing() {
  if (!S.editing) {
    S.editing = true;
    S.panelDraft = null;
    S.panelDraft = panelLayout(S.snap);
    render();
    return;
  }
  const saved = await savePanel(S.panelDraft);
  if (saved) { S.editing = false; S.panelDraft = null; }
  render();
  drawPending(true);
}

async function resetPanel() {
  if (!window.confirm('Riportare la Casa alla disposizione originale?')) return;
  if (await savePanel(null)) { S.editing = false; S.panelDraft = null; }
  render();
  drawPending(true);
}

document.addEventListener('click', (event) => {
  const edit = event.target.closest('[data-edit]');
  if (edit) { if (edit.dataset.edit === 'reset') resetPanel(); else toggleEditing(); return; }
  const auto = event.target.closest('[data-panel-auto]');
  if (auto && S.panelDraft) {
    const panel = S.panelDraft.find((p) => p.id === auto.dataset.panelAuto);
    if (panel) { panel.h = null; render(); drawPending(true); }
  }
});

// Tiene il riquadro trascinato sotto il dito, qualunque posto occupi adesso
// nella griglia (a ogni scambio la griglia si ridisegna).
function placeDragged() {
  const drag = S.dragging;
  if (!drag || drag.kind !== 'move') return;
  const element = document.querySelector('.panel[data-panel="' + drag.id + '"]');
  if (!element) return;
  element.classList.add('dragging');
  element.style.transform = '';
  const rect = element.getBoundingClientRect();
  element.style.transform = 'translate(' + (drag.x - drag.grabX - rect.left).toFixed(0) + 'px,' + (drag.y - drag.grabY - rect.top).toFixed(0) + 'px)';
}

document.addEventListener('pointerdown', (event) => {
  if (!S.editing || !S.panelDraft) return;
  const grip = event.target.closest('.panel-grip'), corner = event.target.closest('.panel-resize');
  if (!grip && !corner) return;
  const element = event.target.closest('.panel');
  const rect = element.getBoundingClientRect();
  event.preventDefault();
  S.dragging = { kind: grip ? 'move' : 'resize', id: element.dataset.panel, x: event.clientX, y: event.clientY,
    grabX: event.clientX - rect.left, grabY: event.clientY - rect.top, lastTarget: null };
  placeDragged();
});

document.addEventListener('pointermove', (event) => {
  const drag = S.dragging;
  if (!drag) return;
  event.preventDefault();
  drag.x = event.clientX; drag.y = event.clientY;
  const draft = S.panelDraft;
  const index = draft.findIndex((p) => p.id === drag.id);
  if (index < 0) return;
  if (drag.kind === 'resize') {
    const element = document.querySelector('.panel[data-panel="' + drag.id + '"]');
    const gridElement = element.parentElement;
    const rect = element.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(gridElement).columnGap) || 0;
    const unit = (gridElement.clientWidth + gap) / GRID_COLUMNS;
    const panel = draft[index];
    if (panelMode() === 'regular') panel.w = Math.max(MIN_SPAN, Math.min(GRID_COLUMNS, Math.round((drag.x - rect.left + gap) / unit)));
    panel.h = Math.max(MIN_HEIGHT, Math.round((drag.y - rect.top) / 10) * 10);
    element.style.gridColumn = 'span ' + panel.w;
    element.style.height = panel.h + 'px';
    element.classList.add('sized');
    const label = element.querySelector('.panel-grip em');
    if (label) label.textContent = panelSizeText(panel);
    drawPending(false);
    return;
  }
  placeDragged();
  // Sopra quale altro riquadro si trova il dito?
  let target = null;
  document.querySelectorAll('.panel-grid .panel').forEach((element) => {
    if (element.dataset.panel === drag.id) return;
    const rect = element.getBoundingClientRect();
    if (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom) target = element.dataset.panel;
  });
  // Dopo uno scambio il dito e' ancora sopra lo stesso riquadro: non si
  // riscambia finche' non ne esce, altrimenti i due ballerebbero.
  if (!target) { drag.lastTarget = null; return; }
  if (target === drag.lastTarget) return;
  const targetIndex = draft.findIndex((p) => p.id === target);
  if (targetIndex < 0) return;
  const moved = draft.splice(index, 1)[0];
  draft.splice(targetIndex, 0, moved);
  drag.lastTarget = target;
  redrawEditing();
}, { passive: false });

['pointerup', 'pointercancel'].forEach((name) => document.addEventListener(name, () => {
  if (!S.dragging) return;
  S.dragging = null;
  document.querySelectorAll('.panel.dragging').forEach((element) => { element.classList.remove('dragging'); element.style.transform = ''; });
  const view = document.getElementById('view');
  view._html = null;      // gli stili messi a mano durante il gesto vanno riallineati
  render();
  drawPending(true);
}));
