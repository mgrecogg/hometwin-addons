// Icone a tratto, disegnate su una griglia 24x24. Niente font ne' librerie:
// la pagina deve funzionare anche se il Mac mini non ha Internet.
const ICON_PATHS = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M10 19.5v-5h4v5"/>',
  rooms: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  bolt: '<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.2 7.5 9.5 4.4-1.3 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  bulb: '<path d="M9 17.5h6"/><path d="M10 20.5h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2h5c.1-.8.5-1.5 1.1-2A6 6 0 0 0 12 3z"/>',
  plug: '<path d="M9 3v5"/><path d="M15 3v5"/><path d="M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0z"/><path d="M12 17v4"/>',
  power: '<path d="M12 3v8"/><path d="M6.6 6.6a7.6 7.6 0 1 0 10.8 0"/>',
  thermo: '<path d="M10 13.6V5a2 2 0 0 1 4 0v8.6a4 4 0 1 1-4 0z"/><path d="M12 9v7"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7"/>',
  person: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20.5c.8-4 3.8-6 7.5-6s6.700 2 7.500 6"/>',
  door: '<path d="M6 21V4.5A1.500 1.500 0 0 1 7.500 3h9A1.500 1.500 0 0 1 18 4.500V21"/><path d="M3.500 21h17"/><path d="M14.500 12.500h.01"/>',
  motion: '<circle cx="13" cy="4.800" r="1.800"/><path d="m9 21 2.500-5.500L9 12.500l1.500-4.500 3.500 1 2 3.500 3 1"/><path d="m5.500 12 2.500-3.500 2.500-.500"/><path d="m14 21-1-4.500"/>',
  drop: '<path d="M12 3.500c3.500 4 5.500 6.800 5.500 9.800a5.500 5.500 0 0 1-11 0c0-3 2-5.800 5.500-9.800z"/>',
  fan: '<circle cx="12" cy="12" r="1.600"/><path d="M12 10.400c-1-3.400.200-6.400 2.600-6.400 2.200 0 3 2.600 1 4.600-1 1-2.200 1.600-3.600 1.800z"/><path d="M13.600 12c3.400-1 6.400.200 6.400 2.600 0 2.200-2.600 3-4.600 1-1-1-1.600-2.200-1.800-3.600z"/><path d="M12 13.600c1 3.400-.200 6.400-2.600 6.400-2.200 0-3-2.600-1-4.600 1-1 2.200-1.600 3.600-1.800z"/><path d="M10.400 12c-3.400 1-6.400-.200-6.400-2.600 0-2.200 2.600-3 4.600-1 1 1 1.600 2.200 1.800 3.600z"/>',
  speaker: '<rect x="6" y="3" width="12" height="18" rx="2.500"/><circle cx="12" cy="14" r="3"/><path d="M12 7h.01"/>',
  car: '<path d="M4 15.500 5.800 9.800A2.500 2.500 0 0 1 8.200 8h7.600a2.500 2.500 0 0 1 2.400 1.800L20 15.500"/><rect x="3" y="13" width="18" height="5" rx="1.500"/><path d="M6.500 18v1.500"/><path d="M17.500 18v1.500"/>',
  battery: '<rect x="3" y="8" width="16" height="9" rx="2"/><path d="M21.500 11v3"/><path d="M6.500 11v3"/><path d="M9.500 11v3"/>',
  gauge: '<path d="M4.500 17a8.500 8.500 0 1 1 15 0"/><path d="m12 13 3.500-4.500"/><circle cx="12" cy="13.500" r="1.200"/>',
  sprinkler: '<path d="M12 21v-8"/><path d="M8.500 13h7"/><path d="M12 9.500V8"/><path d="M7 9 5.500 7.500"/><path d="M17 9l1.500-1.500"/><path d="M4.500 12.500 3 12"/><path d="M19.500 12.500 21 12"/><path d="M9 5.500 8.300 4"/><path d="M15 5.500l.700-1.500"/>',
  garage: '<path d="M3 10.500 12 4l9 6.500"/><path d="M5 9.500V20h14V9.500"/><path d="M8 20v-7h8v7"/><path d="M8 15.500h8"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  up: '<path d="m6 14.500 6-6 6 6"/>',
  down: '<path d="m6 9.500 6 6 6-6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.500"/>',
  play: '<path d="M8 5.500v13l10.500-6.500z"/>',
  next: '<path d="M6 6v12l9-6z"/><path d="M18 6v12"/>',
  prev: '<path d="M18 6v12l-9-6z"/><path d="M6 6v12"/>',
  warning: '<path d="M12 4 2.800 19.500h18.400z"/><path d="M12 10v4.500"/><path d="M12 17.200h.01"/>',
  window: '<rect x="4.500" y="3.500" width="15" height="17" rx="1.500"/><path d="M12 3.500v17"/><path d="M4.500 12h15"/>',
  sofa: '<path d="M5 11V8.500A2.500 2.500 0 0 1 7.500 6h9A2.500 2.500 0 0 1 19 8.500V11"/><path d="M3 12.500a2 2 0 0 1 4 0V15h10v-2.500a2 2 0 0 1 4 0V18H3z"/><path d="M5.500 18v1.500"/><path d="M18.500 18v1.500"/>',
  bed: '<path d="M3 19v-7.500A2.500 2.500 0 0 1 5.500 9h13a2.500 2.500 0 0 1 2.500 2.500V19"/><path d="M3 15.500h18"/><path d="M6 9V6.500h12V9"/>',
  fork: '<path d="M7 3v7a2 2 0 0 0 2 2v9"/><path d="M5 3v5"/><path d="M11 3v5a2 2 0 0 1-2 2"/><path d="M17 21v-7"/><path d="M17 14c-1.700-1-2.500-3-2.500-5.500S15.500 4 17 3z"/>',
  shower: '<path d="M5 21V6.500A3.500 3.500 0 0 1 12 6"/><path d="M8.500 9.500a3.500 3.500 0 0 1 7 0z"/><path d="M10 13v1.500"/><path d="M13.500 13v1.500"/><path d="M11.800 16.500V18"/>',
  stairs: '<path d="M3.500 20.500h5v-5h5v-5h5v-5h2"/>',
  tree: '<path d="M12 21v-6"/><path d="M12 3.500c3.500 0 6 2.500 6 5.800 0 3.200-2.500 5.700-6 5.700s-6-2.500-6-5.700c0-3.300 2.500-5.800 6-5.800z"/>',
  table: '<path d="M3.500 7.500h17"/><path d="M5.500 7.500V19"/><path d="M18.500 7.500V19"/><path d="M5.500 12h13"/>',
  sensor: '<circle cx="12" cy="12" r="2.200"/><path d="M7.800 7.800a6 6 0 0 0 0 8.400"/><path d="M16.200 7.800a6 6 0 0 1 0 8.400"/><path d="M5 5a10 10 0 0 0 0 14"/><path d="M19 5a10 10 0 0 1 0 14"/>',
  chevron: '<path d="m9.500 6 6 6-6 6"/>',
  back: '<path d="m14.500 6-6 6 6 6"/>',
  clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>',
  shieldslash: '<path d="M12 3 4.500 6v5.500c0 4.600 3.100 8.200 7.500 9.500 4.400-1.300 7.500-4.900 7.500-9.500V6z"/><path d="M4 3.500 20 20.500"/>',
  shieldhalf: '<path d="M12 3 4.500 6v5.500c0 4.600 3.100 8.200 7.500 9.500 4.400-1.300 7.500-4.900 7.500-9.500V6z"/><path d="M12 3 4.500 6v5.500c0 4.600 3.100 8.200 7.500 9.500z" fill="currentColor"/>',
  brain: '<path d="M9.500 4.500a2.800 2.800 0 0 0-3 2.800A3 3 0 0 0 5 12.500a3 3 0 0 0 2 4.500 2.600 2.600 0 0 0 5 .500V6.800a2.300 2.300 0 0 0-2.500-2.300z"/><path d="M14.500 4.500a2.800 2.800 0 0 1 3 2.800 3 3 0 0 1 1.500 5.200 3 3 0 0 1-2 4.500 2.600 2.600 0 0 1-5 .500"/>',
  powercircle: '<circle cx="12" cy="12" r="9"/><path d="M12 7.200v4.800"/><path d="M8.900 9.300a4.400 4.400 0 1 0 6.200 0"/>',
  powercirclefill: '<circle cx="12" cy="12" r="9.800" fill="currentColor" stroke="none"/><path d="M12 7.200v4.800" stroke="#141833"/><path d="M8.900 9.300a4.400 4.400 0 1 0 6.200 0" stroke="#141833"/>',
  expand: '<path d="M5 10.500V5h5.500"/><path d="M5 5l5.500 5.500"/><path d="M19 13.500V19h-5.500"/><path d="M19 19l-5.500-5.500"/>',
  arrowdr: '<path d="M7 7l10 10"/><path d="M17 9v8H9"/>',
  arrowur: '<path d="M7 17 17 7"/><path d="M9 7h8v8"/>',
  pin: '<path d="M12 21s6.500-6 6.500-11a6.500 6.500 0 0 0-13 0c0 5 6.500 11 6.500 11z"/><circle cx="12" cy="10" r="2.200"/>',
  chart: '<path d="M5 20V11"/><path d="M12 20V5"/><path d="M19 20v-6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.500v2.500M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300l1.800 1.800M16.900 16.900l1.800 1.800M5.300 18.700l1.800-1.800M16.900 7.100l1.800-1.800"/>',
};

// Icone piene (i simboli SF ".fill" dell'app): si riempiono invece di tracciarle.
const ICON_FILLED = {
  housefill: '<path d="M12 3 2.300 11.200h2.500v8.300c0 .4.300.7.700.7h4.300v-5.700h4.400v5.700h4.300c.400 0 .700-.300.700-.700v-8.300h2.500z"/>',
  boltfill: '<path d="M13.600 2 4.500 13.600h6.100L9.400 22l10.100-12.600h-6.200z"/>',
  leaf: '<path d="M20.500 3.500C11.500 3.500 5 8 5 14.300c0 1.300.300 2.500.900 3.500l-2.600 2.600 1.400 1.400 2.500-2.500c1 .600 2.200.900 3.500.900 6.500 0 9.800-6 9.800-16.700zM8.500 16.500c1-3.500 3.500-6.300 7.500-8.500-3 2.800-5 5.600-6 8.800z"/>',
  star: '<path d="m12 2.600 2.900 6 6.500.900-4.700 4.600 1.100 6.500L12 17.500l-5.800 3.100 1.100-6.500-4.700-4.600 6.500-.900z"/>',
  plugfill: '<path d="M8.300 2.500v4.300H7c-.600 0-1 .400-1 1V11a6 6 0 0 0 5 5.900v4.600h2v-4.600A6 6 0 0 0 18 11V7.800c0-.600-.400-1-1-1h-1.300V2.500h-2v4.300h-3.400V2.500z"/>',
  people: '<circle cx="7.800" cy="5.300" r="2.300"/><circle cx="16.200" cy="5.300" r="2.300"/><path d="M4 9.300h7.600l-1.400 6.200h-1v6H6.400v-6h-1zM12.400 9.300H20l-1.400 6.200h-1v6h-2.800v-6h-1z"/>',
  sparkles: '<path d="m10 3.500 1.700 4.800 4.800 1.700-4.800 1.700L10 16.500l-1.700-4.800L3.500 10l4.800-1.700zM18 13.500l.900 2.600 2.600.900-2.600.900-.900 2.600-.900-2.600-2.600-.900 2.600-.900z"/>',
};

// Simboli SF usati dall'app -> icona equivalente.
const SF_TO_ICON = {
  'door.garage.closed': 'garage', 'drop.fill': 'drop', 'fan.fill': 'fan', 'lightbulb.fill': 'bulb',
  'power': 'power', 'poweroutlet.type.l.fill': 'plug', 'sprinkler.and.droplets.fill': 'sprinkler',
  'thermometer.medium': 'thermo', 'sofa.fill': 'sofa', 'fork.knife': 'fork', 'bed.double.fill': 'bed',
  'shower.fill': 'shower', 'stairs': 'stairs', 'tree.fill': 'tree', 'car.fill': 'car',
  'table.furniture.fill': 'table', 'square.grid.2x2.fill': 'rooms',
};

function icon(name, extraClass) {
  if (ICON_FILLED[name]) {
    return '<svg class="icon ' + (extraClass || '') + '" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + ICON_FILLED[name] + '</svg>';
  }
  const path = ICON_PATHS[name] || ICON_PATHS.sensor;
  return '<svg class="icon ' + (extraClass || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
    + 'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
}
