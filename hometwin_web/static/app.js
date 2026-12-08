'use strict';
// HomeTwin Web — interfaccia. Nessuna libreria: la pagina chiede al server del
// Mac mini una fotografia della casa ogni pochi secondi e ridisegna solo le
// schede che sono cambiate.

const POLL_MS = 3000;
const HISTORY_REFRESH_MS = 60000;
const STALE_MEASURE_S = 600;   // come `ManagedLoad.staleMeasureAfter` nell'app
const CASA_HISTORY_HOURS = 50;  // due giorni pieni: grafico di oggi + confronto con ieri

const S = {
  snap: null,
  tab: (location.hash || '').slice(1) || localStorage.getItem('hometwin.tab') || 'casa',
  roomId: localStorage.getItem('hometwin.room') || null,
  range: Number(localStorage.getItem('hometwin.range')) || 24,
  casaPeriod: localStorage.getItem('hometwin.period') || 'today',
  favPage: 0,
  history: {},          // ore -> { at, points }
  pressing: false,
  pending: {},          // id -> stato ottimistico in attesa di conferma
  offline: false,
  flash: {},            // id -> riquadro appena premuto (verde fluo)
  detail: null,         // scheda del tasto aperta
  editing: false,       // modifica dei riquadri della Casa
  panelDraft: null,
  dragging: null,
};

// La barra dell'app: due voci, l'orb di HomeMind al centro, altre due voci.
// HomeMind e le Automazioni vivono sul telefono: al posto delle Automazioni
// qui ci sono le Stanze, che nell'app si aprono dalla card della casa.
const TABS = [
  { id: 'casa', label: 'Casa', icon: 'housefill' },
  { id: 'energia', label: 'Energia', icon: 'boltfill' },
  { id: 'sicurezza', label: 'Sicurezza', icon: 'shieldhalf' },
  { id: 'stanze', label: 'Stanze', icon: 'rooms' },
];

const $ = (id) => document.getElementById(id);
const esc = (text) => String(text == null ? '' : text).replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- formati ---------------------------------------------------------

function fmtNumber(value, digits) {
  return Number(value).toLocaleString('it-IT', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}
function fmtPower(watts) {
  if (watts == null || isNaN(watts)) return '—';
  if (Math.abs(watts) >= 1000) return Number(watts / 1000).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kW';
  return fmtNumber(watts, 0) + ' W';
}
function ageSeconds(iso) {
  if (!iso) return null;
  const then = Date.parse(iso);
  return isNaN(then) ? null : Math.max(0, (Date.now() - then) / 1000);
}
function fmtDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return 'meno di 1 min';
  if (minutes < 60) return minutes + ' min';
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 48) return hours + ' h' + (rest ? ' ' + rest + ' min' : '');
  return Math.floor(hours / 24) + ' g ' + (hours % 24) + ' h';
}
function fmtAge(seconds) {
  if (seconds == null) return '';
  if (seconds < 60) return 'adesso';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + ' min fa';
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours + ' h fa';
  return Math.floor(hours / 24) + ' giorni fa';
}
function fmtClock(iso) {
  const date = new Date(iso);
  if (isNaN(date)) return '';
  const today = new Date().toDateString() === date.toDateString();
  const time = date.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  return today ? 'oggi ' + time : date.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) + ' ' + time;
}

// ---------- lettura delle entita' -------------------------------------------

const domainOf = (entity) => entity.id.split('.')[0];
const kindOf = (entity) => entity.controlAs || domainOf(entity);
const isUnavailable = (entity) => entity.state === 'unavailable' || entity.state === 'unknown' || entity.state == null;

function stateOf(entity) {
  const pending = S.pending[entity.id];
  return pending && pending.until > Date.now() ? pending.state : entity.state;
}
function isOn(entity) {
  const state = stateOf(entity);
  switch (domainOf(entity)) {
    case 'climate': return state !== 'off' && !isUnavailable(entity);
    case 'cover': return state === 'open' || state === 'opening';
    case 'lock': return state === 'unlocked';
    case 'person': case 'device_tracker': return state === 'home';
    case 'media_player': return state === 'playing';
    default: return state === 'on';
  }
}

const BINARY_TEXT = {
  door: ['Aperta', 'Chiusa'], window: ['Aperta', 'Chiusa'], opening: ['Aperto', 'Chiuso'],
  garage_door: ['Aperto', 'Chiuso'], motion: ['Movimento', 'Nessun movimento'],
  occupancy: ['Occupato', 'Libero'], presence: ['Presente', 'Assente'],
  problem: ['Problema', 'Regolare'], connectivity: ['Connesso', 'Disconnesso'],
  battery: ['Scarica', 'Carica'], battery_charging: ['In carica', 'Non in carica'],
  plug: ['Collegato', 'Scollegato'], lock: ['Aperta', 'Chiusa'], smoke: ['Fumo', 'Regolare'],
  moisture: ['Bagnato', 'Asciutto'], safety: ['Pericolo', 'Sicuro'], running: ['In funzione', 'Fermo'],
  update: ['Aggiornamento', 'Aggiornato'], tamper: ['Manomesso', 'Regolare'],
};
const ALERT_CLASSES = ['door', 'window', 'opening', 'garage_door', 'problem', 'smoke', 'moisture', 'safety', 'tamper', 'motion'];
const CLIMATE_TEXT = { off: 'Spento', cool: 'Raffredda', heat: 'Riscalda', dry: 'Deumidifica', fan_only: 'Ventila', auto: 'Auto', heat_cool: 'Auto' };
const COVER_TEXT = { open: 'Aperto', closed: 'Chiuso', opening: 'In apertura', closing: 'In chiusura', stopped: 'Fermo' };
const MEDIA_TEXT = { playing: 'In riproduzione', paused: 'In pausa', idle: 'Fermo', off: 'Spento', standby: 'Standby' };

function stateText(entity) {
  if (isUnavailable(entity)) return 'Non raggiungibile';
  const state = stateOf(entity);
  const attrs = entity.attributes || {};
  switch (domainOf(entity)) {
    case 'binary_sensor': {
      const pair = BINARY_TEXT[attrs.device_class] || ['Attivo', 'Inattivo'];
      return state === 'on' ? pair[0] : pair[1];
    }
    case 'person': case 'device_tracker':
      return state === 'home' ? 'In casa' : state === 'not_home' ? 'Fuori' : state;
    case 'lock': return state === 'locked' ? 'Chiusa' : state === 'unlocked' ? 'Aperta' : state;
    case 'climate': return CLIMATE_TEXT[state] || state;
    case 'cover': return COVER_TEXT[state] || state;
    case 'media_player': return MEDIA_TEXT[state] || state;
    case 'sensor': return sensorText(entity);
    default: return state === 'on' ? 'Acceso' : state === 'off' ? 'Spento' : state;
  }
}
function sensorText(entity) {
  const attrs = entity.attributes || {};
  const unit = attrs.unit_of_measurement || '';
  const raw = entity.state;
  if (attrs.device_class === 'timestamp') return fmtClock(raw);
  const value = Number(raw);
  if (raw !== '' && !isNaN(value)) {
    const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
    return fmtNumber(value, digits) + (unit ? ' ' + unit : '');
  }
  return String(raw).replace(/_/g, ' ') + (unit ? ' ' + unit : '');
}

function iconFor(entity) {
  if (entity.icon && SF_TO_ICON[entity.icon]) return SF_TO_ICON[entity.icon];
  const attrs = entity.attributes || {};
  const text = (entity.name + ' ' + entity.id).toLowerCase();
  switch (domainOf(entity)) {
    case 'light': return 'bulb';
    case 'climate': return 'thermo';
    case 'lock': return isOn(entity) ? 'unlock' : 'lock';
    case 'person': case 'device_tracker': return 'person';
    case 'media_player': return 'speaker';
    case 'fan': return 'fan';
    case 'cover': return /garage|cancello|gate/.test(text) ? 'garage' : 'window';
    case 'binary_sensor':
      if (['door', 'garage_door', 'opening'].includes(attrs.device_class)) return 'door';
      if (attrs.device_class === 'window') return 'window';
      if (['motion', 'occupancy', 'presence'].includes(attrs.device_class)) return 'motion';
      if (attrs.device_class === 'problem') return 'warning';
      return 'sensor';
    case 'sensor':
      if (['power', 'energy', 'current', 'voltage', 'power_factor'].includes(attrs.device_class)) return 'bolt';
      if (attrs.device_class === 'temperature') return 'thermo';
      if (['humidity', 'moisture'].includes(attrs.device_class)) return 'drop';
      if (attrs.device_class === 'battery') return 'battery';
      if (['speed', 'distance'].includes(attrs.device_class)) return 'gauge';
      if (['duration', 'timestamp'].includes(attrs.device_class)) return 'clock';
      return 'sensor';
    default:
      if (/luc[ei]|lamp|light/.test(text)) return 'bulb';
      if (/irrig|sprinkler/.test(text)) return 'sprinkler';
      if (/cancello|garage/.test(text)) return 'garage';
      return 'plug';
  }
}

// Aprire la casa sulla strada non deve partire da un tocco sbagliato.
function needsConfirm(entity, action) {
  const text = (entity.name + ' ' + entity.id).toLowerCase();
  if (domainOf(entity) === 'lock' && action === 'unlock') return 'Aprire la serratura «' + entity.name + '»?';
  if (/cancello|garage|gate|portone/.test(text) && action !== 'turn_off' && action !== 'close' && action !== 'stop') {
    return 'Azionare «' + entity.name + '»?';
  }
  return null;
}

// ---------- schede ----------------------------------------------------------

function entityCard(entity) {
  const kind = kindOf(entity);
  const unavailable = isUnavailable(entity);
  const on = !unavailable && isOn(entity);
  const pending = S.pending[entity.id] && S.pending[entity.id].until > Date.now();
  const classes = ['card', 'entity', 'kind-' + kind];
  if (on) classes.push('on');
  if (unavailable) classes.push('unavailable');
  if (pending) classes.push('pending');
  if (isFlashing(entity.id)) classes.push('flash');
  let body = '';
  let control = '';
  const id = esc(entity.id);

  if (unavailable) {
    body = '<div class="value muted">Non raggiungibile</div>';
  } else if (kind === 'button') {
    const symbol = entity.buttonSymbol === 'plus' ? 'plus' : entity.buttonSymbol === 'minus' ? 'minus' : null;
    control = '<button class="press" data-act="press" data-id="' + id + '" aria-label="Premi ' + esc(entity.name) + '">'
      + icon(iconFor(entity)) + (symbol ? '<span class="symbol">' + icon(symbol) + '</span>' : '') + '<span>Premi</span></button>';
  } else if (['switch', 'light', 'fan', 'input_boolean'].includes(kind)) {
    body = '<div class="value">' + esc(stateText(entity))
      + (estimateText(entity) ? '<small data-key="est">' + esc(estimateText(entity)) + '</small>' : '') + '</div>';
    control = '<button class="toggle' + (on ? ' on' : '') + '" role="switch" aria-checked="' + on + '" data-act="toggle" data-id="' + id
      + '" aria-label="' + esc(entity.name) + '"><span></span></button>';
  } else if (kind === 'climate') {
    const attrs = entity.attributes || {};
    const current = attrs.current_temperature;
    const target = attrs.temperature;
    const modes = Array.isArray(attrs.hvac_modes) ? attrs.hvac_modes : [];
    body = '<div class="value big">' + (current != null ? fmtNumber(current, 1) + '°' : '—')
      + '<small>' + esc(stateText(entity)) + (attrs.current_humidity != null ? ' · ' + fmtNumber(attrs.current_humidity, 0) + '% um.' : '') + '</small></div>';
    control = '<div class="chips">' + modes.map((mode) => '<button class="chip' + (stateOf(entity) === mode ? ' active' : '')
      + '" data-act="set_mode" data-id="' + id + '" data-value="' + esc(mode) + '">' + esc(CLIMATE_TEXT[mode] || mode) + '</button>').join('') + '</div>';
    if (target != null && stateOf(entity) !== 'off') {
      const step = Number(attrs.target_temp_step) || 0.5;
      control += '<div class="stepper"><button data-act="set_temperature" data-id="' + id + '" data-value="' + (Number(target) - step) + '" aria-label="Abbassa">' + icon('minus')
        + '</button><span>' + fmtNumber(target, 1) + '°</span><button data-act="set_temperature" data-id="' + id + '" data-value="' + (Number(target) + step) + '" aria-label="Alza">' + icon('plus') + '</button></div>';
    }
  } else if (kind === 'cover') {
    body = '<div class="value">' + esc(stateText(entity)) + '</div>';
    control = '<div class="triple"><button data-act="open" data-id="' + id + '" aria-label="Apri">' + icon('up') + '</button>'
      + '<button data-act="stop" data-id="' + id + '" aria-label="Ferma">' + icon('stop') + '</button>'
      + '<button data-act="close" data-id="' + id + '" aria-label="Chiudi">' + icon('down') + '</button></div>';
  } else if (kind === 'lock') {
    body = '<div class="value">' + esc(stateText(entity)) + '</div>';
    control = '<button class="pill-button" data-act="' + (on ? 'lock' : 'unlock') + '" data-id="' + id + '">' + (on ? 'Chiudi' : 'Apri') + '</button>';
  } else if (kind === 'media_player') {
    const attrs = entity.attributes || {};
    const title = [attrs.media_title, attrs.media_artist].filter(Boolean).join(' · ');
    body = '<div class="value">' + esc(stateText(entity)) + (title ? '<small>' + esc(title) + '</small>' : '') + '</div>';
    control = '<div class="triple"><button data-act="previous" data-id="' + id + '" aria-label="Precedente">' + icon('prev') + '</button>'
      + '<button data-act="play_pause" data-id="' + id + '" aria-label="Riproduci o pausa">' + icon('play') + '</button>'
      + '<button data-act="next" data-id="' + id + '" aria-label="Successivo">' + icon('next') + '</button></div>';
    if (attrs.volume_level != null) {
      const volume = Number(attrs.volume_level);
      control += '<div class="stepper"><button data-act="set_volume" data-id="' + id + '" data-value="' + Math.max(0, volume - 0.05).toFixed(2) + '" aria-label="Volume giu">' + icon('minus')
        + '</button><span>' + Math.round(volume * 100) + '%</span><button data-act="set_volume" data-id="' + id + '" data-value="' + Math.min(1, volume + 0.05).toFixed(2) + '" aria-label="Volume su">' + icon('plus') + '</button></div>';
    }
  } else {
    const alert = domainOf(entity) === 'binary_sensor' && on && ALERT_CLASSES.includes((entity.attributes || {}).device_class);
    if (alert) classes.push('alert');
    body = '<div class="value">' + esc(stateText(entity)) + '</div>';
  }

  return '<article class="' + classes.join(' ') + '" data-key="' + id + '"' + (detailable(entity) ? ' data-detail="' + id + '"' : '') + '>'
    + '<div class="entity-head"><span class="glyph">' + icon(iconFor(entity)) + '</span><h3>' + esc(entity.name) + '</h3></div>'
    + body + control + '</article>';
}

function loadState(load) {
  const off = ['off', 'unavailable', 'unknown'].includes(load.switchState);
  if (load.shed) return { key: 'shed', text: 'Staccato dalla protezione' + (load.shedSince ? ' · ' + fmtAge(ageSeconds(load.shedSince)) : '') };
  if (load.switchState === 'unavailable' || load.switchState === 'unknown') return { key: 'offline', text: 'Presa non raggiungibile' };
  if (off) return { key: 'off', text: 'Presa spenta' };
  if (load.presumedW != null) return { key: 'running', text: 'In funzione · dedotto dal contatore' };
  if (load.powerW == null) return { key: 'unknown', text: 'Presa accesa · consumo non misurato' };
  const age = ageSeconds(load.powerUpdated);
  if (load.powerW >= load.runningAboveW) {
    if (age != null && age > STALE_MEASURE_S) return { key: 'unknown', text: 'Presa accesa · ultimo consumo ' + fmtAge(age) };
    return { key: 'running', text: 'In funzione' };
  }
  const suffix = age != null && age > STALE_MEASURE_S ? ' · letto ' + fmtAge(age) : '';
  return load.powerW < 2 ? { key: 'idle', text: 'Spento' + suffix } : { key: 'idle', text: 'In attesa' + suffix };
}

function loadCard(load, limitW) {
  const state = loadState(load);
  const showPower = state.key === 'running' || (state.key === 'idle' && load.powerW != null);
  const watts = load.presumedW != null ? load.presumedW : load.powerW;
  const share = showPower && limitW ? Math.min(100, Math.max(0, watts / limitW * 100)) : 0;
  const cycle = load.cycle && load.cycle.avgW ? load.cycle : null;
  const learned = cycle ? 'Ciclo medio ' + fmtPower(cycle.avgW) + ' · ' + fmtDuration(cycle.minutes * 60) + ' · ' + fmtNumber(cycle.kWh, 2) + ' kWh'
    : load.averagePowerW ? 'Tipico ' + fmtPower(load.averagePowerW)
    + (load.typicalCycleMinutes ? ' · ciclo ' + load.typicalCycleMinutes + ' min' : '') : 'Nessun ciclo imparato';
  return '<article class="card load state-' + state.key + '" data-key="load-' + esc(load.id) + '" data-detail="' + esc(load.switchEntityId) + '">'
    + '<div class="entity-head"><span class="glyph">' + icon('plug') + '</span><h3>' + esc(load.name) + '</h3></div>'
    + '<div class="value big">' + (showPower ? (load.presumedW != null ? '≈ ' : '') + fmtPower(watts) : '—') + '<small>' + esc(state.text) + '</small></div>'
    + '<div class="bar"><span style="width:' + share.toFixed(1) + '%"></span></div>'
    + '<p class="foot">' + esc(learned) + '</p></article>';
}

// ---------- grafico ---------------------------------------------------------

function chartSVG(points, limitW, hours, height) {
  const W = 900, H = height, left = 46, right = 12, top = 14, bottom = 26;
  if (!points || points.length < 2) {
    return '<div class="chart-empty">Lo storico arriva fra poco…</div>';
  }
  const end = Date.now() / 1000, start = end - hours * 3600;
  const peak = Math.max.apply(null, points.map((p) => p[1]));
  const top_value = Math.max(peak * 1.08, (limitW || 0) * 1.08, 500);
  const x = (t) => left + (Math.max(start, Math.min(end, t)) - start) / (end - start) * (W - left - right);
  const y = (v) => top + (1 - v / top_value) * (H - top - bottom);
  // Curva a gradini: un contatore dice "da ora vale tanto", non interpola.
  let line = 'M' + x(points[0][0]).toFixed(1) + ' ' + y(points[0][1]).toFixed(1);
  for (let i = 1; i < points.length; i++) {
    line += ' H' + x(points[i][0]).toFixed(1) + ' V' + y(points[i][1]).toFixed(1);
  }
  line += ' H' + x(end).toFixed(1);
  const area = line + ' V' + y(0).toFixed(1) + ' H' + x(points[0][0]).toFixed(1) + ' Z';
  let grid = '';
  const stepW = top_value > 4000 ? 2000 : top_value > 2000 ? 1000 : 500;
  for (let v = 0; v <= top_value; v += stepW) {
    grid += '<line class="grid" x1="' + left + '" x2="' + (W - right) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/>'
      + '<text class="axis" x="' + (left - 8) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end">' + (v / 1000).toLocaleString('it-IT') + '</text>';
  }
  const ticks = hours <= 6 ? 6 : hours <= 24 ? 8 : 7;
  for (let i = 0; i <= ticks; i++) {
    const t = start + (end - start) * i / ticks;
    const date = new Date(t * 1000);
    const label = hours > 48 ? date.toLocaleDateString('it-IT', { weekday: 'short' }) : date.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    grid += '<text class="axis" x="' + x(t).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + (i === 0 ? 'start' : i === ticks ? 'end' : 'middle') + '">' + label + '</text>';
  }
  let known = '';
  if (points.some((p) => p[2] > 0)) {
    let knownLine = 'M' + x(points[0][0]).toFixed(1) + ' ' + y(points[0][2] || 0).toFixed(1);
    for (let i = 1; i < points.length; i++) knownLine += ' H' + x(points[i][0]).toFixed(1) + ' V' + y(points[i][2] || 0).toFixed(1);
    knownLine += ' H' + x(end).toFixed(1);
    known = '<path d="' + knownLine + ' V' + y(0).toFixed(1) + ' H' + x(points[0][0]).toFixed(1) + ' Z" fill="#34D399" fill-opacity=".28"/>'
      + '<path d="' + knownLine + '" fill="none" stroke="#34D399" stroke-width="1.5" stroke-linejoin="round"/>';
  }
  let limit = '';
  if (limitW) {
    limit = '<line class="limit" x1="' + left + '" x2="' + (W - right) + '" y1="' + y(limitW).toFixed(1) + '" y2="' + y(limitW).toFixed(1) + '"/>'
      + '<text class="limit-label" x="' + (W - right - 4) + '" y="' + (y(limitW) - 6).toFixed(1) + '" text-anchor="end">limite ' + fmtPower(limitW) + '</text>';
  }
  const last = points[points.length - 1];
  return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Consumo della casa nelle ultime ' + hours + ' ore">'
    + '<defs><linearGradient id="stroke" x1="0" x2="1"><stop offset="0" stop-color="#22D3EE"/><stop offset="1" stop-color="#A855F7"/></linearGradient>'
    + '<linearGradient id="fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#22D3EE" stop-opacity=".32"/><stop offset="1" stop-color="#8B5CF6" stop-opacity="0"/></linearGradient></defs>'
    + grid + '<path d="' + area + '" fill="url(#fill)"/>' + known + '<path d="' + line + '" fill="none" stroke="url(#stroke)" stroke-width="2.2" stroke-linejoin="round"/>'
    + limit + '<circle cx="' + x(end).toFixed(1) + '" cy="' + y(last[1]).toFixed(1) + '" r="4.5" fill="#fff"/>'
    + '<text class="axis" x="8" y="' + (top + 2) + '">kW</text></svg>';
}

// Nella Casa su schermo largo la scheda dell'energia e' alta quanto la colonna
// dei carichi: il grafico si disegna piu' alto per riempirla, invece di
// lasciare mezzo riquadro vuoto.
const wideScreen = window.matchMedia('(min-width: 901px)');
function chartHeight(compact) {
  if (!compact) return 300;
  return wideScreen.matches ? 500 : 200;
}

function historyStats(points, hours) {
  if (!points || points.length < 2) return null;
  const end = Date.now() / 1000;
  let peak = points[0], energy = 0;
  for (let i = 0; i < points.length; i++) {
    if (points[i][1] > peak[1]) peak = points[i];
    const next = i + 1 < points.length ? points[i + 1][0] : end;
    // Il server tiene il massimo di ogni intervallo: l'energia cosi' e' una
    // stima per eccesso, e come stima viene presentata.
    energy += points[i][1] * Math.max(0, next - points[i][0]) / 3600000;
  }
  const span = Math.max(1, end - points[0][0]) / 3600;
  return { peak, energy, average: energy * 1000 / span };
}

async function loadHistory(force) {
  const snap = S.snap;
  if (!snap || !snap.meter.id) return;
  const hours = S.tab === 'energia' ? S.range : CASA_HISTORY_HOURS;
  const cached = S.history[hours];
  if (!force && cached && Date.now() - cached.at < HISTORY_REFRESH_MS) return;
  S.history[hours] = { at: Date.now(), points: cached ? cached.points : null };
  try {
    const response = await fetch('api/history?entity=' + encodeURIComponent(snap.meter.id) + '&hours=' + hours, { credentials: 'same-origin' });
    if (!response.ok) throw new Error('storico non disponibile');
    S.history[hours] = { at: Date.now(), points: (await response.json()).points };
    render();
  } catch (error) {
    // Riprova fra dieci secondi invece di aspettare il giro pieno.
    S.history[hours].at = Date.now() - HISTORY_REFRESH_MS + 10000;
  }
}

// ---------- viste -----------------------------------------------------------

function section(key, title, inner, note) {
  return '<section class="block" data-key="' + key + '" data-deep>'
    + '<h2 data-key="' + key + '-title">' + esc(title) + (note ? '<small>' + esc(note) + '</small>' : '') + '</h2>' + inner + '</section>';
}
function grid(key, cards, extraClass) {
  return '<div class="grid ' + (extraClass || '') + '" data-key="' + key + '" data-deep>' + cards.join('') + '</div>';
}

function energyCard(snap, hours, compact) {
  const limitW = (snap.loadSettings || {}).limitW || 0;
  const power = snap.meter.powerW;
  const share = limitW && power != null ? power / limitW * 100 : 0;
  const level = share >= 100 ? 'over' : share >= 85 ? 'near' : 'ok';
  const history = S.history[hours];
  const stats = history ? historyStats(history.points, hours) : null;
  let tiles = '';
  if (!compact && stats) {
    tiles = '<div class="tiles" data-key="tiles">'
      + '<div><span>Picco</span><b>' + fmtPower(stats.peak[1]) + '</b><small>' + fmtClock(new Date(stats.peak[0] * 1000).toISOString()) + '</small></div>'
      + '<div><span>Media</span><b>' + fmtPower(stats.average) + '</b><small>nel periodo</small></div>'
      + '<div><span>Energia</span><b>circa ' + fmtNumber(stats.energy, 1) + ' kWh</b><small>stima per eccesso</small></div></div>';
  }
  const ranges = compact ? '' : '<div class="segmented" data-key="ranges">' + [[6, '6 ore'], [24, '24 ore'], [168, '7 giorni']].map((r) =>
    '<button class="' + (S.range === r[0] ? 'active' : '') + '" data-range="' + r[0] + '">' + r[1] + '</button>').join('') + '</div>';
  return '<article class="card energy level-' + level + '" data-key="energy" data-deep>'
    + '<div class="energy-head" data-key="energy-head"><div><span class="label">Consumo adesso</span>'
    + '<div class="value huge">' + (power != null ? fmtPower(power) : '—') + '</div></div>' + ranges + '</div>'
    + (limitW ? '<div class="meter" data-key="energy-meter"><div class="bar"><span style="width:' + Math.min(100, share).toFixed(1) + '%"></span></div>'
      + '<p class="foot">' + (power != null ? Math.round(share) + '% del limite di ' + fmtPower(limitW) : 'Limite ' + fmtPower(limitW))
      + (level === 'over' ? ' — sopra il limite' : level === 'near' ? ' — vicino al limite' : '') + '</p></div>' : '')
    + '<div class="chart-wrap" data-key="energy-chart">' + chartSVG(history && history.points, limitW, hours, chartHeight(compact)) + '</div>'
    + identifiedLegend(snap) + tiles + '</article>';
}

function viewStanze(snap) {
  const rooms = snap.rooms.slice();
  const loose = snap.entities.filter((e) => !e.roomId || !rooms.some((r) => r.id === e.roomId));
  if (loose.length) rooms.push({ id: '__none', name: 'Senza stanza', icon: 'square.grid.2x2.fill', colorToken: 'neutral' });
  if (!rooms.length) return '<p class="empty">Nessuna stanza: creale dall’app sul telefono.</p>';
  if (!rooms.some((r) => r.id === S.roomId)) S.roomId = rooms[0].id;
  const inRoom = (room) => room.id === '__none' ? loose : snap.entities.filter((e) => e.roomId === room.id);
  const list = '<div class="room-list" data-key="room-list" data-deep>' + rooms.map((room) => {
    const members = inRoom(room);
    const active = members.filter((e) => ['switch', 'light', 'fan', 'climate'].includes(domainOf(e)) && isOn(e) && !isUnavailable(e)).length;
    return '<button class="room tint-' + esc(room.colorToken || 'neutral') + (room.id === S.roomId ? ' active' : '') + '" data-room="' + esc(room.id) + '" data-key="room-' + esc(room.id) + '">'
      + '<span class="glyph">' + icon(SF_TO_ICON[room.icon] || 'rooms') + '</span><span class="room-name">' + esc(room.name) + '</span>'
      + '<small>' + (active ? active + ' accesi' : members.length + ' dispositivi') + '</small></button>';
  }).join('') + '</div>';
  const current = rooms.find((r) => r.id === S.roomId);
  const members = inRoom(current).slice();   // chi non risponde resta al suo posto, in grigio
  const controls = members.filter((e) => !['sensor', 'binary_sensor', 'device_tracker', 'person'].includes(kindOf(e)));
  const readings = members.filter((e) => ['sensor', 'binary_sensor', 'device_tracker', 'person'].includes(kindOf(e)));
  let detail = '<div class="room-detail" data-key="room-detail-' + esc(current.id) + '" data-deep>';
  if (controls.length) detail += section('comandi', current.name, grid('comandi-grid', controls.map(entityCard)), controls.length + ' comandi');
  if (readings.length) detail += section('letture', controls.length ? 'Letture' : current.name, grid('letture-grid', readings.map(entityCard), 'dense'), readings.length + ' letture');
  if (!members.length) detail += '<p class="empty" data-key="vuota">Questa stanza è vuota.</p>';
  return '<div class="rooms" data-key="rooms" data-deep>' + list + detail + '</div></div>';
}

// Da che cosa e' fatto il consumo di adesso: le voci con un nome, una per
// riga, e in fondo cio' che resta da identificare.
function identifiedSection(snap) {
  const known = snap.identified;
  if (!known || known.unknownW == null) return '';
  const total = Math.max(1, known.knownW + known.unknownW);
  const row = (key, name, watts, note, kind) => '<p class="known-row ' + kind + '" data-key="' + esc(key) + '"><span class="known-name">' + esc(name) + '<small>' + esc(note) + '</small></span>'
    + '<span class="known-bar"><i style="width:' + Math.min(100, watts / total * 100).toFixed(1) + '%"></i></span><b>' + fmtPower(watts) + '</b></p>';
  const rows = known.items.map((item) => row('known-' + item.id, item.name, item.w,
    item.source === 'misura' ? 'misurato dalla presa'
      : item.source === 'contatore' ? 'dedotto dal contatore: la presa non aggiorna la misura'
      : 'stimato su ' + item.samples + (item.samples === 1 ? ' misura' : ' misure') + (item.shared ? ' · media del gruppo con altri ' + item.shared : ''), item.source));
  rows.push(row('known-rest', 'Da identificare', known.unknownW, 'il resto della casa', 'rest'));
  const progress = known.learned + ' interruttori su ' + known.watching + ' hanno già una stima';
  return section('identificati', 'Consumo identificato', '<div class="card list known-list" data-key="known-list" data-deep>' + rows.join('') + '</div>', progress);
}

function viewEnergia(snap) {
  const settings = snap.loadSettings || {};
  const limitW = settings.limitW || 0;
  let html = '<div data-key="energy-wrap" data-deep>' + energyCard(snap, S.range, false) + '</div>';
  if (snap.loads.length) {
    const protectedLoads = snap.loads.filter((load) => !load.detected), otherPlugs = snap.loads.filter((load) => load.detected);
    if (protectedLoads.length) html += section('carichi', 'Carichi protetti', grid('carichi-grid', protectedLoads.map((load) => loadCard(load, limitW))),
      settings.isEnabled === false ? 'protezione spenta' : 'limite ' + fmtPower(limitW));
    if (otherPlugs.length) html += section('prese', 'Altre prese con misura', grid('prese-grid', otherPlugs.map((load) => loadCard(load, limitW))), 'non protette');
  }
  html += identifiedSection(snap);
  const sensors = snap.entities.filter((e) => domainOf(e) === 'sensor' && (e.attributes || {}).device_class === 'power'
    && e.id !== snap.meter.id && !snap.loads.some((load) => load.powerEntityId === e.id));
  if (sensors.length) html += section('consumi', 'Altri consumi misurati', grid('consumi-grid', sensors.map(entityCard), 'dense'));
  if (snap.automations.length) {
    html += section('protezione', 'Protezione su Home Assistant', '<div class="card list" data-key="protezione-list">' + snap.automations.map((a) =>
      '<p class="' + (a.state === 'on' ? '' : 'muted') + '">' + icon(a.state === 'on' ? 'shield' : 'warning') + esc(a.name)
      + '<small>' + (a.state !== 'on' ? 'disattivata' : a.lastTriggered ? 'ultima volta ' + fmtClock(a.lastTriggered) : 'mai scattata') + '</small></p>').join('') + '</div>',
      'attiva anche ad app chiusa');
  }
  return html;
}

function viewSicurezza(snap) {
  const of = (test) => snap.entities.filter(test);
  const deviceClass = (e) => (e.attributes || {}).device_class;
  let html = '';
  const locks = of((e) => domainOf(e) === 'lock');
  if (locks.length) html += section('serrature', 'Serrature', grid('serrature-grid', locks.map(entityCard)));
  // Un `cover` senza classe puo' essere tutt'altro (i tasti +/- della caldaia
  // arrivano da HA come cover): qui entra solo cio' che e' davvero un varco.
  const isGateway = (e) => kindOf(e) === 'cover' && (['door', 'garage', 'gate', 'window', 'shutter', 'blind'].includes(deviceClass(e))
    || /cancello|garage|porta|portone|tapparell|serranda|finestra/.test((e.name + ' ' + e.id).toLowerCase()));
  const openings = of((e) => (domainOf(e) === 'binary_sensor' && ['door', 'window', 'opening', 'garage_door'].includes(deviceClass(e))) || isGateway(e));
  if (openings.length) html += section('aperture', 'Porte, finestre e cancelli', grid('aperture-grid', openings.map(entityCard)),
    openings.filter((e) => isOn(e) && !isUnavailable(e)).length + ' aperti');
  const motion = of((e) => domainOf(e) === 'binary_sensor' && ['motion', 'occupancy', 'presence'].includes(deviceClass(e)));
  if (motion.length) html += section('movimento', 'Movimento', grid('movimento-grid', motion.map(entityCard), 'dense'));
  const watched = of((e) => e.security && !locks.includes(e) && !openings.includes(e) && !motion.includes(e));
  if (watched.length) html += section('sorvegliati', 'Sorvegliati', grid('sorvegliati-grid', watched.map(entityCard), 'dense'));
  const problems = of((e) => domainOf(e) === 'binary_sensor' && !openings.includes(e) && !motion.includes(e) && !watched.includes(e));
  if (problems.length) html += section('stato', 'Stato dei dispositivi', grid('stato-grid', problems.map(entityCard), 'dense'));
  const people = of((e) => ['person', 'device_tracker'].includes(domainOf(e)));
  if (people.length) html += section('presenza', 'Presenza', grid('presenza-grid', people.map(entityCard), 'dense'));
  return html || '<p class="empty">Nessun sensore di sicurezza seguito dalla Casa.</p>';
}

// ---------- disegno ---------------------------------------------------------

// Sostituisce solo cio' che e' cambiato: una scheda che non cambia resta la
// stessa, cosi' un tocco in corso non viene interrotto dal ridisegno.
function morph(parent, next) {
  const before = Array.from(parent.children), after = Array.from(next.children);
  const sameShape = before.length === after.length && before.every((node, i) => node.dataset.key && node.dataset.key === after[i].dataset.key);
  if (!sameShape) { parent.replaceChildren.apply(parent, after); return; }
  before.forEach((node, i) => {
    const fresh = after[i];
    // Un disegno gia' fatto (casa, grafico) resta finche' la sua firma non cambia.
    if (node.dataset.sig !== undefined && node.dataset.sig === fresh.dataset.sig) return;
    if (node.outerHTML === fresh.outerHTML) return;
    if (node.dataset.deep !== undefined && fresh.dataset.deep !== undefined) {
      if (node.className !== fresh.className) node.className = fresh.className;
      const style = fresh.getAttribute('style');
      if (node.getAttribute('style') !== style) { if (style == null) node.removeAttribute('style'); else node.setAttribute('style', style); }
      morph(node, fresh);
    } else {
      node.replaceWith(fresh);
    }
  });
}
function patch(element, html) {
  if (element._html === html) return;
  const template = document.createElement('template');
  template.innerHTML = html;
  morph(element, template.content);
  element._html = html;
}

const PAGE_TITLES = { stanze: 'Stanze', energia: 'Energia', sicurezza: 'Sicurezza' };

// Come la size class dell'app: "regular" su iPad, "compact" sul telefono.
// `?layout=iphone` (ricordato) forza la colonna del telefono anche su schermi larghi.
// Il parametro si legge una volta sola, all'apertura: riletto a ogni disegno,
// una scheda rimasta aperta in sottofondo continuerebbe a riscrivere la scelta.
(function rememberLayout() {
  const wanted = new URLSearchParams(location.search).get('layout');
  if (wanted) localStorage.setItem('hometwin.layout', wanted);
})();
function applyLayout() {
  const phone = localStorage.getItem('hometwin.layout') === 'iphone';
  document.body.classList.toggle('phone', phone);
  document.body.classList.toggle('regular', !phone && window.innerWidth >= 700);
}

function render() {
  const snap = S.snap;
  if (!snap) return;
  applyLayout();
  const tabButton = (tab) => '<button class="' + (S.tab === tab.id ? 'active' : '') + '" data-tab="' + tab.id + '" data-key="tab-' + tab.id + '">'
    + icon(tab.icon) + '<span>' + tab.label + '</span></button>';
  patch($('nav'), '<div class="tabbar-row" data-key="row" data-deep>' + tabButton(TABS[0]) + tabButton(TABS[1])
    + '<span class="orb-slot" data-key="slot"></span>' + tabButton(TABS[2]) + tabButton(TABS[3]) + '</div>'
    + '<button class="tabbar-orb" data-key="orb" data-hint="HomeMind è disponibile nell’app">' + aiOrb(54, false) + '<span>HomeMind</span></button>');
  const header = $('header');
  header.hidden = S.tab === 'casa';
  patch(header, S.tab === 'casa' ? '' : '<h1 class="page-title" data-key="title">' + (PAGE_TITLES[S.tab] || '') + '</h1>');
  const banner = $('banner');
  banner.hidden = !snap.warning;
  banner.textContent = snap.warning || '';
  if (typeof renderDetail === 'function') renderDetail();
  if (S.pressing || (S.dragging && !S.forceRender)) return;   // non ridisegnare sotto il dito
  const views = { casa: viewCasa, stanze: viewStanze, energia: viewEnergia, sicurezza: viewSicurezza };
  patch($('view'), (views[S.tab] || viewCasa)(snap));
  drawPending(false);
}

// ---------- rete ------------------------------------------------------------

let toastTimer = null;
function toast(message, neutral) {
  const element = $('toast');
  element.classList.toggle('neutral', Boolean(neutral));
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 4000);
}

function showLogin(show) {
  $('login').hidden = !show;
  $('shell').hidden = show;
  if (show) setTimeout(() => $('pin').focus(), 50);
}

async function refresh() {
  if (document.hidden) return;
  try {
    const response = await fetch('api/snapshot', { credentials: 'same-origin' });
    if (response.status === 401) { showLogin(true); return; }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Errore');
    S.snap = data;
    data.entities.forEach((e) => { const f = S.flash[e.id]; if (f && !f.pulse && e.state !== f.from && ['on', 'off'].includes(e.state)) delete S.flash[e.id]; });
    S.offline = false;
    showLogin(false);
    render();
    loadHistory(false);
  } catch (error) {
    S.offline = true;
    if (S.snap) render(); else { showLogin(false); patch($('view'), '<p class="empty">' + esc(error.message || 'Server non raggiungibile') + '</p>'); }
  }
}

async function send(entity, action, data, optimistic) {
  const question = needsConfirm(entity, action);
  if (question && !window.confirm(question)) return;
  return sendRaw(entity, action, optimistic, data);
}

// Il riquadro premuto diventa verde fluo, cosi' si vede che il tocco e' stato
// preso. Un pulsante (che torna spento da solo) si rispegne dopo mezzo secondo;
// un interruttore resta verde finche' la casa non conferma il nuovo stato.
const FLASH_PULSE_MS = 500, FLASH_MAX_MS = 3500;
function isFlashing(id) { return Boolean(S.flash[id] && S.flash[id].until > Date.now()); }
function flashNodes(id) {
  return Array.from(document.querySelectorAll('.tile, .card.entity, .card.load, .quick-chip')).filter((node) =>
    node.dataset.key === 'tile-' + id || node.dataset.key === id || node.dataset.detail === id || node.dataset.flash === id);
}
function flashPressed(entity, pulse) {
  const length = pulse ? FLASH_PULSE_MS : FLASH_MAX_MS;
  S.flash[entity.id] = { until: Date.now() + length, pulse, from: entity.state };
  // Subito sul riquadro che c'e': il ridisegno aspetta che il dito si alzi.
  flashNodes(entity.id).forEach((node) => node.classList.add('flash'));
  setTimeout(() => {
    if (S.flash[entity.id] && S.flash[entity.id].until <= Date.now()) delete S.flash[entity.id];
    flashNodes(entity.id).forEach((node) => { if (!isFlashing(entity.id)) node.classList.remove('flash'); });
    document.getElementById('view')._html = null;
    render();
  }, length + 20);
}

// Invio senza altra domanda: lo usa chi ha gia' chiesto conferma per conto suo.
async function sendRaw(entity, action, optimistic, data) {
  flashPressed(entity, action === 'press' || entity.controlAs === 'button' || Boolean(entity.pulseSeconds));
  if (optimistic) S.pending[entity.id] = { state: optimistic, until: Date.now() + 8000 };
  render();
  try {
    const response = await fetch('api/command', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity: entity.id, action, data: data || {} }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Comando non riuscito');
  } catch (error) {
    delete S.pending[entity.id];
    toast(entity.name + ': ' + error.message);
  }
  setTimeout(() => { refresh(); }, 700);
  setTimeout(() => { delete S.pending[entity.id]; if (S.flash[entity.id] && !S.flash[entity.id].pulse) delete S.flash[entity.id]; refresh(); }, 3500);
}

document.addEventListener('click', (event) => {
  const tab = event.target.closest('[data-tab]');
  if (tab) {
    S.tab = tab.dataset.tab;
    localStorage.setItem('hometwin.tab', S.tab);
    $('main').scrollTop = 0; window.scrollTo(0, 0);
    render(); loadHistory(false);
    return;
  }
  const hint = event.target.closest('[data-hint]');
  if (hint) { toast(hint.dataset.hint, true); return; }
  const period = event.target.closest('[data-period]');
  if (period) { S.casaPeriod = period.dataset.period; localStorage.setItem('hometwin.period', S.casaPeriod); render(); return; }
  const quick = event.target.closest('[data-quick]');
  if (quick && S.snap) { quickAction(quick.dataset.quick); return; }
  const room = event.target.closest('[data-room]');
  if (room) { S.roomId = room.dataset.room; localStorage.setItem('hometwin.room', S.roomId); render(); return; }
  const range = event.target.closest('[data-range]');
  if (range) { S.range = Number(range.dataset.range); localStorage.setItem('hometwin.range', S.range); render(); loadHistory(false); return; }
  const button = event.target.closest('[data-act]');
  if (!button && S.snap && !S.editing && !event.target.closest('button, a, input')) {
    // Tocco sul tasto fuori dal comando: si apre la sua scheda.
    const card = event.target.closest('[data-detail]');
    if (card) openDetail(card.dataset.detail);
    return;
  }
  if (!button || !S.snap) return;
  const entity = S.snap.entities.find((e) => e.id === button.dataset.id);
  if (!entity) return;
  const action = button.dataset.act;
  const value = button.dataset.value;
  if (action === 'toggle') {
    const on = isOn(entity);
    send(entity, on ? 'turn_off' : 'turn_on', {}, on ? 'off' : 'on');
  } else if (action === 'set_mode') send(entity, action, { hvac_mode: value }, value);
  else if (action === 'set_temperature') send(entity, action, { temperature: Number(value) });
  else if (action === 'set_volume') send(entity, action, { volume_level: Number(value) });
  else send(entity, action, {});
});
// Riga rapida della Casa: stesse azioni dell'app.
function quickAction(kind) {
  const status = homeStatus(S.snap);
  if (kind === 'gate' && status.gate) {
    const gate = status.gate.entity, on = appIsOn(gate);
    const label = status.gate.knowsPosition ? (on ? 'Chiudi il cancello' : 'Apri il cancello') : (on ? 'Disattiva il comando' : 'Aziona il cancello');
    if (!window.confirm('Cancello\n\n' + label + '?')) return;
    if (gate.controlAs === 'button') sendRaw(gate, 'press');
    else if (appDomain(gate) === 'cover') sendRaw(gate, on ? 'close' : 'open');
    else sendRaw(gate, on ? 'turn_off' : 'turn_on', on ? 'off' : 'on');
    return;
  }
  if (kind === 'irrigation' && status.irrigation) {
    const on = appIsOn(status.irrigation);
    sendRaw(status.irrigation, on ? 'turn_off' : 'turn_on', on ? 'off' : 'on');
    return;
  }
  const lights = kind === 'outdoor' ? status.outdoorLights : S.snap.entities.filter((e) => appDomain(e) === 'light');
  const anyOn = lights.some(appIsOn);
  lights.forEach((light) => sendRaw(light, anyOn ? 'turn_off' : 'turn_on', anyOn ? 'off' : 'on'));
}

document.addEventListener('pointerdown', (event) => { if (event.target.closest('[data-act]')) S.pressing = true; });
['pointerup', 'pointercancel'].forEach((name) => document.addEventListener(name, () => {
  if (S.pressing) setTimeout(() => { S.pressing = false; render(); }, 250);
}));

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    const response = await fetch('api/login', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: $('pin').value }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'PIN sbagliato');
    $('pin').value = '';
    refresh();
  } catch (error) {
    $('login-error').textContent = error.message;
  }
});

wideScreen.addEventListener('change', render);
window.addEventListener('resize', () => { render(); drawPending(false); });
// Carosello dei preferiti: i puntini seguono la pagina che si sta guardando.
document.addEventListener('scroll', (event) => {
  const pages = event.target;
  if (!pages.classList || !pages.classList.contains('tile-pages')) return;
  S.favPage = Math.round(pages.scrollLeft / Math.max(1, pages.clientWidth));
  const dots = pages.parentElement.querySelectorAll('.page-dots i');
  dots.forEach((dot, i) => dot.classList.toggle('on', i === S.favPage));
}, true);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(refresh, POLL_MS);
setInterval(() => { if (S.snap) render(); }, 30000);   // orologio e "x minuti fa"
refresh();
