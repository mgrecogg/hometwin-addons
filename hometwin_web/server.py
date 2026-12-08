#!/usr/bin/env python3
"""HomeTwin Web — la casa nel browser, servita dal Mac mini.

Un solo file, solo libreria standard (Python 3.8+): stessa regola dell'app,
"clona ed esegui". Fa tre cose:

1. serve l'interfaccia (cartella `static/`);
2. tiene per se' il token di Home Assistant e fa da tramite: il browser non lo
   vede mai, e chi apre la pagina puo' comandare solo le entita' che la Casa
   segue, con i soli comandi previsti;
3. scarica dalla Casa (la stessa Cloud Function che usa il telefono di un
   familiare) indirizzi, token, dispositivi, stanze e carichi protetti, e li
   rilegge ogni dieci minuti: cio' che si cambia dall'app arriva anche qui.

Configurazione in `config.json` (vedi README).
"""

import hashlib
import hmac
import bisect
import json
import os
import re
import secrets
import signal
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
# Dati che il server scrive: accanto al codice sul Mac, in /data nell'add-on
# di Home Assistant (l'unica cartella che sopravvive agli aggiornamenti).
DATA = os.environ.get("HOMETWIN_WEB_DATA", ROOT)
CONFIG_PATH = os.environ.get("HOMETWIN_WEB_CONFIG", os.path.join(DATA, "config.json"))
CACHE_PATH = os.path.join(DATA, "cache.json")
LEARNED_PATH = os.path.join(DATA, "consumi.json")
EXTRAS_PATH = os.path.join(DATA, "aggiunte.json")   # dispositivi aggiunti solo alla versione web
PANEL_PATH = os.path.join(DATA, "pannello.json")   # disposizione dei riquadri della Casa

# Add-on di Home Assistant: il Supervisor da' un token suo e un indirizzo
# interno verso HA; le richieste di Ingress (la pagina dentro HA) arrivano
# solo dal Supervisor, a questo indirizzo, dopo il login di HA.
SUPERVISOR_TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")
ADDON_OPTIONS_PATH = os.environ.get("HOMETWIN_WEB_OPTIONS", "")
INGRESS_PROXY = "172.30.32.2"
PANEL_IDS = ("hero", "energy", "loads", "status", "predictions", "quick", "alerts", "favorites")

HOME_FUNCTION = "https://europe-west1-hometwin-app.cloudfunctions.net/home"
LAYOUT_REFRESH_SECONDS = 600
STATES_TTL_SECONDS = 2.0
STALE_MEASURE_SECONDS = 600   # come `ManagedLoad.staleMeasureAfter` nell'app
SOLAR_WORDS = ("fotovoltaic", "photovoltaic", "solare", "solar", "inverter")

# Comandi ammessi per dominio: cio' che non e' qui non passa, qualunque cosa
# chieda il browser. I nomi a sinistra sono quelli dell'interfaccia.
ACTIONS = {
    "switch": {"turn_on": "switch.turn_on", "turn_off": "switch.turn_off"},
    "light": {"turn_on": "light.turn_on", "turn_off": "light.turn_off"},
    "fan": {"turn_on": "fan.turn_on", "turn_off": "fan.turn_off"},
    "input_boolean": {"turn_on": "input_boolean.turn_on", "turn_off": "input_boolean.turn_off"},
    "cover": {"open": "cover.open_cover", "close": "cover.close_cover", "stop": "cover.stop_cover"},
    "lock": {"lock": "lock.lock", "unlock": "lock.unlock"},
    "climate": {"set_mode": "climate.set_hvac_mode", "set_temperature": "climate.set_temperature",
                "set_fan": "climate.set_fan_mode"},
    "media_player": {"play_pause": "media_player.media_play_pause", "next": "media_player.media_next_track",
                     "previous": "media_player.media_previous_track", "set_volume": "media_player.volume_set"},
    "button": {"press": "button.press"},
    "scene": {"turn_on": "scene.turn_on"},
}
# Parametri che ogni comando puo' portare con se' (tutto il resto si scarta).
ACTION_DATA = {
    "set_mode": ("hvac_mode",),
    "set_temperature": ("temperature",),
    "set_fan": ("fan_mode",),
    "set_volume": ("volume_level",),
}


def log(*parts):
    print(time.strftime("%H:%M:%S"), *parts, flush=True)


def load_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return default


def save_json(path, value, private=False):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False)
    if private:
        os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def http_json(url, method="GET", body=None, headers=None, timeout=10):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    if data is not None:
        request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw) if raw else None


class Home:
    """Cio' che la Casa ha condiviso: collegamento a HA e layout."""

    def __init__(self, config):
        self.config = config
        self.lock = threading.Lock()
        self.urls = []
        self.token = ""
        self.entities = {}      # id -> scheda del layout (nome, stanza, icona...)
        self.order = []         # id nell'ordine del layout
        self.rooms = []
        self.loads = []
        self.load_settings = {}
        self.loaded_at = 0.0
        self.source = "nessuna"
        self.error = None

    # -- caricamento ---------------------------------------------------------

    def refresh(self):
        payload, source = None, None
        home_id, request_id = self.config.get("homeId"), self.config.get("requestId")
        if home_id and request_id:
            try:
                payload = http_json(self.config.get("homeFunctionURL", HOME_FUNCTION), "POST",
                                    {"action": "getConnectionByRequest", "homeId": home_id,
                                     "requestId": request_id}, timeout=20)
                source = "Casa"
                save_json(CACHE_PATH, payload, private=True)
                self.error = None
            except urllib.error.HTTPError as exc:
                detail = ""
                try:
                    detail = json.loads(exc.read()).get("error", "")
                except Exception:
                    pass
                self.error = "La Casa ha risposto %s %s" % (exc.code, detail)
                if exc.code == 403:
                    # Accesso revocato dall'app: la copia locale non vale piu'.
                    try:
                        os.remove(CACHE_PATH)
                    except OSError:
                        pass
                    with self.lock:
                        self.token, self.urls = "", []
                    log("Accesso alla Casa negato:", detail)
                    return
            except Exception as exc:  # rete assente: si riparte dalla copia locale
                self.error = "Casa non raggiungibile: %s" % exc
        if payload is None:
            payload = load_json(CACHE_PATH)
            source = "copia locale" if payload else None
        if payload is None:
            payload = {}
        self.apply(payload, source)

    def apply(self, payload, source):
        def parse(value, default):
            if isinstance(value, str):
                try:
                    return json.loads(value) if value else default
                except ValueError:
                    return default
            return value if value is not None else default

        urls = [self.config.get("haURL"), payload.get("localURL"), payload.get("remoteURL")]
        urls += self.config.get("haFallbackURLs", [])
        seen, clean = set(), []
        for url in urls:
            url = (url or "").strip().rstrip("/")
            if url and url not in seen:
                seen.add(url)
                clean.append(url)
        entities = parse(payload.get("entities"), [])
        layout_file = load_json(os.path.join(DATA, "layout.json"))
        if not entities and layout_file:
            payload = dict(layout_file, **{k: v for k, v in payload.items() if v})
            entities = parse(payload.get("entities"), [])
        # Dispositivi aggiunti qui sul server (`aggiunte.json`): l'elenco vero
        # sta nell'app sul telefono, ma un dispositivo nuovo su Home Assistant
        # puo' comparire nella versione web prima che l'app lo importi.
        extras = {item.get("id"): item for item in (load_json(EXTRAS_PATH, []) or [])}
        known = {item.get("id") for item in entities}
        # Se l'app lo ha gia' importato vale la sua scheda; l'aggiunta locale
        # riempie solo cio' che li' manca ancora (la stanza, per esempio).
        entities = [dict(extras[item.get("id")], **{k: v for k, v in item.items() if v is not None})
                    if item.get("id") in extras else item for item in entities]
        entities += [item for item in extras.values() if item.get("id") not in known]
        cards, order = {}, []
        for item in entities:
            entity_id = item.get("id")
            if not entity_id:
                continue
            attrs = item.get("attributes") or {}
            cards[entity_id] = {
                "id": entity_id,
                "name": item.get("customName") or item.get("friendlyName") or attrs.get("friendly_name") or entity_id,
                "customNamed": bool(item.get("customName")),
                "roomId": item.get("roomId"),
                "favorite": bool(item.get("isFavorite")),
                "pinned": bool(item.get("housePinned")),
                "security": bool(item.get("isWatchedBySecurity")),
                "controlAs": item.get("controlAs"),
                "pulseSeconds": item.get("pulseSeconds"),
                "buttonSymbol": item.get("buttonSymbol"),
                "icon": item.get("customIcon"),
            }
            order.append(entity_id)
        with self.lock:
            self.urls = clean
            self.token = self.config.get("haToken") or payload.get("token") or ""
            self.entities, self.order = cards, order
            self.rooms = sorted(parse(payload.get("rooms"), []), key=lambda r: r.get("order", 0))
            self.loads = parse(payload.get("loads"), [])
            self.load_settings = parse(payload.get("loadSettings"), {})
            self.loaded_at = time.time()
            self.source = source or "nessuna"
        log("Layout da %s: %d dispositivi, %d stanze, %d carichi" %
            (self.source, len(cards), len(self.rooms), len(self.loads)))

    def keep_fresh(self):
        while True:
            time.sleep(LAYOUT_REFRESH_SECONDS)
            try:
                self.refresh()
            except Exception as exc:
                log("Aggiornamento del layout fallito:", exc)


class HomeAssistant:
    """Client REST con ripiego fra gli indirizzi (locale, poi Tailscale)."""

    def __init__(self, home):
        self.home = home
        self.last_good = None
        self.states_lock = threading.Lock()
        self.states_at = 0.0
        self.states = []
        self.states_error = None

    def call(self, path, method="GET", body=None, timeout=10):
        with self.home.lock:
            urls, token = list(self.home.urls), self.home.token
        if not urls or not token:
            raise RuntimeError("Home Assistant non configurato")
        if self.last_good in urls:
            urls.remove(self.last_good)
            urls.insert(0, self.last_good)
        last_error = None
        for base in urls:
            try:
                result = http_json(base + path, method, body,
                                   {"Authorization": "Bearer " + token}, timeout)
                self.last_good = base
                return result
            except urllib.error.HTTPError as exc:
                # Un 401/404 non cambia provando un altro indirizzo.
                raise RuntimeError("Home Assistant ha risposto %s" % exc.code)
            except Exception as exc:
                last_error = exc
        raise RuntimeError("Home Assistant non raggiungibile (%s)" % last_error)

    def all_states(self):
        with self.states_lock:
            if time.time() - self.states_at < STATES_TTL_SECONDS and self.states:
                return self.states
            try:
                self.states = self.call("/api/states")
                self.states_error = None
            except Exception as exc:
                self.states_error = str(exc)
                if not self.states:
                    raise
            self.states_at = time.time()
            return self.states

    def forget_states(self):
        with self.states_lock:
            self.states_at = 0.0


def numeric(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def power_watts(state):
    """Potenza in Watt, qualunque sia l'unita' del sensore (kW -> W)."""
    value = numeric(state.get("state"))
    if value is None:
        return None
    unit = str((state.get("attributes") or {}).get("unit_of_measurement") or "").lower()
    return value * 1000.0 if unit == "kw" else value


def presumed_running(readings, start, running, watts, now, max_minutes=90):
    """Dice se un carico sta assorbendo `watts` guardando solo il contatore
    generale: serve quando la presa non aggiorna la sua misura (le prese Tuya
    Zigbee parlano solo ogni tanto e restano ferme a 0 o all'ultimo valore).
    Si seguono i gradini del contatore da `start`: uno in salita grande quanto
    il carico lo accende, uno in discesa lo spegne.
    Restituisce l'istante da cui lo si ritiene in funzione, oppure None."""
    # Qualche lettura prima di `start` serve da confronto: chi riparte appena
    # torna la corrente fa il gradino subito.
    points = [(when, value) for when, value in readings if when >= start - 180]
    since = start if running else None
    index = 2
    while index + 2 < len(points):
        when = points[index][0]
        before, after = [points[index - 2][1], points[index - 1][1]], [points[index + 1][1], points[index + 2][1]]
        if when < start - 20:
            index += 1
            continue
        if since is None:
            rise = min(after) - max(before)
            if 0.65 * watts <= rise <= 1.35 * watts:
                since = when
                index += 3
                continue
        elif max(after) - min(before) <= -0.65 * watts:
            since = None
            index += 3
            continue
        index += 1
    if since is None or not points:
        return None
    if points[-1][1] < 0.65 * watts or now - since > max_minutes * 60:
        return None
    return since


def parse_time(stamp):
    try:
        return datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def median(values):
    ordered = sorted(values)
    half = len(ordered) // 2
    return ordered[half] if len(ordered) % 2 else (ordered[half - 1] + ordered[half]) / 2.0


def collapse_repeats(samples):
    """Toglie da una serie (istante, valore) le sparizioni dalla rete e i
    valori ripetuti al rientro: resta solo quando il valore e' cambiato."""
    kept = []
    for when, value in samples:
        if value is None or (kept and kept[-1][1] == value):
            continue
        kept.append((when, value))
    return kept


class LoadCycles:
    """Cicli di lavoro degli elettrodomestici dietro una presa che misura.

    Lavastoviglie, lavatrice e asciugatrice non hanno "un" consumo: scaldano a
    2 kW per dieci minuti, poi girano a poche decine di Watt, poi riscaldano.
    Il numero che conta e' la media sull'intero ciclo, dall'avvio alla fine.
    Un ciclo e' l'insieme delle fasi di lavoro separate da pause brevi: in una
    giornata una macchina parte una volta, a volte due, quindi due fasi a meno
    di cento minuti l'una dall'altra sono lo stesso lavaggio.

    Le fasi si leggono dalla presa; quando la presa tace dopo un valore alto si
    segue il contatore generale (`presumed_running`), come dal vivo."""

    DAYS = 7
    GAP_SECONDS = 100 * 60       # pausa massima fra due fasi dello stesso ciclo
    STEP_SECONDS = 60
    INTERVAL_SECONDS = 1800
    MIN_KWH = 0.1                # sotto, non e' un ciclo (uno sportello aperto, una prova)

    def __init__(self, app):
        self.app = app
        self.result = {}          # id del carico -> riepilogo
        self.last_error = None

    def run(self):
        time.sleep(20)
        while True:
            try:
                self.refresh()
                self.last_error = None
            except Exception as exc:
                if str(exc) != self.last_error:
                    log("Cicli dei carichi:", exc)
                self.last_error = str(exc)
            time.sleep(self.INTERVAL_SECONDS)

    def refresh(self):
        states = self.app.ha.all_states()
        meter = self.app.meter_id(states)
        loads = self.app.measured_plugs()
        if not meter or not loads:
            return
        by_id = {state["entity_id"]: state for state in states}
        ids = [meter]
        for load in loads:
            ids += [load["powerEntityId"], load.get("switchEntityId")]
        now = time.time()
        history = {entity_id: [] for entity_id in ids}
        for day in range(self.DAYS, 0, -1):          # un giorno per richiesta
            chunk = self.app.learner.fetch(ids, now - day * 86400, now - (day - 1) * 86400)
            for entity_id in ids:
                history[entity_id] += chunk.get(entity_id, [])
        meter_scale = self.app.meter_scale(meter)
        readings = []
        for sample in history[meter]:
            value, when = numeric(sample.get("state")), parse_time(sample.get("last_changed"))
            if value is not None and when is not None:
                readings.append((when, value * meter_scale))
        result = {}
        for load in loads:
            unit = str((by_id.get(load["powerEntityId"], {}).get("attributes") or {}).get("unit_of_measurement") or "").lower()
            scale = 1000.0 if unit == "kw" else 1.0
            sensor = [(parse_time(x.get("last_changed")) or 0, (numeric(x.get("state")) or 0.0) * scale if numeric(x.get("state")) is not None else None)
                      for x in history[load["powerEntityId"]]]
            sensor = collapse_repeats(sensor)
            # Una presa che sparisce dalla rete non e' una presa spenta.
            switch = collapse_repeats([(parse_time(x.get("last_changed")) or 0, x.get("state") if x.get("state") in ("on", "off") else None)
                                       for x in history[load.get("switchEntityId")]])
            cycles = self.cycles(sensor, switch, readings, load.get("activeAboveW") or 80, now - self.DAYS * 86400, now)
            done = [cycle for cycle in cycles if not cycle["open"]]
            summary = {"cycles": cycles[-20:], "count": len(done)}
            if done:
                summary.update({"avgW": round(median([c["avgW"] for c in done])),
                                "minutes": round(median([c["minutes"] for c in done])),
                                "kWh": round(median([c["kWh"] for c in done]), 2)})
            result[load.get("id")] = summary
        self.result = result

    def cycles(self, sensor, switch, readings, threshold, start, end):
        times = [when for when, _ in readings]
        sensor_at = switch_at = 0
        phases, energy_steps = [], []       # fasi attive; (istante, Watt, presa accesa)
        current = None
        last_active = 0
        when = start
        while when <= end:
            while sensor_at + 1 < len(sensor) and sensor[sensor_at + 1][0] <= when:
                sensor_at += 1
            while switch_at + 1 < len(switch) and switch[switch_at + 1][0] <= when:
                switch_at += 1
            powered = bool(switch) and switch[switch_at][0] <= when and switch[switch_at][1] == "on"
            value = sensor[sensor_at][1] if sensor and sensor[sensor_at][0] <= when else None
            active, watts = False, 0.0
            if powered and value is not None:
                age = when - sensor[sensor_at][0]
                if value >= threshold:
                    if age <= STALE_MEASURE_SECONDS:
                        active = True
                    # Tre ore dall'ultima lettura o dall'ultima fase vista: un
                    # lavaggio lungo non si perde a meta'.
                    elif value >= 300 and when - max(sensor[sensor_at][0], last_active) <= App.PRESUME_SECONDS:
                        low = bisect.bisect_left(times, when - App.PRESUME_SECONDS - 600)
                        high = bisect.bisect_right(times, when)
                        powered_at = switch[switch_at][0]
                        active = presumed_running(readings[low:high], max(sensor[sensor_at][0], powered_at),
                                                  powered_at <= sensor[sensor_at][0], value, when) is not None
                    watts = value if active else 0.0
                else:
                    watts = value       # una lettura bassa resta valida finche' non cambia
            energy_steps.append((when, watts, powered))
            if active:
                last_active = when
                if current is None:
                    current = [when, when]
                current[1] = when
            elif current is not None:
                phases.append(current)
                current = None
            when += self.STEP_SECONDS
        if current is not None:
            phases.append(current)

        def off_seconds(first, last):
            return sum(self.STEP_SECONDS for at, _, powered in energy_steps if first <= at < last and not powered)

        groups = []
        for phase in phases:
            if groups and phase[0] - groups[-1][1] - off_seconds(groups[-1][1], phase[0]) <= self.GAP_SECONDS:
                groups[-1][1] = phase[1]
            else:
                groups.append(list(phase))
        cycles = []
        for first, last in groups:
            last += self.STEP_SECONDS
            working = (last - first) - off_seconds(first, last)
            kwh = sum(watts for at, watts, powered in energy_steps if first <= at < last and powered) * self.STEP_SECONDS / 3600000.0
            if kwh < self.MIN_KWH or working <= 0:
                continue
            cycles.append({"start": round(first), "end": round(last), "minutes": round(working / 60),
                           "kWh": round(kwh, 2), "avgW": round(kwh * 3600000.0 / working),
                           "open": end - last < self.GAP_SECONDS})
        return cycles


class ConsumptionLearner:
    """Impara quanto consuma cio' che sta dietro a un interruttore.

    Un interruttore smart non misura niente, ma il contatore generale si':
    quando l'interruttore scatta, il salto del contatore fra la lettura di
    prima e quella di dopo e' il consumo di quel dispositivo. Una misura sola
    vale poco (in casa c'e' sempre qualcos'altro che parte o si ferma), percio'
    se ne raccoglie una a ogni accensione e a ogni spegnimento e si tiene la
    mediana: piu' passa il tempo, piu' il numero e' preciso.

    Si lavora sullo storico di Home Assistant invece che sulle letture dal
    vivo: gli orari sono quelli veri dello scatto, un riavvio non perde niente
    e al primo avvio si recuperano subito i giorni gia' registrati.
    """

    INTERVAL_SECONDS = 60
    SETTLE_SECONDS = 75        # letture da aspettare dopo lo scatto
    WINDOW_SECONDS = 70        # quanto lontano si cercano le letture
    TOGETHER_SECONDS = 4       # scatti cosi' vicini sono lo stesso gesto
    QUIET_SECONDS = 40         # nessun altro scatto in questo intorno
    KEEP_SAMPLES = 40
    FIRST_LOOK_DAYS = 9
    MIN_WATTS = 4.0            # sotto, il contatore non distingue dal rumore
    TRUST_ALONE_WATTS = 60.0   # con meno di tre misure si crede solo ai salti netti
    DOMAINS = ("switch", "light", "fan")

    def __init__(self, app):
        self.app = app
        self.lock = threading.Lock()
        saved = load_json(LEARNED_PATH, {}) or {}
        self.samples = saved.get("samples", {})      # id -> [{t, w, on, with}]
        self.until = float(saved.get("until", 0))    # storico gia' esaminato fin qui
        self.meter = saved.get("meter")
        self.last_error = None

    # -- cosa si misura ------------------------------------------------------

    def tracked(self):
        """Interruttori veri: non i pulsanti a impulso, non le prese che hanno
        gia' il loro misuratore (li' il consumo si legge, non si stima)."""
        with self.app.home.lock:
            cards = dict(self.app.home.entities)
            measured = {load.get("switchEntityId") for load in self.app.home.loads if load.get("powerEntityId")}
        # Una presa con misura e' due entita' (`switch.x_presa`, `sensor.x_potenza`):
        # si riconoscono dalla radice del nome, come fa l'app.
        stems = [re.sub(r"_(potenza|power)$", "", sensor.split(".", 1)[1]) for sensor in cards
                 if re.search(r"^sensor\..+_(potenza|power)$", sensor)]
        return [entity_id for entity_id, card in cards.items()
                if entity_id.split(".", 1)[0] in self.DOMAINS
                and card.get("controlAs") != "button" and not card.get("pulseSeconds")
                and entity_id not in measured
                and not any(entity_id.split(".", 1)[1].startswith(stem) for stem in stems)]

    # -- apprendimento -------------------------------------------------------

    def run(self):
        time.sleep(5)
        while True:
            try:
                self.learn()
                self.last_error = None
            except Exception as exc:
                if str(exc) != self.last_error:
                    log("Stima dei consumi:", exc)
                self.last_error = str(exc)
            time.sleep(self.INTERVAL_SECONDS)

    def learn(self):
        meter = self.app.meter_id(self.app.ha.all_states())
        ids = self.tracked()
        if not meter or not ids:
            return
        if meter != self.meter:
            # Contatore cambiato: le misure di prima erano prese su un altro.
            self.samples, self.until, self.meter = {}, 0.0, meter
        now = time.time()
        horizon = now - self.SETTLE_SECONDS
        start = max(self.until, now - self.FIRST_LOOK_DAYS * 86400)
        added = 0
        # Un giorno per volta: il contatore manda una lettura ogni 15 secondi.
        while start < horizon:
            end = min(start + 86400, horizon)
            added += self.learn_span(meter, ids, start, end)
            start = end
            with self.lock:
                self.until = end
            self.save()
        if added:
            log("Stima dei consumi: %d nuove misure, %d dispositivi con una stima" % (added, len(self.estimates())))

    def fetch(self, ids, start, end):
        stamp = lambda t: urllib.parse.quote(datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+00:00"))
        path = ("/api/history/period/%s?end_time=%s&filter_entity_id=%s&minimal_response&no_attributes"
                "&significant_changes_only=0" % (stamp(start), stamp(end), urllib.parse.quote(",".join(ids))))
        result = {}
        for series in self.app.ha.call(path, timeout=120) or []:
            if series and series[0].get("entity_id"):
                result[series[0]["entity_id"]] = series
        return result

    def learn_span(self, meter, ids, start, end):
        margin = self.WINDOW_SECONDS + 5
        history = self.fetch([meter] + ids, start - margin, end + margin)
        scale = self.app.meter_scale(meter)
        readings = []
        for sample in history.get(meter, []):
            value, when = numeric(sample.get("state")), parse_time(sample.get("last_changed"))
            if value is not None and when is not None:
                readings.append((when, value * scale))
        if len(readings) < 4:
            return 0
        events = []
        for entity_id in ids:
            previous = None
            for sample in history.get(entity_id, []):
                state, when = sample.get("state"), parse_time(sample.get("last_changed"))
                # Solo acceso <-> spento: un ritorno da "non disponibile" non
                # dice quando il dispositivo ha cambiato davvero.
                if when is not None and previous in ("on", "off") and state in ("on", "off") and state != previous:
                    events.append((when, entity_id, state == "on"))
                previous = state
        events.sort()
        added, index = 0, 0
        while index < len(events):
            group = [events[index]]
            while index + len(group) < len(events) and events[index + len(group)][0] - group[0][0] <= self.TOGETHER_SECONDS:
                group.append(events[index + len(group)])
            first, last = group[0][0], group[-1][0]
            before_event = events[index - 1][0] if index else None
            index += len(group)
            after_event = events[index][0] if index < len(events) else None
            if not (start <= first < end):
                continue
            # Tutti nello stesso verso, e nessun altro scatto nei dintorni:
            # altrimenti il salto del contatore non e' di uno solo.
            if len({on for _, _, on in group}) != 1:
                continue
            if (before_event is not None and first - before_event < self.QUIET_SECONDS) or \
               (after_event is not None and after_event - last < self.QUIET_SECONDS):
                continue
            delta = self.jump(readings, first, last)
            if delta is None:
                continue
            turned_on = group[0][2]
            watts = round(delta if turned_on else -delta, 1)
            members = sorted({entity_id for _, entity_id, _ in group})
            for entity_id in members:
                if self.add(entity_id, {"t": round(first), "w": watts, "on": turned_on,
                                        "with": [other for other in members if other != entity_id]}):
                    added += 1
        return added

    def jump(self, readings, first, last):
        """Differenza fra il contatore dopo e prima dello scatto, o None se in
        quel momento la casa non era abbastanza ferma per fidarsi."""
        before = [value for when, value in readings if first - self.WINDOW_SECONDS <= when < first - 1][-3:]
        after = [value for when, value in readings if last + 3 <= when <= last + self.WINDOW_SECONDS][:3]
        if len(before) < 2 or len(after) < 2:
            return None
        delta = median(after) - median(before)
        allowed = max(45.0, abs(delta) * 0.4)
        if max(before) - min(before) > allowed or max(after) - min(after) > allowed:
            return None
        return delta

    def add(self, entity_id, sample):
        with self.lock:
            series = self.samples.setdefault(entity_id, [])
            if any(item["t"] == sample["t"] for item in series):
                return False
            series.append(sample)
            series.sort(key=lambda item: item["t"])
            del series[:-self.KEEP_SAMPLES]
        return True

    def save(self):
        with self.lock:
            value = {"meter": self.meter, "until": self.until, "samples": self.samples}
        save_json(LEARNED_PATH, value)

    # -- risultato -----------------------------------------------------------

    def estimates(self):
        """id -> {"w", "samples", "group"} per cio' che ha un consumo leggibile.
        `group` > 0: il valore e' la media di un gruppo di quell'ampiezza."""
        with self.lock:
            samples = {entity_id: list(series) for entity_id, series in self.samples.items()}
        tracked = set(self.tracked())
        result = {}
        for entity_id, series in samples.items():
            if entity_id not in tracked:
                continue
            # Appena c'e' una misura presa da solo vale quella. Finche' un
            # interruttore e' scattato soltanto insieme ad altri (una scena che
            # spegne nove luci), il salto del contatore e' di tutto il gruppo:
            # a ognuno se ne attribuisce la media, e la somma torna comunque.
            alone = [item for item in series if not item.get("with")]
            chosen = alone or series
            total = median([item["w"] for item in chosen])
            if total < self.MIN_WATTS:
                continue
            # Il contatore oscilla da solo di qualche decina di Watt: un salto
            # piccolo visto una volta sola, o che compare solo ogni tanto, e'
            # rumore e non il consumo di qualcosa.
            if len(chosen) < 3 and total < self.TRUST_ALONE_WATTS:
                continue
            if sum(1 for item in chosen if item["w"] >= self.MIN_WATTS) < 0.7 * len(chosen):
                continue
            watts = median([item["w"] / (1.0 + len(item.get("with", []))) for item in chosen])
            group = 0 if alone else int(median([len(item.get("with", [])) for item in chosen]))
            result[entity_id] = {"w": round(watts), "samples": len(chosen), "group": group}
        return result


class App:
    def __init__(self, config):
        self.config = config
        self.home = Home(config)
        self.ha = HomeAssistant(self.home)
        self.learner = ConsumptionLearner(self)
        self.cycles = LoadCycles(self)
        self.history_cache = {}
        self.presumed = {}
        self.report_cache = {}
        self.area_cache = None
        self.twin_models = {}
        self.last_presumed = {}
        self.secret = (config.get("pin") or "") + "|" + (config.get("requestId") or config.get("haToken") or "")
        self.failed_pins = {}

    # -- accesso ---------------------------------------------------------------

    def pin_required(self):
        return bool(self.config.get("pin"))

    def session_value(self):
        return hmac.new(self.secret.encode(), b"hometwin-web-session", hashlib.sha256).hexdigest()

    def check_pin(self, client, pin):
        now = time.time()
        attempts = [t for t in self.failed_pins.get(client, []) if now - t < 300]
        if len(attempts) >= 8:
            self.failed_pins[client] = attempts
            return None
        if hmac.compare_digest(str(pin), str(self.config.get("pin"))):
            self.failed_pins.pop(client, None)
            return True
        attempts.append(now)
        self.failed_pins[client] = attempts
        return False

    # -- dati --------------------------------------------------------------------

    def meter_id(self, states):
        chosen = self.config.get("meter")
        if chosen:
            return chosen
        best = None
        for state in states:
            entity_id = state["entity_id"]
            if not entity_id.startswith("sensor.") or entity_id not in self.home.entities:
                continue
            attrs = state.get("attributes") or {}
            if attrs.get("device_class") != "power":
                continue
            text = (entity_id + " " + str(attrs.get("friendly_name", ""))).lower()
            if any(word in text for word in ("contatore", "generale", "main", "totale", "casa")):
                if best is None or "contatore" in text:
                    best = entity_id
        return best

    def meter_scale(self, meter):
        for state in self.ha.all_states():
            if state["entity_id"] == meter:
                unit = str((state.get("attributes") or {}).get("unit_of_measurement") or "")
                return 1000.0 if unit.lower() == "kw" else 1.0
        return 1.0

    def power_sensors(self, states, meter):
        """Sensori di potenza seguiti, senza il contatore generale e senza la
        produzione del fotovoltaico (che non e' un consumo)."""
        found = []
        for state in states:
            entity_id = state["entity_id"]
            if not entity_id.startswith("sensor.") or entity_id == meter or entity_id not in self.home.entities:
                continue
            attrs = state.get("attributes") or {}
            unit = str(attrs.get("unit_of_measurement") or "").lower()
            if attrs.get("device_class") != "power" and unit not in ("w", "kw"):
                continue
            text = (entity_id + " " + str(attrs.get("friendly_name", ""))).lower()
            if any(word in text for word in SOLAR_WORDS):
                continue
            found.append(state)
        return found

    PRESUME_SECONDS = 3 * 3600

    def meter_recent(self, meter, hours=3.2):
        """Letture grezze del contatore delle ultime ore, in Watt."""
        cached = self.history_cache.get(("recent", meter))
        if cached and time.time() - cached[0] < 30:
            return cached[1]
        now = time.time()
        try:
            series = self.learner.fetch([meter], now - hours * 3600, now).get(meter, [])
        except Exception:
            return cached[1] if cached else []
        scale = self.meter_scale(meter)
        readings = []
        for sample in series:
            value, when = numeric(sample.get("state")), parse_time(sample.get("last_changed"))
            if value is not None and when is not None:
                readings.append((when, value * scale))
        self.history_cache[("recent", meter)] = (now, readings)
        return readings

    def area_rooms(self, cards, rooms):
        """Stanza per i dispositivi che nell'elenco dell'app non ne hanno una:
        vale l'area assegnata su Home Assistant, se corrisponde a una stanza.
        Una sola domanda a Home Assistant ogni cinque minuti."""
        missing = sorted(entity_id for entity_id, card in cards.items() if not card.get("roomId"))
        by_area = {room.get("haAreaId"): room.get("id") for room in rooms if room.get("haAreaId")}
        if not missing or not by_area:
            return {}
        key = (tuple(missing), tuple(sorted(by_area)))
        if self.area_cache and self.area_cache[0] == key and time.time() - self.area_cache[1] < 300:
            return self.area_cache[2]
        template = ("{% set ns = namespace(d={}) %}{% for e in " + json.dumps(missing)
                    + " %}{% set ns.d = dict(ns.d, **{e: area_id(e) or ''}) %}{% endfor %}{{ ns.d | tojson }}")
        try:
            areas = self.ha.call("/api/template", "POST", {"template": template}, timeout=20)
        except Exception:
            return self.area_cache[2] if self.area_cache else {}
        found = {entity_id: by_area[area] for entity_id, area in (areas if isinstance(areas, dict) else {}).items() if area in by_area}
        self.area_cache = (key, time.time(), found)
        return found

    def measured_plugs(self):
        """Tutto cio' che sta dietro una presa che misura: i carichi protetti
        dichiarati nell'app, piu' le altre prese con il loro sensore di potenza
        (`switch.x_presa` + `sensor.x_potenza`, stessa radice del nome). Cosi'
        una presa spostata su un altro elettrodomestico viene seguita subito,
        anche prima che l'app la metta fra i carichi."""
        with self.home.lock:
            cards = dict(self.home.entities)
            plugs = [dict(load) for load in self.home.loads if load.get("powerEntityId")]
        taken = {load.get("switchEntityId") for load in plugs} | {load.get("powerEntityId") for load in plugs}
        live = {state["entity_id"]: state for state in self.ha.all_states()}
        for sensor_id in cards:
            match = re.search(r"^sensor\.(.+)_(potenza|power)$", sensor_id)
            if not match or sensor_id in taken:
                continue
            for switch_id, card in cards.items():
                if (switch_id.split(".", 1)[0] == "switch" and switch_id not in taken
                        and switch_id.split(".", 1)[1].startswith(match.group(1))
                        and card.get("controlAs") != "button" and not card.get("pulseSeconds")):
                    name = card["name"]
                    if not card.get("customNamed"):
                        name = str(((live.get(switch_id) or {}).get("attributes") or {}).get("friendly_name") or name)
                    name = re.sub(r"\s+(presa|socket( \d+)?|switch( \d+)?)$", "", name, flags=re.I)
                    plugs.append({"id": "plug:" + switch_id, "name": name, "switchEntityId": switch_id,
                                  "powerEntityId": sensor_id, "detected": True})
                    taken |= {switch_id, sensor_id}
                    break
        return plugs

    def reported_at(self, state):
        """Da quando il sensore dice il valore che dice adesso. Non basta il
        `last_updated` di Home Assistant: una presa che esce dalla rete e
        rientra ripete l'ultimo valore, e sembra una lettura appena arrivata.
        Per i valori alti si guarda lo storico, saltando quelle sparizioni."""
        updated = parse_time(state.get("last_updated")) or 0
        watts = power_watts(state)
        if watts is None or watts < ConsumptionLearner.MIN_WATTS:
            return updated
        key = (state.get("state"), state.get("last_updated"))
        cached = self.report_cache.get(state["entity_id"])
        if cached and cached[0] == key:
            return cached[1]
        now = time.time()
        try:
            series = self.learner.fetch([state["entity_id"]], now - self.PRESUME_SECONDS - 3600, now).get(state["entity_id"], [])
        except Exception:
            return updated
        first, value = None, None
        for sample in series:
            sample_value = numeric(sample.get("state"))
            if sample_value is None:
                continue
            if sample_value != value:
                value, first = sample_value, parse_time(sample.get("last_changed"))
        first = first if first is not None else updated
        self.report_cache[state["entity_id"]] = (key, first)
        return first

    def presumed_loads(self, states, meter, total):
        """Carichi la cui presa ha letto un consumo alto e poi ha taciuto: le
        prese Tuya parlano solo quando il valore cambia (e a volte nemmeno),
        quindi dieci minuti di silenzio non dicono se il carico lavora ancora.
        Lo si deduce dal contatore generale, per tre ore dall'ultima lettura:
        oltre, un gradino uguale puo' essere di chiunque. {id del carico: Watt}."""
        if not meter or total is None:
            return {}
        by_id = {state["entity_id"]: state for state in states}
        now = time.time()
        found = {}
        for load in self.measured_plugs():
            sensor = by_id.get(load.get("powerEntityId") or "")
            switch = by_id.get(load.get("switchEntityId") or "")
            if not sensor or not switch or switch.get("state") != "on":
                continue
            watts = power_watts(sensor)
            if watts is None or watts < max(load.get("activeAboveW") or 80, 300):
                continue          # un gradino piccolo si confonde col resto della casa
            updated = self.reported_at(sensor)
            # Tre ore dall'ultima lettura o dall'ultima volta che lo si e'
            # visto lavorare: un lavaggio lungo non si perde a meta'.
            age = now - max(updated, self.last_presumed.get(load.get("id"), 0))
            if now - updated <= STALE_MEASURE_SECONDS or age > self.PRESUME_SECONDS:
                continue          # misura fresca (vale quella) o troppo vecchia
            # Se la presa e' stata riaccesa dopo l'ultima lettura, il carico
            # riparte da fermo: lo riaccende solo un gradino del contatore.
            powered = parse_time(switch.get("last_changed")) or 0
            if presumed_running(self.meter_recent(meter), max(updated, powered), powered <= updated, watts, now) is not None:
                found[load.get("id")] = round(watts)
                self.last_presumed[load.get("id")] = now
        return found

    def identified(self, states, cards, meter, total):
        """Quanta parte del consumo di adesso ha un nome: cio' che una presa
        misura davvero, piu' gli interruttori accesi di cui si e' imparato
        il consumo. Il resto e' ancora da identificare."""
        by_id = {state["entity_id"]: state for state in states}
        estimates = self.learner.estimates()
        items = []
        now = time.time()
        for state in self.power_sensors(states, meter):
            watts = power_watts(state)
            # Una misura vecchia non dice cosa succede adesso (le prese Tuya
            # parlano solo quando il valore cambia), e una presa non puo'
            # assorbire piu' di tutta la casa.
            if watts is None or watts < ConsumptionLearner.MIN_WATTS or now - self.reported_at(state) > STALE_MEASURE_SECONDS:
                continue
            if total is not None and watts > total * 1.1 + 100:
                continue
            name = cards[state["entity_id"]]["name"]
            if not cards[state["entity_id"]].get("customNamed"):
                name = str((state.get("attributes") or {}).get("friendly_name") or name)
            name = re.sub(r"\s+(potenza|power)$", "", name, flags=re.I)
            items.append({"id": state["entity_id"], "name": name, "w": round(watts), "source": "misura"})
        for entity_id in estimates:
            if (by_id.get(entity_id) or {}).get("state") != "on":
                continue
            items.append({"id": entity_id, "name": cards[entity_id]["name"],
                          "w": estimates[entity_id]["w"],
                          "source": "stima", "samples": estimates[entity_id]["samples"],
                          "shared": estimates[entity_id]["group"]})
        # Carichi dedotti dal contatore: solo se ci stanno nel consumo totale
        # insieme a tutto cio' che e' gia' misurato o stimato.
        presumed = {}
        loads_by_id = {load.get("id"): load for load in self.measured_plugs()}
        for load_id, watts in self.presumed_loads(states, meter, total).items():
            if sum(item["w"] for item in items) + watts > total * 1.1 + 100:
                continue
            presumed[load_id] = watts
            items.append({"id": loads_by_id[load_id].get("powerEntityId"), "name": loads_by_id[load_id].get("name"),
                          "w": watts, "source": "contatore"})
        self.presumed = presumed
        items.sort(key=lambda item: -item["w"])
        known = sum(item["w"] for item in items)
        if total is not None:
            known = min(known, max(total, 0))
        return {"items": items, "knownW": round(known),
                "unknownW": round(max(total - known, 0)) if total is not None else None,
                "learned": len(estimates), "watching": len(self.learner.tracked())}, estimates

    def protection_ids(self):
        """Flag e automazioni che HomeTwin ha creato su HA per i carichi."""
        ids = {}
        for load in self.home.loads:
            short = str(load.get("id", "")).replace("-", "").lower()[:12]
            if short:
                ids[load.get("id")] = "input_boolean.hometwin_staccato_" + short
        return ids

    def snapshot(self):
        states = self.ha.all_states()
        with self.home.lock:
            cards = dict(self.home.entities)
            order = list(self.home.order)
            rooms = list(self.home.rooms)
            loads = list(self.home.loads)
            settings = dict(self.home.load_settings)
        by_id = {state["entity_id"]: state for state in states}
        meter = self.meter_id(states)
        flags = self.protection_ids()

        meter_state = by_id.get(meter or "")
        total = power_watts(meter_state) if meter_state else None
        identified, estimates = self.identified(states, cards, meter, total)

        plugs = {load.get("switchEntityId"): load for load in self.measured_plugs()}
        area_rooms = self.area_rooms(cards, rooms)
        entities = []
        for entity_id in order:
            card = dict(cards[entity_id])
            if not card.get("roomId") and entity_id in area_rooms:
                card["roomId"] = area_rooms[entity_id]
            estimate = estimates.get(entity_id)
            if estimate:
                card.update({"estW": estimate["w"], "estSamples": estimate["samples"],
                             "estShared": estimate["group"]})
            state = by_id.get(entity_id)
            plug = plugs.get(entity_id)
            cycle = self.cycles.result.get(plug.get("id")) if plug else None
            if cycle and cycle.get("avgW"):
                card.update({"estW": cycle["avgW"], "estSamples": cycle["count"], "estCycle": True})
            if plug and state is not None and state.get("state") in ("on", "off"):
                # Il tasto di una presa che misura porta il consumo di adesso,
                # lo stesso numero della sua lettura. Un valore basso resta
                # valido finche' non cambia (queste prese parlano solo quando
                # cambia); uno alto deve essere fresco e stare nel totale.
                sensor = by_id.get(plug.get("powerEntityId") or "")
                watts = power_watts(sensor) if sensor else None
                if plug.get("id") in self.presumed:
                    card.update({"nowW": self.presumed[plug.get("id")], "nowPresumed": True})
                elif watts is not None and (
                        watts < 300 or (state.get("state") == "on"
                                        and time.time() - self.reported_at(sensor) <= STALE_MEASURE_SECONDS
                                        and (total is None or watts <= total * 1.1 + 100))):
                    card.update({"nowW": round(watts)})
            if state is None:
                card.update({"state": "unavailable", "attributes": {}, "missing": True})
            else:
                # Senza un nome scelto nell'app vale quello di adesso su Home
                # Assistant: un dispositivo rinominato si vede subito.
                live_name = (state.get("attributes") or {}).get("friendly_name")
                if live_name and not card.get("customNamed"):
                    card["name"] = str(live_name)
                card.update({"state": state.get("state"), "attributes": state.get("attributes") or {},
                             "updated": state.get("last_updated"), "changed": state.get("last_changed")})
            entities.append(card)

        load_views = []
        declared = {load.get("switchEntityId") for load in loads}
        detected = [plug for plug in self.measured_plugs() if plug.get("detected") and plug.get("switchEntityId") not in declared]
        for load in loads + detected:
            switch = by_id.get(load.get("switchEntityId"), {})
            sensor = by_id.get(load.get("powerEntityId") or "", {})
            flag = by_id.get(flags.get(load.get("id"), ""), {})
            load_views.append({
                "id": load.get("id"), "name": load.get("name"),
                "switchEntityId": load.get("switchEntityId"), "powerEntityId": load.get("powerEntityId"),
                "switchState": switch.get("state", "unavailable"),
                "powerW": power_watts(sensor) if sensor else None,
                "powerUpdated": datetime.fromtimestamp(self.reported_at(sensor), timezone.utc).isoformat() if sensor else None,
                "presumedW": self.presumed.get(load.get("id")),
                "cycle": {key: value for key, value in (self.cycles.result.get(load.get("id")) or {}).items() if key != "cycles"} or None,
                "shed": flag.get("state") == "on", "shedSince": flag.get("last_changed") if flag.get("state") == "on" else None,
                "averagePowerW": load.get("averagePowerW"), "typicalCycleMinutes": load.get("typicalCycleMinutes"),
                "typicalCycleKWh": load.get("typicalCycleKWh"),
                "runningAboveW": load.get("activeAboveW") or 80,
                "autoRestore": load.get("autoRestore", True),
                # Presa con misura trovata dal server, non (ancora) fra i
                # carichi protetti dell'app.
                "detected": bool(load.get("detected")),
            })

        automations = []
        for state in states:
            entity_id = state["entity_id"]
            if entity_id.startswith("automation.hometwin_"):
                attrs = state.get("attributes") or {}
                automations.append({"id": entity_id, "name": str(attrs.get("friendly_name", entity_id)).replace("HomeTwin: ", ""),
                                    "state": state.get("state"), "lastTriggered": attrs.get("last_triggered")})

        return {
            "time": datetime.now(timezone.utc).isoformat(),
            "homeName": self.config.get("homeName") or "Casa",
            # Nell'app sono preferenze del telefono (profilo e nome della casa).
            "userName": self.config.get("userName") or "",
            "homeLabel": self.config.get("homeLabel") or "Casa",
            "rooms": rooms,
            "entities": entities,
            "loads": load_views,
            "loadSettings": settings,
            "meter": {"id": meter, "name": (cards.get(meter or "") or {}).get("name"),
                      "powerW": total,
                      "updated": meter_state.get("last_updated") if meter_state else None},
            "identified": identified,
            "panel": self.panel(),
            "automations": sorted(automations, key=lambda a: a["name"]),
            "layoutSource": self.home.source, "layoutAt": self.home.loaded_at,
            "warning": self.ha.states_error or self.home.error,
        }

    def detail(self, entity_id, start, end):
        """Scheda di un tasto: gli scatti del periodo, la potenza se la presa
        la misura, e la stima imparata. `start`/`end` in secondi."""
        now = time.time()
        end = min(float(end or now), now)
        start = float(start or end - 3 * 86400)
        start = max(start, end - 8 * 86400)      # non piu' di otto giorni per richiesta
        sensor_id = None
        for load in self.measured_plugs():
            if load.get("switchEntityId") == entity_id and load.get("powerEntityId"):
                sensor_id = load.get("powerEntityId")
        states = {state["entity_id"]: state for state in self.ha.all_states()}
        if entity_id.startswith("sensor.") and str((states.get(entity_id, {}).get("attributes") or {}).get("unit_of_measurement") or "").lower() in ("w", "kw"):
            sensor_id = entity_id
        ids = [entity_id] + ([sensor_id] if sensor_id and sensor_id != entity_id else [])
        history = self.learner.fetch(ids, start, end)
        events, last = [], None
        if sensor_id != entity_id:
            for sample in history.get(entity_id, []):
                when, state = parse_time(sample.get("last_changed")), sample.get("state")
                if when is None or state == last:
                    continue
                events.append([round(max(when, start)), state])
                last = state
        power = None
        if sensor_id:
            unit = str((states.get(sensor_id, {}).get("attributes") or {}).get("unit_of_measurement") or "").lower()
            scale = 1000.0 if unit == "kw" else 1.0
            raw = collapse_repeats([(max(parse_time(sample.get("last_changed")) or start, start),
                                     numeric(sample.get("state"))) for sample in history.get(sensor_id, [])])
            points = []
            for index, (when, value) in enumerate(raw):
                points.append((when, value * scale))
                # Queste prese parlano solo quando il valore cambia: un valore
                # alto che resta fermo oltre dieci minuti non e' piu' credibile,
                # e la curva torna a zero invece di restarci appesa per ore.
                following = raw[index + 1][0] if index + 1 < len(raw) else end
                if value * scale >= 300 and following - when > STALE_MEASURE_SECONDS:
                    points.append((when + STALE_MEASURE_SECONDS, 0.0))
            target = 600
            if len(points) > target:
                bucket = (end - start) / target
                reduced, slot, best = [], None, None
                for when, value in points:
                    index = int((when - start) / bucket)
                    if index != slot:
                        if best is not None:
                            reduced.append(best)
                        slot, best = index, (when, value)
                    elif value > best[1]:
                        best = (best[0], value)
                if best is not None:
                    reduced.append(best)
                points = reduced
            power = [[round(when), round(value, 1)] for when, value in points]
        cycles = None
        for load in self.measured_plugs():
            if load.get("powerEntityId") and entity_id in (load.get("switchEntityId"), load.get("powerEntityId")):
                cycles = self.cycles.result.get(load.get("id"))
        estimate = self.learner.estimates().get(entity_id)
        return {"entity": entity_id, "cycles": cycles, "start": round(start), "end": round(end), "events": events, "power": power,
                "estW": estimate["w"] if estimate else None,
                "estSamples": estimate["samples"] if estimate else None,
                "estShared": estimate["group"] if estimate else None}

    def panel(self):
        return load_json(PANEL_PATH, {}) or {}

    def save_panel(self, mode, layout):
        """Disposizione dei riquadri della Casa: una per formato di schermo
        ("regular" iPad, "phone" telefono), uguale per tutti i browser."""
        if mode not in ("regular", "phone"):
            raise ValueError("Formato sconosciuto")
        saved = self.panel()
        if layout is None:
            saved.pop(mode, None)
        else:
            clean, seen = [], set()
            for item in list(layout)[:20]:
                panel_id = str((item or {}).get("id", ""))
                if panel_id not in PANEL_IDS or panel_id in seen:
                    continue
                seen.add(panel_id)
                height = item.get("h")
                clean.append({"id": panel_id, "w": max(3, min(12, int(item.get("w") or 12))),
                              "h": max(80, min(1400, int(height))) if height else None})
            saved[mode] = clean
        save_json(PANEL_PATH, saved)
        return {"ok": True, "panel": saved}

    def history(self, entity_id, hours):
        hours = max(1, min(int(hours), 168))
        cached = self.history_cache.get((entity_id, hours))
        if cached and time.time() - cached[0] < 50:
            return cached[1]
        result = self.history_fresh(entity_id, hours)
        self.history_cache[(entity_id, hours)] = (time.time(), result)
        return result

    def known_series(self, meter, times, start, end):
        """Per ogni istante del grafico, i Watt che hanno un nome."""
        states = self.ha.all_states()
        estimates = self.learner.estimates()
        sensors = [state["entity_id"] for state in self.power_sensors(states, meter)]
        scales = {state["entity_id"]: 1000.0 if str((state.get("attributes") or {}).get("unit_of_measurement") or "").lower() == "kw" else 1.0
                  for state in states if state["entity_id"] in sensors}
        ids = sensors + list(estimates)
        if not ids or not times:
            return None
        history = self.learner.fetch(ids, start, end)
        steps = {}
        for entity_id in ids:
            steps[entity_id] = [(parse_time(sample.get("last_changed")) or 0, sample.get("state"))
                                for sample in history.get(entity_id, [])]
        cursor = {entity_id: 0 for entity_id in ids}
        series = []
        for when in times:
            on_ids, measured = [], 0.0
            for entity_id in ids:
                track, at = steps[entity_id], cursor[entity_id]
                while at + 1 < len(track) and track[at + 1][0] <= when:
                    at += 1
                cursor[entity_id] = at
                if not track or track[at][0] > when:
                    continue
                if entity_id in estimates:
                    if track[at][1] == "on":
                        on_ids.append(entity_id)
                else:
                    value = numeric(track[at][1])
                    # Stessa regola del presente: una lettura ferma da piu' di
                    # dieci minuti non si conta.
                    if value is not None and when - track[at][0] <= STALE_MEASURE_SECONDS:
                        measured += value * scales.get(entity_id, 1.0)
            series.append(measured + sum(estimates[entity_id]["w"] for entity_id in on_ids))
        return series

    def history_fresh(self, entity_id, hours):
        now = datetime.now(timezone.utc)
        start = now - timedelta(hours=hours)
        # Senza `end_time` Home Assistant restituisce un solo giorno a partire
        # dall'inizio: per 48 ore o 7 giorni mancherebbe proprio la parte recente.
        path = "/api/history/period/%s?end_time=%s&filter_entity_id=%s&minimal_response&no_attributes&significant_changes_only=0" % (
            urllib.parse.quote(start.strftime("%Y-%m-%dT%H:%M:%S+00:00")),
            urllib.parse.quote(now.strftime("%Y-%m-%dT%H:%M:%S+00:00")), urllib.parse.quote(entity_id))
        raw = self.ha.call(path, timeout=30)
        series = raw[0] if raw else []
        unit = ""
        for state in self.ha.all_states():
            if state["entity_id"] == entity_id:
                unit = str((state.get("attributes") or {}).get("unit_of_measurement") or "")
        scale = 1000.0 if unit.lower() == "kw" else 1.0
        points = []
        for sample in series:
            value = numeric(sample.get("state"))
            stamp = sample.get("last_changed") or sample.get("last_updated")
            if value is None or not stamp:
                continue
            try:
                when = datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp()
            except ValueError:
                continue
            points.append((when, value * scale))
        # Una curva da browser non ha bisogno di migliaia di campioni: si tiene
        # il massimo di ogni intervallo, cosi' i picchi (quelli che fanno
        # saltare il contatore) restano visibili.
        target = 480
        if len(points) > target:
            bucket = (hours * 3600.0) / target
            reduced, current, best = [], None, None
            for when, value in points:
                index = int((when - start.timestamp()) / bucket)
                if index != current:
                    if best is not None:
                        reduced.append(best)
                    current, best = index, (when, value)
                elif value > best[1]:
                    best = (when, value)
            if best is not None:
                reduced.append(best)
            points = reduced
        result = {"entity": entity_id, "unit": "W" if scale != 1.0 or unit.lower() == "w" else unit,
                  "points": [[round(when), round(value, 2)] for when, value in points]}
        if entity_id == self.meter_id(self.ha.all_states()):
            try:
                known = self.known_series(entity_id, [when for when, _ in points], start.timestamp(), now.timestamp())
            except Exception as exc:
                log("Consumi identificati nello storico:", exc)
                known = None
            if known:
                # Terzo valore di ogni punto: la parte identificata, mai piu'
                # del totale (una stima non puo' superare cio' che si misura).
                result["points"] = [[point[0], point[1], round(max(0.0, min(extra, point[1])), 1)]
                                    for point, extra in zip(result["points"], known)]
                result["identified"] = True
        return result

    def command(self, entity_id, action, data):
        with self.home.lock:
            card = self.home.entities.get(entity_id)
        if card is None:
            raise PermissionError("Dispositivo non seguito dalla Casa")
        domain = entity_id.split(".", 1)[0]
        if action == "press":
            return self.press(entity_id, domain, card)
        service = ACTIONS.get(domain, {}).get(action)
        if service is None:
            raise PermissionError("Comando non previsto per questo dispositivo")
        started = time.time()
        target = self.fast_twin(entity_id) if domain == "switch" and action in ("turn_on", "turn_off") else entity_id
        body = {"entity_id": target}
        for key in ACTION_DATA.get(action, ()):
            if key in (data or {}):
                value = data[key]
                if key in ("temperature", "volume_level"):
                    value = float(value)
                elif not re.fullmatch(r"[a-z0-9_ ]{1,32}", str(value)):
                    raise ValueError("Valore non valido")
                body[key] = value
        service_domain, service_name = service.split(".")
        path = "/api/services/%s/%s" % (service_domain, service_name)
        self.ha.call(path, "POST", body, timeout=15)
        # Home Assistant risponde "fatto" anche quando il dispositivo non ha
        # sentito (un Sonoff con poco segnale va in timeout dopo 5 secondi):
        # per accendi/spegni si controlla lo stato, si riprova una volta e,
        # se ancora niente, lo si dice a chi ha premuto.
        confirmed = True
        if action in ("turn_on", "turn_off") and domain in ("switch", "light", "fan"):
            wanted = "on" if action == "turn_on" else "off"
            confirmed = self.wait_state(target, wanted, 2.5)
            if not confirmed:
                self.ha.call(path, "POST", body, timeout=15)
                confirmed = self.wait_state(target, wanted, 3.0)
        self.ha.forget_states()
        log("Comando %s su %s%s: %.1f s%s" % (action, card.get("name") or entity_id,
                                              " (via %s)" % target if target != entity_id else "", time.time() - started,
                                              "" if confirmed else " — il dispositivo non ha risposto"))
        if not confirmed:
            raise RuntimeError("non ha risposto: è acceso ma irraggiungibile, o ha poco segnale")
        return {"ok": True}

    def wait_state(self, entity_id, wanted, seconds):
        deadline = time.time() + seconds
        while True:
            try:
                if (self.ha.call("/api/states/" + entity_id, timeout=5) or {}).get("state") == wanted:
                    return True
            except Exception:
                pass
            if time.time() >= deadline:
                return False
            time.sleep(0.25)

    def fast_twin(self, entity_id):
        """Alcuni Sonoff stanno su Home Assistant due volte: `switch.sonoff_<id>`
        parla al dispositivo sulla rete di casa (0,2 s), l'altra registrazione
        passa dal cloud (2 s e piu', quando risponde). Se esiste il gemello
        veloce, con lo stesso nome e raggiungibile, il comando va a lui."""
        if entity_id.startswith("switch.sonoff_"):
            return entity_id
        # Lo stesso nome non basta (in casa ci sono due "Pompa" diverse): il
        # doppione via cloud si riconosce dal modello, un modulo eWeLink "PSF-".
        if entity_id not in self.twin_models:
            try:
                self.twin_models[entity_id] = str(self.ha.call(
                    "/api/template", "POST", {"template": "{{ (device_attr('%s', 'model') or '') | tojson }}" % entity_id}, timeout=10) or "")
            except Exception:
                return entity_id
        if not self.twin_models[entity_id].startswith("PSF-"):
            return entity_id
        states = self.ha.all_states()
        name = None
        for state in states:
            if state["entity_id"] == entity_id:
                name = str((state.get("attributes") or {}).get("friendly_name") or "").strip().lower()
        if not name:
            return entity_id
        twins = [state["entity_id"] for state in states
                 if state["entity_id"].startswith("switch.sonoff_") and state.get("state") in ("on", "off")
                 and str((state.get("attributes") or {}).get("friendly_name") or "").strip().lower() == name]
        return twins[0] if len(twins) == 1 else entity_id

    def press(self, entity_id, domain, card):
        """Pressione a tempo, come `EntityStore.press` nell'app."""
        seconds = card.get("pulseSeconds")
        seconds = max(0.0, min(float(seconds), 10.0)) if seconds else 0.0
        if domain == "button":
            self.ha.call("/api/services/button/press", "POST", {"entity_id": entity_id})
        elif domain == "cover":
            # Su un cover il comando di apertura *e'* gia' l'impulso: mandare la
            # chiusura dopo sarebbe il comando opposto.
            self.ha.call("/api/services/cover/open_cover", "POST", {"entity_id": entity_id})
        elif domain in ("switch", "light", "input_boolean", "fan"):
            self.ha.call("/api/services/%s/turn_on" % domain, "POST", {"entity_id": entity_id})

            def release():
                time.sleep(seconds if seconds > 0 else 0.6)
                try:
                    self.ha.call("/api/services/%s/turn_off" % domain, "POST", {"entity_id": entity_id})
                except Exception as exc:
                    log("Rilascio di", entity_id, "fallito:", exc)
                self.ha.forget_states()

            threading.Thread(target=release, daemon=True).start()
        else:
            raise PermissionError("Questo dispositivo non si puo' premere")
        self.ha.forget_states()
        return {"ok": True}


MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
        ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json",
        ".ico": "image/x-icon"}


class Handler(BaseHTTPRequestHandler):
    app = None
    server_version = "HomeTwinWeb/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # silenzio: il polling riempirebbe il terminale
        pass

    # -- risposte --------------------------------------------------------------

    def send_body(self, status, body, content_type, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, value, status=200, extra=None):
        self.send_body(status, json.dumps(value, ensure_ascii=False).encode(), "application/json; charset=utf-8", extra)

    def from_ingress(self):
        return bool(SUPERVISOR_TOKEN) and self.client_address[0] == INGRESS_PROXY

    def authorized(self):
        # Dentro Home Assistant l'utente ha gia' fatto il login di HA.
        if not self.app.pin_required() or self.from_ingress():
            return True
        cookies = self.headers.get("Cookie", "")
        match = re.search(r"(?:^|;\s*)hometwin=([0-9a-f]{64})", cookies)
        return bool(match) and hmac.compare_digest(match.group(1), self.app.session_value())

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 65536:
            raise ValueError("Richiesta troppo grande")
        raw = self.rfile.read(length) if length else b""
        return json.loads(raw) if raw else {}

    def same_origin(self):
        """Un comando deve partire dalla nostra pagina, non da un sito terzo."""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        # Dietro Ingress l'Host e' quello interno: vale l'host originale.
        hosts = {self.headers.get("Host"), self.headers.get("X-Forwarded-Host")}
        return urllib.parse.urlparse(origin).netloc in hosts

    # -- rotte -----------------------------------------------------------------

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        try:
            if url.path == "/api/session":
                self.send_json({"pinRequired": self.app.pin_required(), "authorized": self.authorized()})
            elif url.path.startswith("/api/"):
                if not self.authorized():
                    self.send_json({"error": "PIN richiesto"}, 401)
                elif url.path == "/api/snapshot":
                    self.send_json(self.app.snapshot())
                elif url.path == "/api/history":
                    query = urllib.parse.parse_qs(url.query)
                    entity_id = (query.get("entity") or [""])[0]
                    if entity_id not in self.app.home.entities:
                        self.send_json({"error": "Dispositivo non seguito dalla Casa"}, 403)
                    else:
                        self.send_json(self.app.history(entity_id, (query.get("hours") or ["24"])[0]))
                elif url.path == "/api/detail":
                    query = urllib.parse.parse_qs(url.query)
                    entity_id = (query.get("entity") or [""])[0]
                    if entity_id not in self.app.home.entities:
                        self.send_json({"error": "Dispositivo non seguito dalla Casa"}, 403)
                    else:
                        self.send_json(self.app.detail(entity_id, numeric((query.get("start") or [""])[0]),
                                                       numeric((query.get("end") or [""])[0])))
                else:
                    self.send_json({"error": "Non trovato"}, 404)
            else:
                self.serve_static(url.path)
        except BrokenPipeError:
            pass
        except Exception as exc:
            self.send_json({"error": str(exc)}, 502)

    do_HEAD = do_GET

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        try:
            if not self.same_origin():
                self.send_json({"error": "Origine non ammessa"}, 403)
                return
            body = self.read_body()
            if url.path == "/api/login":
                result = self.app.check_pin(self.client_address[0], body.get("pin", ""))
                if result is None:
                    self.send_json({"error": "Troppi tentativi: riprova fra qualche minuto"}, 429)
                elif result:
                    cookie = "hometwin=%s; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict" % self.app.session_value()
                    self.send_json({"ok": True}, extra={"Set-Cookie": cookie})
                else:
                    self.send_json({"error": "PIN sbagliato"}, 401)
            elif not self.authorized():
                self.send_json({"error": "PIN richiesto"}, 401)
            elif url.path == "/api/panel":
                self.send_json(self.app.save_panel(str(body.get("mode", "")), body.get("layout")))
            elif url.path == "/api/command":
                self.send_json(self.app.command(str(body.get("entity", "")), str(body.get("action", "")), body.get("data") or {}))
            else:
                self.send_json({"error": "Non trovato"}, 404)
        except PermissionError as exc:
            self.send_json({"error": str(exc)}, 403)
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 400)
        except BrokenPipeError:
            pass
        except Exception as exc:
            self.send_json({"error": str(exc)}, 502)

    def serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        target = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not target.startswith(STATIC + os.sep) or not os.path.isfile(target):
            self.send_body(404, b"Non trovato", "text/plain; charset=utf-8")
            return
        with open(target, "rb") as handle:
            body = handle.read()
        self.send_body(200, body, MIME.get(os.path.splitext(target)[1], "application/octet-stream"))


def local_addresses(port):
    found = []
    try:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe.connect(("192.168.1.1", 80))
        found.append("http://%s:%d" % (probe.getsockname()[0], port))
        probe.close()
    except OSError:
        pass
    name = socket.gethostname()
    if name and not name.endswith(".local"):
        name += ".local"
    found.append("http://%s:%d" % (name, port))
    return found


def addon_options():
    """Opzioni scelte nella scheda dell'add-on (vuote = non impostate)."""
    if not ADDON_OPTIONS_PATH:
        return {}
    options = load_json(ADDON_OPTIONS_PATH, {}) or {}
    return {key: value for key, value in options.items() if value not in (None, "")}


def main():
    # Il container ferma il server con SIGTERM: senza gestore, da processo 1
    # verrebbe ignorato e lo stop aspetterebbe il kill forzato.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    options = addon_options()
    config = load_json(CONFIG_PATH)
    if config is None and (options or SUPERVISOR_TOKEN):
        config = {}
    if config is not None:
        config.update(options)
    if config is None:
        print("Manca %s: copia config.example.json e compilalo (vedi README)." % CONFIG_PATH)
        sys.exit(1)
    if "pin" not in config:
        # Senza PIN chiunque sia sulla WiFi potrebbe aprire cancello e serratura.
        config["pin"] = "%06d" % secrets.randbelow(1000000)
        save_json(CONFIG_PATH, config, private=True)
        print("PIN di accesso generato: %s (sta in config.json)" % config["pin"])
    if SUPERVISOR_TOKEN:
        # Solo in memoria: il token del Supervisor cambia a ogni avvio.
        config.setdefault("haURL", "http://supervisor/core")
        config["haToken"] = SUPERVISOR_TOKEN
    app = App(config)
    app.home.refresh()
    threading.Thread(target=app.home.keep_fresh, daemon=True).start()
    threading.Thread(target=app.learner.run, daemon=True).start()
    threading.Thread(target=app.cycles.run, daemon=True).start()
    Handler.app = app
    port = int(config.get("port", 8088))
    server = ThreadingHTTPServer((config.get("bind", "0.0.0.0"), port), Handler)
    server.daemon_threads = True
    if SUPERVISOR_TOKEN:
        # Nel container gli indirizzi locali sono quelli interni di Docker.
        log("HomeTwin Web in ascolto: da Home Assistant (voce HomeTwin nella barra laterale) "
            "o dall'iPad su http://<indirizzo di Home Assistant>:%d" % port)
    else:
        log("HomeTwin Web in ascolto. Dall'iPad apri:", "  oppure  ".join(local_addresses(port)))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
