'use strict';
// La schermata "Casa", riprodotta dall'app iOS (HomeDashboardView e compagni):
// stesse sezioni, stesse misure in punti, stesse regole per decidere cosa
// mostrare. Regola di fondo dell'app, valida anche qui: niente numeri inventati.
// Cio' che vive solo sul telefono (scene, prediction, antifurto) non si finge.

// ---------- le regole dell'app sulle entita' ---------------------------------

const APP_ON_STATES = ['on', 'true', 'open', 'unlocked', 'playing', 'cleaning', 'heat', 'cool', 'auto'];
const APP_CONTROLLABLE = ['light', 'switch', 'fan', 'cover', 'lock', 'climate', 'vacuum', 'media_player', 'button'];

const appDomain = (e) => e.id.split('.')[0];
const appAttrs = (e) => e.attributes || {};
const appAvailable = (e) => !['unavailable', 'unknown', ''].includes(String(e.state == null ? '' : e.state).toLowerCase());
const appIsActuator = (e) => APP_CONTROLLABLE.includes(appDomain(e));
function appIsOn(e) {
  const state = String(stateOf(e) == null ? '' : stateOf(e)).toLowerCase();
  const domain = appDomain(e);
  if (domain === 'person' || domain === 'device_tracker') return state === 'home';
  if (APP_ON_STATES.includes(state)) return true;
  if (domain === 'cover') {
    const position = parseInt(appAttrs(e).current_position, 10);
    if (!isNaN(position)) return position > 0;
  }
  return false;
}
function appNumber(e) {
  const raw = e.state;
  if (raw === '' || raw == null || isNaN(Number(raw))) return null;
  return Number(raw);
}
function appIsPowerSensor(e) {
  if (appDomain(e) !== 'sensor') return false;
  const unit = String(appAttrs(e).unit_of_measurement || '').toLowerCase();
  return appAttrs(e).device_class === 'power' || unit === 'w' || unit === 'kw';
}
function appPowerW(e) {
  const value = appNumber(e);
  if (value == null || !appIsPowerSensor(e)) return null;
  return String(appAttrs(e).unit_of_measurement || '').toLowerCase() === 'kw' ? value * 1000 : value;
}
function appBattery(e) {
  if (appAttrs(e).device_class === 'battery' && appNumber(e) != null) return Math.trunc(appNumber(e));
  const level = Number(appAttrs(e).battery_level);
  return appAttrs(e).battery_level != null && !isNaN(level) ? Math.trunc(level) : null;
}
function appMatches(e, keywords, excluded) {
  const text = (e.id + ' ' + (appAttrs(e).friendly_name || '') + ' ' + e.name).toLowerCase().replace(/[_.]/g, ' ');
  if ((excluded || []).some((word) => text.includes(word))) return false;
  return keywords.some((word) => text.includes(word));
}
// `String(format:)` dell'app usa il punto decimale: "0.4 kW", "23.9 °C".
function appPower(watts) {
  return watts >= 1000 ? (watts / 1000).toFixed(2) + ' kW' : Math.round(watts) + ' W';
}
function appRelative(iso) {
  const seconds = ageSeconds(iso);
  if (seconds == null) return 'adesso';
  if (seconds < 60) return 'adesso';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min fa';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' h fa';
  return Math.floor(seconds / 86400) + ' g fa';
}

function appDisplayValue(e) {
  if (!appAvailable(e)) return 'Non raggiungibile';
  const on = appIsOn(e);
  const attrs = appAttrs(e);
  switch (appDomain(e)) {
    case 'light': case 'switch': case 'fan':
      if (attrs.brightness != null && on) return 'Acceso · ' + Math.round(Number(attrs.brightness) / 255 * 100) + '%';
      return on ? 'Acceso' : 'Spento';
    case 'cover':
      if (attrs.current_position != null) return Number(attrs.current_position) === 0 ? 'Chiusa' : 'Aperta ' + Math.trunc(Number(attrs.current_position)) + '%';
      return on ? 'Aperta' : 'Chiusa';
    case 'lock': return on ? 'Aperta' : 'Chiusa';
    case 'climate':
      if (attrs.temperature != null) return Number(attrs.temperature).toFixed(1) + ' °C';
      return capitalize(e.state);
    case 'binary_sensor': {
      const deviceClass = attrs.device_class;
      if (['door', 'window', 'garage_door', 'opening'].includes(deviceClass)) return on ? 'Aperto' : 'Chiuso';
      if (['motion', 'occupancy', 'presence'].includes(deviceClass)) return on ? 'Movimento' : 'Nessun movimento';
      if (deviceClass === 'moisture') return on ? 'Acqua rilevata' : 'Asciutto';
      if (['smoke', 'gas', 'carbon_monoxide'].includes(deviceClass)) return on ? 'ALLARME' : 'Normale';
      return on ? 'Attivo' : 'Inattivo';
    }
    case 'button': return 'Pulsante';
    case 'person': case 'device_tracker': return on ? 'In casa' : 'Fuori';
    case 'media_player': case 'vacuum': case 'camera': return capitalize(e.state);
    default: {
      const unit = attrs.unit_of_measurement;
      return unit ? e.state + ' ' + unit : String(e.state);
    }
  }
}
const capitalize = (text) => String(text || '').charAt(0).toUpperCase() + String(text || '').slice(1);

function appTint(e) {
  if (!appAvailable(e)) return 'neutral';
  const on = appIsOn(e);
  switch (appDomain(e)) {
    case 'light': case 'switch': case 'fan': return on ? 'amber' : 'neutral';
    case 'cover': return on ? 'cyan' : 'neutral';
    case 'lock': return on ? 'red' : 'green';
    case 'climate': return 'orange';
    case 'button': return 'cyan';
    case 'person': case 'device_tracker': return on ? 'green' : 'neutral';
    case 'media_player': case 'vacuum': case 'camera': return on ? 'violet' : 'neutral';
    case 'binary_sensor':
      if (['door', 'window', 'opening', 'garage_door', 'motion', 'smoke', 'gas', 'tamper', 'safety'].includes(appAttrs(e).device_class)) return on ? 'red' : 'green';
      return on ? 'cyan' : 'neutral';
    case 'sensor': {
      const value = appNumber(e);
      if (value == null) return 'cyan';
      const deviceClass = appAttrs(e).device_class;
      if (deviceClass === 'battery') return value <= 15 ? 'red' : value <= 35 ? 'orange' : 'green';
      if (deviceClass === 'temperature') return value < 10 ? 'blue' : value < 18 ? 'cyan' : value < 25 ? 'green' : value < 29 ? 'orange' : 'red';
      if (deviceClass === 'humidity') return value < 30 ? 'orange' : value <= 65 ? 'green' : 'cyan';
      return 'cyan';
    }
    default: return 'neutral';
  }
}

// Simbolo SF che l'app sceglierebbe -> icona disponibile qui.
const SF_HOME_ICONS = {
  'lightbulb.fill': 'bulb', 'lightbulb': 'bulb', 'lightbulb.led.fill': 'bulb',
  'poweroutlet.type.l.fill': 'plugfill', 'poweroutlet.type.l': 'plug', 'powerplug.fill': 'plugfill',
  'fan.fill': 'fan', 'blinds.vertical.open': 'window', 'blinds.vertical.closed': 'window',
  'lock.fill': 'lock', 'lock.open.fill': 'unlock', 'thermometer.medium': 'thermo', 'thermometer': 'thermo',
  'play.tv.fill': 'speaker', 'person.fill': 'person', 'person': 'person', 'location.fill': 'pin', 'location.slash': 'pin',
  'door.left.hand.open': 'door', 'door.left.hand.closed': 'door', 'window.vertical.open': 'window', 'window.vertical.closed': 'window',
  'door.garage.closed': 'garage', 'door.garage.open': 'garage', 'humidity.fill': 'drop', 'drop.fill': 'drop',
  'battery.100percent': 'battery', 'battery.25percent': 'battery', 'bolt.fill': 'boltfill', 'chart.bar.fill': 'chart',
  'gauge.with.dots.needle.67percent': 'gauge', 'sensor.fill': 'sensor', 'power': 'power', 'button.programmable': 'power',
  'sprinkler.and.droplets.fill': 'sprinkler', 'square.grid.2x2': 'rooms', 'square.grid.2x2.fill': 'rooms',
  'figure.walk.motion': 'motion', 'exclamationmark.triangle.fill': 'warning', 'video.fill': 'sensor',
};
function appSFIcon(e) {
  if (e.icon) return e.icon;
  const on = appIsOn(e);
  const deviceClass = appAttrs(e).device_class;
  switch (appDomain(e)) {
    case 'light': return on ? 'lightbulb.fill' : 'lightbulb';
    case 'switch': return on ? 'poweroutlet.type.l.fill' : 'poweroutlet.type.l';
    case 'fan': return 'fan.fill';
    case 'cover': return on ? 'blinds.vertical.open' : 'blinds.vertical.closed';
    case 'lock': return on ? 'lock.open.fill' : 'lock.fill';
    case 'climate': return 'thermometer.medium';
    case 'media_player': return 'play.tv.fill';
    case 'button': return 'button.programmable';
    case 'person': return on ? 'person.fill' : 'person';
    case 'device_tracker': return on ? 'location.fill' : 'location.slash';
    case 'binary_sensor':
      if (deviceClass === 'door') return on ? 'door.left.hand.open' : 'door.left.hand.closed';
      if (deviceClass === 'window' || deviceClass === 'opening') return on ? 'window.vertical.open' : 'window.vertical.closed';
      if (deviceClass === 'garage_door') return 'door.garage.closed';
      if (['motion', 'occupancy', 'presence'].includes(deviceClass)) return 'figure.walk.motion';
      if (deviceClass === 'problem') return 'exclamationmark.triangle.fill';
      return 'sensor.fill';
    case 'sensor': {
      if (deviceClass === 'temperature') return 'thermometer';
      if (deviceClass === 'humidity') return 'humidity.fill';
      if (deviceClass === 'battery') return 'battery.100percent';
      if (['power', 'current', 'voltage', 'apparent_power'].includes(deviceClass)) return 'bolt.fill';
      if (deviceClass === 'energy') return 'chart.bar.fill';
      if (['pressure', 'atmospheric_pressure'].includes(deviceClass)) return 'gauge.with.dots.needle.67percent';
      const name = (e.id + ' ' + e.name).toLowerCase();
      if (name.includes('temp')) return 'thermometer';
      if (name.includes('umid') || name.includes('humid')) return 'humidity.fill';
      if (name.includes('batt')) return 'battery.100percent';
      if (name.includes('watt') || name.includes('power') || name.includes('consum')) return 'bolt.fill';
      return 'sensor.fill';
    }
    default: return 'square.grid.2x2';
  }
}
const appIcon = (e) => SF_HOME_ICONS[appSFIcon(e)] || 'sensor';

// ---------- lo "stato della casa" (HomeStatusProvider) -----------------------

const GATE_WORDS = ['cancello', 'portone', 'gate'];
const GATE_EXCLUDED = ['gateway', 'coordinator'];
const IRRIGATION_WORDS = ['irrigaz', 'irrigation', 'sprinkler', 'annaffi'];
const OUTDOOR_WORDS = ['estern', 'outdoor', 'giardino', 'portico', 'cortile', 'veranda', 'vialetto', 'gazebo', 'pergola', 'terrazz', 'balcon', 'piscina'];
const LIGHTING_WORDS = ['luc', 'light', 'faretti', 'faretto', 'lampad', 'lamp', 'led', 'illuminaz', 'plafon', 'applique'];
const SOLAR_WORDS = ['fotovoltaic', 'photovoltaic', 'solare', 'solar', 'inverter'];

function homeStatus(snap) {
  const entities = snap.entities;
  const status = {};
  const persons = entities.filter((e) => appDomain(e) === 'person' && appAvailable(e));
  const trackers = entities.filter((e) => appDomain(e) === 'device_tracker' && appAvailable(e));
  const presence = entities.filter((e) => appDomain(e) === 'binary_sensor' && appAvailable(e) && ['presence', 'occupancy'].includes(appAttrs(e).device_class));
  if (persons.length) status.people = persons.filter(appIsOn).length;
  else if (trackers.length) status.people = trackers.filter(appIsOn).length;
  else if (presence.length) status.people = presence.filter(appIsOn).length;
  else status.people = null;
  status.peopleNames = persons.filter(appIsOn).map((e) => e.name);

  const temperatures = entities.filter((e) => appAttrs(e).device_class === 'temperature' && !appMatches(e, ['estern', 'outdoor']))
    .map(appNumber).filter((value) => value != null);
  status.indoorTemperature = temperatures.length ? temperatures.reduce((a, b) => a + b, 0) / temperatures.length : null;

  const solar = entities.find((e) => appIsPowerSensor(e) && appMatches(e, SOLAR_WORDS));
  status.solarW = solar ? appPowerW(solar) : null;

  const gateCover = entities.find((e) => appDomain(e) === 'cover' && (appAttrs(e).device_class === 'gate' || appMatches(e, GATE_WORDS, GATE_EXCLUDED)));
  const gateRelay = entities.find((e) => appDomain(e) === 'switch' && appMatches(e, GATE_WORDS, GATE_EXCLUDED));
  status.gate = gateCover ? { entity: gateCover, knowsPosition: true } : gateRelay ? { entity: gateRelay, knowsPosition: false } : null;
  status.irrigation = entities.find((e) => ['switch', 'fan'].includes(appDomain(e)) && appMatches(e, IRRIGATION_WORDS)) || null;
  status.outdoorLights = entities.filter((e) => appMatches(e, OUTDOOR_WORDS)
    && (appDomain(e) === 'light' || (appDomain(e) === 'switch' && appMatches(e, LIGHTING_WORDS))));

  status.actuators = entities.filter(appIsActuator);
  status.activeActuators = status.actuators.filter(appIsOn).length;
  status.offline = entities.filter((e) => !appAvailable(e));
  status.lowBattery = entities.filter((e) => appBattery(e) != null && appBattery(e) <= 20);
  status.openContacts = entities.filter((e) => e.security && appDomain(e) === 'binary_sensor' && appAvailable(e)
    && ['door', 'window', 'opening', 'garage_door'].includes(appAttrs(e).device_class) && appIsOn(e)).length;
  // Riga sotto il saluto (`HomeStatus.balance`).
  if (S.offline) status.balance = { label: 'Connessione assente', token: 'neutral' };
  else if (status.offline.length || status.lowBattery.length) status.balance = { label: 'Qualcosa da controllare', token: 'amber' };
  else status.balance = { label: 'Casa in equilibrio', token: 'green' };
  return status;
}

function efficiencyBand(watts) {
  if (watts < 300) return { label: 'Casa efficiente', token: 'green' };
  if (watts < 1200) return { label: 'Nella media', token: 'cyan' };
  if (watts < 2700) return { label: 'Consumo alto', token: 'orange' };
  return { label: 'Al limite', token: 'red' };
}
const climateToken = (temperature) => temperature < 18 ? 'blue' : temperature < 24 ? 'green' : 'orange';
const peopleLabel = (count) => count === 0 ? 'Nessuno' : count === 1 ? '1 persona' : count + ' persone';

// ---------- carichi (LoadManager.readings) -----------------------------------

function loadReadings(snap) {
  const byId = {};
  snap.entities.forEach((e) => { byId[e.id] = e; });
  return snap.loads.map((load) => {
    const control = byId[load.switchEntityId];
    const sensor = load.powerEntityId ? byId[load.powerEntityId] : null;
    const powered = control ? (appDomain(control) === 'climate' ? (appAvailable(control) && control.state !== 'off') : appIsOn(control)) : load.switchState === 'on';
    const presumed = powered && load.presumedW != null;
    const watts = presumed ? load.presumedW : load.powerW;
    const age = ageSeconds(load.powerUpdated);
    // Presa fuori dalla rete: il riquadro resta, grigio, e lo dice.
    const reachable = control ? appAvailable(control) : !['unavailable', 'unknown'].includes(load.switchState);
    let state;
    if (!reachable) state = 'offline';
    else if (!powered) state = 'unpowered';
    // La presa tace ma il contatore dice che il carico lavora ancora.
    else if (presumed) state = 'running';
    else if (!load.powerEntityId) state = 'unmeasured';
    else if (watts == null || (sensor && !appAvailable(sensor)) || (age != null && age > STALE_MEASURE_S)) state = 'stale';
    else state = watts > load.runningAboveW ? 'running' : 'idle';
    const labels = { unpowered: 'senza corrente', running: 'in funzione', idle: 'fermo', stale: 'consumo non aggiornato', unmeasured: 'senza misura' };
    let detail;
    if (state === 'offline') detail = 'non raggiungibile';
    else if (state === 'unpowered') detail = 'presa spenta';
    else if (state === 'stale' && age != null) {
      const minutes = Math.floor(age / 60);
      const text = minutes < 60 ? Math.max(minutes, 1) + ' min' : Math.floor(minutes / 60) < 24 ? Math.floor(minutes / 60) + ' h' : Math.floor(minutes / 1440) + ' g';
      detail = 'presa accesa · ultimo consumo ' + text + ' fa';
    } else if (presumed) detail = 'presa accesa · dedotto dal contatore';
    else detail = 'presa accesa · ' + labels[state];
    return { load, control, watts, state, detail, token: state === 'running' ? 'amber' : 'neutral',
             known: state === 'running' || state === 'idle' };
  }).sort((a, b) => {
    const runA = a.state === 'running', runB = b.state === 'running';
    if (runA !== runB) return runA ? -1 : 1;
    const powA = !['unpowered', 'offline'].includes(a.state), powB = !['unpowered', 'offline'].includes(b.state);
    if (powA !== powB) return powA ? -1 : 1;
    return (b.watts || 0) - (a.watts || 0);
  });
}

// ---------- mattoni visivi ----------------------------------------------------

function sectionHeader(title, iconName) {
  return '<div class="sec-head">' + icon(iconName) + '<span>' + esc(title) + '</span></div>';
}
function segmentedBar(value, token, segments) {
  const clamped = Math.max(0, Math.min(1, value));
  const filled = clamped > 0 ? Math.max(1, Math.round(clamped * segments)) : 0;
  let html = '<div class="segbar t-' + token + '">';
  for (let i = 0; i < segments; i++) html += '<i class="' + (i < filled ? 'on' : '') + '"></i>';
  return html + '</div>';
}
function aiOrb(size, active) {
  return '<span class="ai-orb' + (active ? ' active' : '') + '" style="--orb:' + size + 'px"><b>AI</b></span>';
}

// ---------- sezioni -----------------------------------------------------------

function casaHeader(snap, status) {
  const hour = new Date().getHours();
  const greeting = hour >= 5 && hour < 12 ? 'Buongiorno' : hour >= 12 && hour < 18 ? 'Buon pomeriggio' : hour >= 18 && hour < 23 ? 'Buonasera' : 'Buonanotte';
  const name = snap.userName || '';
  const presence = status.people != null ? (status.people > 0 ? 'green' : 'neutral') : (S.offline ? 'neutral' : 'green');
  return '<header class="casa-head" data-key="casa-head">'
    + '<button class="plain" data-hint="HomeMind è disponibile nell’app" aria-label="HomeMind">' + aiOrb(42, false) + '</button>'
    + '<div class="casa-hello"><h1 class="gradient-text">' + esc(name ? greeting + ', ' + name : greeting) + '</h1>'
    + '<p><i class="dot t-' + status.balance.token + '"></i>' + esc(status.balance.label) + '</p></div>'
    + (S.editing ? '<button class="edit-btn ghost" data-edit="reset">Ripristina</button>' : '')
    + '<button class="edit-btn' + (S.editing ? ' on' : '') + '" data-edit="toggle">' + (S.editing ? 'Fine' : 'Modifica') + '</button>'
    + '<span class="avatar" aria-label="Profilo di ' + esc(name) + '"><b>' + esc(name.charAt(0).toUpperCase()) + '</b><i class="t-' + presence + '"></i></span>'
    + '</header>';
}

function protectionCard(snap) {
  const limitW = (snap.loadSettings || {}).limitW || 0;
  const total = snap.meter.powerW || 0;
  const shed = snap.loads.filter((load) => load.shed);
  const overload = limitW > 0 && total > limitW;
  if (!overload && !shed.length) return '';
  const enabled = (snap.loadSettings || {}).isEnabled !== false;
  const detail = overload
    ? appPower(total) + ' su ' + appPower(limitW) + '. ' + (enabled ? 'Home Assistant stacca il primo carico se dura.' : 'Protezione spenta: spegni qualcosa.')
    : shed.map((load) => load.name).join(', ') + ' senza corrente per restare sotto ' + appPower(limitW) + '. Ora ' + appPower(total) + '.';
  const token = overload ? 'red' : 'orange';
  return '<button class="neon t-' + token + ' tinted notice" data-key="protection" data-tab="energia">'
    + '<span class="glow-icon t-' + token + '">' + icon(overload ? 'warning' : 'boltfill') + '</span>'
    + '<span class="notice-text"><b>' + (overload ? 'Contatore sopra il limite' : 'Carichi staccati') + '</b><small>' + esc(detail) + '</small></span>'
    + icon('chevron', 'chev') + '</button>';
}

function heroCard(snap, status) {
  const pills = [];
  pills.push({ icon: 'shieldslash', title: 'Antifurto', value: 'Disinserito', token: 'neutral' });
  if (status.solarW != null) {
    const producing = status.solarW >= 50;
    pills.push({ icon: 'sun', title: 'Fotovoltaico', value: producing ? appPower(status.solarW) : 'Fermo', token: producing ? 'amber' : 'neutral' });
  }
  if (status.people != null) {
    pills.push({ icon: status.people > 0 ? 'people' : 'motion', title: 'Presenza', value: peopleLabel(status.people), token: status.people > 0 ? 'cyan' : 'neutral' });
  }
  if (snap.meter.powerW != null) {
    const band = efficiencyBand(snap.meter.powerW);
    pills.push({ icon: 'leaf', title: 'Consumo', value: band.label, token: band.token });
  }
  if (status.indoorTemperature != null) {
    pills.push({ icon: 'thermo', title: 'Clima', value: status.indoorTemperature.toFixed(1) + ' °C', token: climateToken(status.indoorTemperature) });
  }
  pills.push({ icon: 'power', title: 'Dispositivi', value: status.actuators.length === 0 ? 'Nessuno' : status.activeActuators + ' accesi', token: status.activeActuators > 0 ? 'amber' : 'neutral' });
  const lit = Math.min(6, status.activeActuators);
  return '<article class="neon tinted t-blue hero-card" data-key="hero-card" data-deep>'
    + '<button class="plain hero-house" data-tab="stanze" data-key="hero-house" data-deep aria-label="Apri le stanze">'
    + '<span class="house js-draw" data-key="house" data-draw="house" data-sig="house-' + lit + '" data-lit="' + lit + '"></span>'
    + '<span class="house-caption" data-key="house-caption"><b>' + esc(snap.homeLabel || 'Casa') + '</b> · ' + snap.rooms.length + ' stanze ' + icon('chevron') + '</span></button>'
    + '<div class="pills" data-key="pills" data-deep>' + pills.slice(0, 4).map((pill) =>
      '<div class="pill t-' + pill.token + '" data-key="pill-' + pill.title + '"><span>' + icon(pill.icon) + '<em>' + pill.title + '</em></span><b class="' + fitClass(pill.value) + '">' + esc(pill.value) + '</b></div>').join('')
    + '</div></article>';
}

// Come `minimumScaleFactor(0.7)` di SwiftUI: un valore lungo si rimpicciolisce
// invece di essere troncato.
function fitClass(text) {
  const length = String(text).length;
  return length > 14 ? 'fit-2' : length > 11 ? 'fit-1' : '';
}

function casaHistory() { return (S.history[CASA_HISTORY_HOURS] || {}).points || null; }

// Variazione rispetto alla stessa fascia di ieri (EnergyManager.dailyChangePercent).
function dailyChangePercent(points) {
  if (!points || points.length < 2) return null;
  const now = Date.now() / 1000;
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const startToday = midnight.getTime() / 1000;
  const startYesterday = startToday - 86400;
  if (points[0][0] > startYesterday) return null;
  const integrate = (list) => {
    let wattHours = 0;
    for (let i = 1; i < list.length; i++) {
      const hours = (list[i][0] - list[i - 1][0]) / 3600;
      if (hours <= 0 || hours >= 3) continue;
      wattHours += (list[i][1] + list[i - 1][1]) / 2 * hours;
    }
    return wattHours / 1000;
  };
  const today = integrate(points.filter((p) => p[0] >= startToday));
  const yesterday = integrate(points.filter((p) => p[0] >= startYesterday && p[0] <= now - 86400));
  if (yesterday <= 0.05) return null;
  return (today - yesterday) / yesterday * 100;
}

function energyLiveCard(snap) {
  const power = snap.meter.powerW || 0;
  const points = casaHistory();
  const change = dailyChangePercent(points);
  let badge = '';
  if (change != null && Math.abs(change) >= 1) {
    const down = change < 0;
    badge = '<span class="change t-' + (down ? 'green' : 'amber') + '">' + icon(down ? 'arrowdr' : 'arrowur') + Math.abs(change).toFixed(0) + '% vs ieri</span>';
  }
  const stamp = points && points.length ? points.length + '-' + points[points.length - 1][0] : 'vuoto';
  return '<article class="neon tinted t-cyan energy-live" data-key="energy-live" data-deep>'
    + '<div class="el-head" data-key="el-head"><div><span class="el-label">Energia in tempo reale</span>'
    + '<div class="el-value"><b>' + (power / 1000).toFixed(1) + '</b><em>kW</em>' + badge + '</div></div>'
    + '<div class="el-side"><button class="expand" data-tab="energia" aria-label="Apri la schermata Energia">' + icon('expand') + '</button>'
    + '<div class="period">' + [['today', 'Oggi'], ['rolling', '24 h']].map((p) =>
      '<button class="' + (S.casaPeriod === p[0] ? 'active' : '') + '" data-period="' + p[0] + '">' + p[1] + '</button>').join('') + '</div></div></div>'
    + '<p class="el-source" data-key="el-source">' + (snap.meter.name ? 'da ' + esc(snap.meter.name) : '') + '</p>'
    + '<div class="el-chart js-draw" data-key="el-chart" data-draw="energy" data-sig="energy-' + S.casaPeriod + '-' + stamp + '"></div>'
    + identifiedLegend(snap) + '</article>';
}

function loadsSection(snap) {
  const readings = loadReadings(snap);
  const managed = new Set();
  readings.forEach((r) => { managed.add(r.load.switchEntityId); if (r.load.powerEntityId) managed.add(r.load.powerEntityId); });
  const measured = snap.entities.filter((e) => appIsPowerSensor(e) && e.id !== snap.meter.id && appPowerW(e) != null);
  const others = measured.filter((e) => appPowerW(e) > 5 && !managed.has(e.id)).sort((a, b) => appPowerW(b) - appPowerW(a));
  if (!readings.length && !others.length) return '';
  const totalMeasured = measured.reduce((sum, e) => sum + appPowerW(e), 0);
  const reference = Math.max(totalMeasured, snap.meter.powerW || 0);
  const share = (watts) => watts > 0 && reference > 0 ? Math.min(1, watts / reference) : 0;
  const running = readings.filter((r) => r.state === 'running').reduce((sum, r) => sum + (r.watts || 0), 0)
    + others.reduce((sum, e) => sum + appPowerW(e), 0);
  const tile = (key, name, iconName, watts, part, state, token, offline) =>
    '<div class="load-tile t-' + token + (offline ? ' offline' : '') + '" data-key="' + esc(key) + '"><span class="lt-head">' + icon(iconName) + '<em>' + esc(name) + '</em></span>'
    + '<span class="lt-value"><b>' + (watts != null ? appPower(watts) : '—') + '</b><small>' + esc(state) + '</small></span>'
    + segmentedBar(part, token, 10) + '</div>';
  const tiles = readings.map((r) => tile('lt-' + r.load.id, r.load.name, r.control ? appIcon(r.control) : 'plugfill',
    r.known ? (r.watts || 0) : null, r.known ? share(r.watts || 0) : 0, r.detail, r.token, r.state === 'offline'))
    .concat(others.slice(0, Math.max(0, 6 - readings.length)).map((e) => tile('lt-' + e.id, e.name, appIcon(e), appPowerW(e), share(appPowerW(e)), 'sta assorbendo', 'amber')));
  return '<section class="loads" data-key="loads" data-deep>'
    + '<div class="loads-head" data-key="loads-head">' + sectionHeader('Carichi di casa', 'plugfill')
    + '<b class="' + (running > 0 ? 'running' : '') + '">' + (running > 0 ? appPower(running) : 'in attesa') + '</b></div>'
    + '<div class="load-grid" data-key="load-grid" data-deep>' + tiles.join('') + '</div></section>';
}

function statusSection(snap, status) {
  const items = [];
  items.push({ id: 'security', icon: 'shieldslash', title: 'Antifurto', value: 'Disinserito',
               caption: status.openContacts ? status.openContacts + ' aperture' : 'Tutto chiuso', token: 'neutral', tab: 'sicurezza' });
  if (status.solarW != null) {
    const producing = status.solarW >= 50;
    items.push({ id: 'solar', icon: 'sun', title: 'Fotovoltaico', value: appPower(status.solarW), caption: producing ? 'In erogazione' : 'Non produce', token: producing ? 'amber' : 'neutral' });
  }
  if (status.people != null) {
    const names = status.peopleNames;
    const caption = status.people === 0 ? 'Casa vuota' : !names.length ? 'Rilevate adesso'
      : names.length <= 2 ? names.join(', ') : names.slice(0, 2).join(', ') + ' +' + (names.length - 2);
    items.push({ id: 'people', icon: status.people > 0 ? 'people' : 'motion', title: 'Persone in casa', value: String(status.people), caption, token: status.people > 0 ? 'cyan' : 'neutral', tab: 'sicurezza' });
  }
  if (items.length < 3 && snap.meter.powerW != null) {
    const band = efficiencyBand(snap.meter.powerW);
    items.push({ id: 'power', icon: 'boltfill', title: 'Consumo adesso', value: appPower(snap.meter.powerW), caption: band.label, token: band.token, tab: 'energia' });
  }
  if (items.length < 3 && status.indoorTemperature != null) {
    items.push({ id: 'climate', icon: 'thermo', title: 'Temperatura', value: status.indoorTemperature.toFixed(1) + ' °C', caption: 'Media interna', token: climateToken(status.indoorTemperature) });
  }
  return '<section data-key="stato" data-deep>' + '<div data-key="stato-head">' + sectionHeader('Stato della casa', 'housefill') + '</div>'
    + '<div class="status-grid" data-key="stato-grid" data-deep>' + items.map((item) =>
      '<' + (item.tab ? 'button data-tab="' + item.tab + '"' : 'div') + ' class="status-tile t-' + item.token + '" data-key="st-' + item.id + '">'
      + '<span class="st-title ' + fitClass(item.title) + '"><i class="dot t-' + item.token + '"></i>' + item.title + '</span>' + icon(item.icon, 'st-icon')
      + '<b>' + esc(item.value) + '</b><small>' + esc(item.caption) + '</small></' + (item.tab ? 'button' : 'div') + '>').join('')
    + '</div></section>';
}

const BRAIN_NODES = [[0.50, 0.08], [0.20, 0.24], [0.80, 0.26], [0.38, 0.44], [0.68, 0.48], [0.14, 0.62], [0.86, 0.66], [0.46, 0.76], [0.66, 0.92]];
const BRAIN_LINKS = [[0, 1], [0, 2], [1, 3], [2, 4], [3, 4], [1, 5], [2, 6], [3, 7], [4, 7], [5, 7], [6, 4], [7, 8]];
function brainSVG() {
  const W = 64, H = 76;
  const at = (i) => [BRAIN_NODES[i][0] * W, BRAIN_NODES[i][1] * H];
  return '<svg class="brain" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true">'
    + BRAIN_LINKS.map((l) => '<line x1="' + at(l[0])[0].toFixed(1) + '" y1="' + at(l[0])[1].toFixed(1) + '" x2="' + at(l[1])[0].toFixed(1) + '" y2="' + at(l[1])[1].toFixed(1) + '"/>').join('')
    + BRAIN_NODES.map((n, i) => '<circle cx="' + (n[0] * W).toFixed(1) + '" cy="' + (n[1] * H).toFixed(1) + '" r="' + (i % 3 === 0 ? 2.6 : 2) + '"/>').join('') + '</svg>';
}
function predictionsSection() {
  // Le prediction nascono da automazioni e abitudini che vivono sul telefono:
  // qui non ci sono, e lo si dice invece di inventarne.
  return '<section data-key="prediction">' + sectionHeader('Prossime prediction', 'brain')
    + '<div class="neon tinted t-violet predictions">' + brainSVG()
    + '<div><b>Le prediction sono sul telefono</b><p>HomeMind le ricava da automazioni e abitudini salvate nell’app: aprila per vedere cosa succederà.</p></div></div></section>';
}

function quickRow(snap, status) {
  const chips = [];
  if (status.outdoorLights.length) {
    const on = status.outdoorLights.some(appIsOn);
    chips.push({ key: 'outdoor', icon: 'bulb', title: 'Luci esterne', value: on ? 'ON' : 'OFF', token: 'amber', on, attr: 'data-quick="outdoor"' });
  }
  if (status.irrigation) {
    const on = appIsOn(status.irrigation);
    chips.push({ key: 'irrigation', icon: 'drop', title: 'Irrigazione', value: on ? 'ON' : 'OFF', token: 'cyan', on, attr: 'data-quick="irrigation" data-flash="' + esc(status.irrigation.id) + '"', flash: isFlashing(status.irrigation.id) });
  }
  if (status.gate) {
    const on = appIsOn(status.gate.entity);
    const value = status.gate.knowsPosition ? (on ? 'APERTO' : 'CHIUSO') : (on ? 'ATTIVO' : 'APRI');
    chips.push({ key: 'gate', icon: 'garage', title: 'Cancello', value, token: on ? 'orange' : 'green', on, attr: 'data-quick="gate" data-flash="' + esc(status.gate.entity.id) + '"', flash: isFlashing(status.gate.entity.id) });
  }
  if (!chips.length) {
    const lights = snap.entities.filter((e) => appDomain(e) === 'light');
    const on = lights.some(appIsOn);
    chips.push({ key: 'lights', icon: 'bulb', title: 'Tutte le luci', value: on ? 'ON' : 'OFF', token: 'amber', on, attr: 'data-quick="lights"' });
    chips.push({ key: 'alarm', icon: 'shieldslash', title: 'Antifurto', value: 'OFF', token: 'neutral', on: false, attr: 'data-tab="sicurezza"' });
  }
  return '<div class="quick-row" data-key="quick" data-deep>' + chips.map((chip) =>
    '<button class="quick-chip t-' + chip.token + (chip.on ? ' on' : '') + (chip.flash ? ' flash' : '') + '" data-key="qc-' + chip.key + '" ' + chip.attr + '>' + icon(chip.icon)
    + '<span><b>' + chip.title + '</b><small>' + chip.value + '</small></span></button>').join('') + '</div>';
}

function alertsSection(status) {
  if (!status.lowBattery.length && !status.offline.length) return '';
  const row = (e, message, token) => '<div class="alert-row t-' + token + '">' + icon(appIcon(e), 'ar-icon')
    + '<span><b>' + esc(e.name) + '</b><small>' + esc(message) + '</small></span>' + icon('chevron', 'chev') + '</div>';
  return '<section data-key="controllare">' + sectionHeader('Da controllare', 'warning')
    + '<div class="neon alerts">' + status.lowBattery.map((e) => row(e, 'Batteria al ' + appBattery(e) + '%', 'red')).join('')
    + status.offline.slice(0, 3).map((e) => row(e, 'Non risponde da ' + appRelative(e.updated), 'neutral')).join('') + '</div></section>';
}

// Consumo imparato dal server confrontando il contatore prima e dopo lo scatto.
function estimateText(e) {
  // Presa con il suo misuratore: il consumo di adesso, letto o dedotto.
  // Altrimenti la stima (o la media del ciclo): solo il numero, i dettagli
  // stanno nella scheda che si apre toccando il tasto.
  if (e.nowW != null) return appPower(e.nowW);
  return e.estW != null ? appPower(e.estW) : '';
}
function estimateChip(e) {
  const text = estimateText(e);
  return text ? '<small class="est">' + esc(text) + '</small>' : '';
}

// Riga sotto il grafico: quanta parte del consumo di adesso ha un nome.
function identifiedLegend(snap) {
  const known = snap.identified;
  if (!known || known.unknownW == null) return '';
  return '<p class="known-legend" data-key="known-legend"><span><i class="known"></i>Identificato <b>' + appPower(known.knownW) + '</b></span>'
    + '<span><i class="unknown"></i>Da identificare <b>' + appPower(known.unknownW) + '</b></span></p>';
}

function entityTile(e) {
  const available = appAvailable(e);
  const on = appIsOn(e);
  const token = appTint(e);
  const pending = S.pending[e.id] && S.pending[e.id].until > Date.now();
  let control = '';
  if (appIsActuator(e)) {
    const action = e.controlAs === 'button' ? 'press' : ['switch', 'light', 'fan'].includes(appDomain(e)) ? 'toggle' : '';
    control = '<button class="tile-power' + (on ? ' on' : '') + '" ' + (action && available ? 'data-act="' + action + '" data-id="' + esc(e.id) + '"' : 'disabled')
      + ' aria-label="' + esc(e.name) + '">' + icon(on ? 'powercirclefill' : 'powercircle') + '</button>';
  } else if (appBattery(e) != null && appBattery(e) <= 25) {
    control = '<span class="tile-battery">' + icon('battery') + '</span>';
  }
  return '<article class="tile t-' + token + (on ? ' on' : '') + (available ? '' : ' offline') + (pending ? ' pending' : '') + (isFlashing(e.id) ? ' flash' : '') + '" data-key="tile-' + esc(e.id) + '"'
    + (detailable(e) ? ' data-detail="' + esc(e.id) + '"' : '') + '>'
    + '<div class="tile-top"><span class="tile-icon">' + icon(appIcon(e)) + '</span>' + control + '</div>'
    + '<h3>' + esc(e.name) + '</h3><b class="tile-value">' + esc(appDisplayValue(e)) + estimateChip(e) + '</b></article>';
}

function favoritesSection(snap, status) {
  const favorites = snap.entities.filter((e) => e.favorite);
  const shown = favorites.length ? favorites : status.actuators.filter(appIsOn);
  if (!shown.length) return '';
  const pages = [];
  for (let i = 0; i < shown.length; i += 4) pages.push(shown.slice(i, i + 4));
  const head = '<div data-key="pref-head">' + sectionHeader(favorites.length ? 'Preferiti' : 'Acceso adesso', favorites.length ? 'star' : 'power') + '</div>';
  if (pages.length <= 1) {
    return '<section data-key="preferiti" data-deep>' + head + '<div class="tile-grid" data-key="pref-grid" data-deep>' + shown.map(entityTile).join('') + '</div></section>';
  }
  const current = Math.min(S.favPage || 0, pages.length - 1);
  return '<section data-key="preferiti" data-deep>' + head
    + '<div class="tile-pages" data-key="pref-pages" data-deep>' + pages.map((page, i) =>
      '<div class="tile-grid" data-key="pref-page-' + i + '" data-deep>' + page.map(entityTile).join('') + '</div>').join('') + '</div>'
    + '<div class="page-dots" data-key="pref-dots">' + pages.map((_, i) => '<i class="' + (i === current ? 'on' : '') + '"></i>').join('') + '</div></section>';
}

// ---------- riquadri della Casa: ordine e misure scelti dall'utente ----------
// Finche' nessuno li tocca la Casa resta impaginata come l'app. Con "Modifica"
// diventa una griglia a 12 colonne: ogni riquadro si trascina dalla sua
// etichetta e si ridimensiona dall'angolo. La disposizione sta sul server,
// una per formato di schermo, cosi' vale per tutti i browser.
const PANEL_NAMES = { hero: 'Casa', energy: 'Energia', loads: 'Carichi', status: 'Stato della casa', predictions: 'Previsioni',
  quick: 'Azioni rapide', alerts: 'Da controllare', favorites: 'Preferiti' };
const PANEL_DEFAULTS = {
  regular: [['hero', 8], ['loads', 4], ['energy', 12], ['status', 6], ['predictions', 6], ['quick', 12], ['alerts', 6], ['favorites', 6]],
  phone: ['hero', 'energy', 'loads', 'status', 'predictions', 'quick', 'alerts', 'favorites'].map((id) => [id, 12]),
};
function panelMode() { return document.body.classList.contains('regular') ? 'regular' : 'phone'; }
function panelLayout(snap) {
  const mode = panelMode();
  const saved = S.editing && S.panelDraft ? S.panelDraft : ((snap.panel || {})[mode] || null);
  if (!saved && !S.editing) return null;
  const list = (saved || []).filter((p) => PANEL_NAMES[p.id]).map((p) => ({ id: p.id, w: p.w || 12, h: p.h || null }));
  PANEL_DEFAULTS[mode].forEach((d) => { if (!list.some((p) => p.id === d[0])) list.push({ id: d[0], w: d[1], h: null }); });
  return list;
}
function panelSizeText(p) { return (panelMode() === 'regular' ? p.w + '/12' : '') + (p.h ? (panelMode() === 'regular' ? ' · ' : '') + p.h + ' px' : ''); }

function viewCasa(snap) {
  const status = homeStatus(snap);
  const regular = document.body.classList.contains('regular');
  const hero = heroCard(snap, status);
  const energy = snap.meter.id ? energyLiveCard(snap) : '';
  const loads = snap.meter.id ? loadsSection(snap) : '';
  const alerts = alertsSection(status), favorites = favoritesSection(snap, status);
  let html = casaHeader(snap, status) + protectionCard(snap);
  const layout = panelLayout(snap);
  if (layout) {
    const content = { hero, energy, loads, status: statusSection(snap, status), predictions: predictionsSection(), quick: quickRow(snap, status), alerts, favorites };
    if (S.editing) html += '<p class="edit-note" data-key="edit-note">Trascina un riquadro dalla sua etichetta per spostarlo; tira l’angolo in basso a destra per ridimensionarlo.</p>';
    html += '<div class="panel-grid' + (S.editing ? ' editing' : '') + '" data-key="panel-grid" data-deep>' + layout.map((p) => {
      const inner = content[p.id] || (S.editing ? '<div class="neon panel-empty" data-key="vuoto">Ora non c’è niente da mostrare qui</div>' : '');
      if (!inner) return '';
      return '<div class="panel' + (p.h ? ' sized' : '') + '" data-panel="' + p.id + '" data-key="panel-' + p.id + '" data-deep style="grid-column:span ' + p.w + ';' + (p.h ? 'height:' + p.h + 'px;' : '') + '">'
        + '<div class="panel-body" data-key="pb-' + p.id + '" data-deep>' + inner + '</div>'
        + (S.editing ? '<div class="panel-ui" data-key="pu-' + p.id + '"><span class="panel-grip">' + icon('expand') + esc(PANEL_NAMES[p.id]) + '<em>' + esc(panelSizeText(p)) + '</em></span>'
          + (p.h ? '<button class="panel-auto" data-panel-auto="' + p.id + '">Altezza automatica</button>' : '') + '<i class="panel-resize" aria-label="Ridimensiona"></i></div>' : '')
        + '</div>';
    }).join('') + '</div>';
    return '<div class="casa" data-key="casa" data-deep>' + html + '</div>';
  }
  if (regular && snap.meter.id) {
    html += '<div class="casa-top" data-key="casa-top" data-deep><div class="casa-top-main" data-key="casa-top-main" data-deep>' + hero + energy + '</div>'
      + (loads ? '<div class="casa-top-side" data-key="casa-top-side" data-deep>' + loads + '</div>' : '') + '</div>';
  } else {
    html += hero + energy + loads;
  }
  html += '<div class="adaptive" data-key="ad-1" data-deep><div data-key="ad-1a" data-deep>' + statusSection(snap, status) + '</div><div data-key="ad-1b" data-deep>' + predictionsSection() + '</div></div>';
  html += quickRow(snap, status);
  if (alerts || favorites) {
    html += '<div class="adaptive" data-key="ad-2" data-deep><div data-key="ad-2a" data-deep>' + alerts + '</div><div data-key="ad-2b" data-deep>' + favorites + '</div></div>';
  }
  return '<div class="casa" data-key="casa" data-deep>' + html + '</div>';
}

// ---------- disegni che dipendono dalla larghezza vera -----------------------

function drawHouse(element) {
  const w = element.clientWidth, h = element.clientHeight;
  if (!w || !h) return false;
  const lit = Number(element.dataset.lit) || 0;
  const scale = Math.min(w / 320, h / 150);
  const baseY = h * 0.90, roofY = h * 0.16, wallY = h * 0.42, left = w * 0.18, right = w - w * 0.18, mid = w / 2, door = w * 0.08;
  let gridPath = '';
  for (let x = 0; x <= w; x += 22) gridPath += 'M' + x + ' 0V' + h;
  for (let y = 0; y <= h; y += 22) gridPath += 'M0 ' + y + 'H' + w;
  const outline = 'M' + left + ' ' + wallY + 'V' + baseY + 'H' + right + 'V' + wallY
    + 'M' + (left - w * 0.05) + ' ' + wallY + 'L' + mid + ' ' + roofY + 'L' + (right + w * 0.05) + ' ' + wallY
    + 'M' + left + ' ' + h * 0.63 + 'H' + right
    + 'M' + (mid - door / 2) + ' ' + baseY + 'V' + (baseY - h * 0.18) + 'H' + (mid + door / 2) + 'V' + baseY
    + 'M' + w * 0.06 + ' ' + baseY + 'H' + (w - w * 0.06);
  const winW = 13 * scale, winH = 11 * scale, gap = 14 * scale;
  const rowWidth = 6 * winW + 5 * gap;
  let windows = '';
  for (let i = 0; i < 6; i++) {
    const x = (w - rowWidth) / 2 + i * (winW + gap), y = h / 2 + h * 0.07 - winH / 2;
    windows += '<rect class="' + (i < lit ? 'lit' : '') + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + winW.toFixed(1) + '" height="' + winH.toFixed(1) + '" rx="2"/>';
  }
  element.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" aria-hidden="true">'
    + '<defs><linearGradient id="house-stroke" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#22D3EE"/><stop offset="1" stop-color="#8B5CF6"/></linearGradient></defs>'
    + '<path class="house-grid" d="' + gridPath + '"/><path class="house-outline" d="' + outline + '"/>' + windows + '</svg><i class="shimmer"></i>';
  return true;
}

// Interpolazione monotona (come `.interpolationMethod(.monotone)` di Swift
// Charts): la curva passa per i punti senza inventare gobbe fra l'uno e l'altro.
function monotonePath(pts) {
  const n = pts.length;
  if (n < 3) return 'M' + pts.map((p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L');
  const dx = [], slope = [], tangent = new Array(n);
  for (let i = 0; i < n - 1; i++) { dx.push(pts[i + 1][0] - pts[i][0]); slope.push(dx[i] ? (pts[i + 1][1] - pts[i][1]) / dx[i] : 0); }
  tangent[0] = slope[0]; tangent[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) tangent[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) { tangent[i] = 0; tangent[i + 1] = 0; continue; }
    const a = tangent[i] / slope[i], b = tangent[i + 1] / slope[i], sum = a * a + b * b;
    if (sum > 9) { const t = 3 / Math.sqrt(sum); tangent[i] = t * a * slope[i]; tangent[i + 1] = t * b * slope[i]; }
  }
  let d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
  for (let i = 0; i < n - 1; i++) {
    const third = dx[i] / 3;
    d += 'C' + (pts[i][0] + third).toFixed(1) + ' ' + (pts[i][1] + tangent[i] * third).toFixed(1) + ' '
      + (pts[i + 1][0] - third).toFixed(1) + ' ' + (pts[i + 1][1] - tangent[i + 1] * third).toFixed(1) + ' '
      + pts[i + 1][0].toFixed(1) + ' ' + pts[i + 1][1].toFixed(1);
  }
  return d;
}

function drawEnergyChart(element) {
  const w = element.clientWidth, h = element.clientHeight || 150;
  if (!w) return false;
  const all = casaHistory();
  const now = Date.now() / 1000;
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const today = S.casaPeriod === 'today';
  const start = today ? midnight.getTime() / 1000 : now - 86400;
  const end = today ? start + 86400 : now;
  const points = (all || []).filter((p) => p[0] >= start && p[0] <= end);
  if (points.length < 2) {
    element.innerHTML = '<p class="chart-note">' + (all ? 'Serve qualche ora di storico per disegnare la curva.' : 'Carico lo storico…') + '</p>';
    return true;
  }
  const peak = Math.max.apply(null, points.map((p) => p[1])) / 1000;
  const step = peak < 1.2 ? 0.5 : peak < 3 ? 1 : peak < 7 ? 2 : peak < 16 ? 5 : 10;
  const top = Math.max(step * 2, Math.ceil(peak / step) * step);
  const left = 20, right = 6, padTop = 8, bottom = 16;
  const x = (t) => left + (t - start) / (end - start) * (w - left - right);
  const y = (kw) => padTop + (1 - kw / top) * (h - padTop - bottom);
  let axis = '';
  for (let v = 0; v <= top + 1e-9; v += step) {
    axis += '<line class="grid" x1="' + left + '" x2="' + (w - right) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/>'
      + '<text x="' + (left - 5) + '" y="' + (y(v) + 3).toFixed(1) + '" text-anchor="end">' + (v === Math.round(v) ? String(Math.round(v)) : v.toFixed(1)) + '</text>';
  }
  const tick = new Date(start * 1000); tick.setMinutes(0, 0, 0);
  tick.setHours(Math.ceil(tick.getHours() / 6) * 6);
  for (; tick.getTime() / 1000 < end - 60; tick.setHours(tick.getHours() + 6)) {
    const t = tick.getTime() / 1000;
    if (t < start) continue;
    axis += '<line class="grid" x1="' + x(t).toFixed(1) + '" x2="' + x(t).toFixed(1) + '" y1="' + padTop + '" y2="' + (h - bottom) + '"/>'
      + '<text x="' + (x(t) + 3).toFixed(1) + '" y="' + (h - 4) + '">' + tick.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) + '</text>';
  }
  const coords = points.map((p) => [x(p[0]), y(p[1] / 1000)]);
  const line = monotonePath(coords);
  const area = line + 'L' + coords[coords.length - 1][0].toFixed(1) + ' ' + y(0).toFixed(1) + 'L' + coords[0][0].toFixed(1) + ' ' + y(0).toFixed(1) + 'Z';
  // Sotto la curva del totale, la fascia di cio' che ha gia' un nome: lo
  // spazio fra le due e' il consumo ancora da identificare.
  let known = '';
  if (points.some((p) => p[2] > 0)) {
    const knownCoords = points.map((p) => [x(p[0]), y((p[2] || 0) / 1000)]);
    const knownLine = monotonePath(knownCoords);
    known = '<path d="' + knownLine + 'L' + knownCoords[knownCoords.length - 1][0].toFixed(1) + ' ' + y(0).toFixed(1) + 'L' + knownCoords[0][0].toFixed(1) + ' ' + y(0).toFixed(1)
      + 'Z" fill="#34D399" fill-opacity=".30"/><path d="' + knownLine + '" fill="none" stroke="#34D399" stroke-width="1.4" stroke-linejoin="round"/>';
  }
  const last = points[points.length - 1], lastXY = coords[coords.length - 1];
  const tipW = 54, tipH = 30;
  const tipLeft = Math.max(left, Math.min(w - right - tipW, lastXY[0] - tipW / 2));
  const tipTop = lastXY[1] - 8 - tipH < 0 ? Math.min(h - bottom - tipH, lastXY[1] + 10) : lastXY[1] - 8 - tipH;
  element.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" role="img" aria-label="Potenza della casa in kW">'
    + '<defs><linearGradient id="el-line" gradientUnits="userSpaceOnUse" x1="' + left + '" x2="' + (w - right) + '" y1="0" y2="0"><stop offset="0" stop-color="#22D3EE"/><stop offset="1" stop-color="#A855F7"/></linearGradient>'
    + '<linearGradient id="el-area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#22D3EE" stop-opacity=".35"/><stop offset="1" stop-color="#8B5CF6" stop-opacity=".05"/></linearGradient></defs>'
    + axis + '<path d="' + area + '" fill="url(#el-area)"/>' + known + '<path d="' + line + '" fill="none" stroke="url(#el-line)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
    + '<circle cx="' + lastXY[0].toFixed(1) + '" cy="' + lastXY[1].toFixed(1) + '" r="4.7" fill="#fff"/></svg>'
    + '<span class="chart-tip" style="left:' + tipLeft.toFixed(0) + 'px;top:' + tipTop.toFixed(0) + 'px"><b>' + (last[1] / 1000).toFixed(1) + ' kW</b><small>'
    + new Date(last[0] * 1000).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) + '</small></span>';
  return true;
}

// Ridisegna cio' che non e' ancora stato disegnato a questa larghezza.
function drawPending(force) {
  document.querySelectorAll('.js-draw').forEach((element) => {
    const key = element.dataset.sig + '@' + element.clientWidth + 'x' + element.clientHeight;
    if (!force && element._drawn === key) return;
    const done = element.dataset.draw === 'house' ? drawHouse(element) : drawEnergyChart(element);
    if (done) element._drawn = element.dataset.sig + '@' + element.clientWidth + 'x' + element.clientHeight;
  });
}
