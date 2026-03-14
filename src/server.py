import asyncio
import logging
import os
import pickle
import requests
import time
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from urllib.parse import quote
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import json
import numpy as np

from streamer import TelemetryStreamer
from historical_fetcher import HistoricalFetcher
from sync_engine import SyncEngine
from incident_agent import IncidentAgent

# Configure logging
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')
logger = logging.getLogger("OpenF1-Server")

app = FastAPI(title="OpenF1 Telemetry Server")

# Allow CORS for React frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], # In production, restrict this
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Simple in-memory response cache to avoid rate-limiting ──
import time as _time
_api_cache = {}
_CACHE_TTL = 300  # 5 minutes
_pit_hotspot_cache = {}
_PIT_HOTSPOT_TTL = 1800  # 30 minutes

def cached_get(url: str, timeout: int = 15, retries: int = 3, force_refresh: bool = False):
    """Fetch from cache or make request. Returns parsed JSON with basic 429 retry handling."""
    now = _time.time()
    if not force_refresh and url in _api_cache:
        data, ts = _api_cache[url]
        if now - ts < _CACHE_TTL:
            return data

    last_error = None
    for attempt in range(retries):
        try:
            resp = requests.get(url, timeout=timeout, headers={"User-Agent": "Mozilla/5.0"})
            if resp.status_code == 429:
                retry_after = resp.headers.get("Retry-After")
                wait_seconds = float(retry_after) if retry_after else (attempt + 1) * 1.5
                time.sleep(wait_seconds)
                continue
            
            # Special case for OpenF1: 404 often means "no data for this session yet"
            if resp.status_code == 404:
                _api_cache[url] = ([], _time.time())
                return []
                
            resp.raise_for_status()
            data = resp.json()
            _api_cache[url] = (data, _time.time())
            return data
        except Exception as e:
            last_error = e
            if attempt < retries - 1:
                time.sleep((attempt + 1) * 1.0)
                continue

    # Fall back to stale cache to avoid blank UI if OpenF1 is temporarily rate-limited.
    if not force_refresh and url in _api_cache:
        data, _ = _api_cache[url]
        return data
    raise last_error if last_error else RuntimeError(f"Failed to fetch {url}")

@app.get("/metadata")
def get_metadata(session_key: int = 9158):
    """
    Fetches driver metadata (names, team colors, headshots) for the map.
    """
    url = f"https://api.openf1.org/v1/drivers?session_key={session_key}"
    try:
        drivers = cached_get(url, timeout=10)
        
        # We might want to filter or structure this nicely for the frontend
        cleaned_drivers = []
        for d in drivers:
            cleaned_drivers.append({
                "driver_number": d.get("driver_number"),
                "full_name": d.get("full_name"),
                "first_name": d.get("first_name", ""),
                "last_name": d.get("last_name", ""),
                "name_acronym": d.get("name_acronym", ""),
                "team_colour": d.get("team_colour", "FFFFFF"),
                "headshot_url": d.get("headshot_url", ""),
                "team_name": d.get("team_name", "Unknown"),
                "country_code": d.get("country_code", ""),
            })
            
        return {"session_key": session_key, "drivers": cleaned_drivers}
    except Exception as e:
        logger.error(f"Failed to fetch metadata: {e}")
        return {"error": str(e), "drivers": []}

@app.get("/meetings")
def get_meetings(year: int = 2024):
    """Returns meetings for a specific year."""
    url = f"https://api.openf1.org/v1/meetings?year={year}"
    try:
        meetings = cached_get(url)
        return {"year": year, "meetings": meetings}
    except Exception as e:
        logger.error(f"Failed to fetch meetings: {e}")
        return {"error": str(e), "meetings": []}

@app.get("/sessions_list")
def get_sessions_list(meeting_key: int):
    """Returns sessions for a specific meeting."""
    url = f"https://api.openf1.org/v1/sessions?meeting_key={meeting_key}"
    try:
        sessions = cached_get(url)
        return {"meeting_key": meeting_key, "sessions": sessions}
    except Exception as e:
        logger.error(f"Failed to fetch sessions: {e}")
        return {"error": str(e), "sessions": []}

@app.get("/stints")
def get_stints(session_key: int = 9158):
    """Fetch tire stint data (compound, lap range) for all drivers in a session."""
    url = f"https://api.openf1.org/v1/stints?session_key={session_key}"
    try:
        raw = cached_get(url, timeout=10)
        # Group by driver_number
        by_driver = {}
        for s in raw:
            dn = s.get("driver_number")
            if dn is None:
                continue
            by_driver.setdefault(dn, []).append({
                "stint_number": s.get("stint_number"),
                "compound": s.get("compound", "UNKNOWN"),
                "lap_start": s.get("lap_start"),
                "lap_end": s.get("lap_end"),
                "tyre_age_at_start": s.get("tyre_age_at_start", 0),
            })
        return {"session_key": session_key, "stints": by_driver}
    except Exception as e:
        logger.error(f"Failed to fetch stints: {e}")
        return {"error": str(e), "stints": {}}


@app.get("/laps")
def get_laps(session_key: int = 9158, driver_number: int = None):
    """Fetch lap timing data. Optionally filter by driver_number."""
    url = f"https://api.openf1.org/v1/laps?session_key={session_key}"
    if driver_number is not None:
        url += f"&driver_number={driver_number}"
    try:
        raw = cached_get(url, timeout=15)
        # Group by driver_number
        by_driver = {}
        for lap in raw:
            dn = lap.get("driver_number")
            if dn is None:
                continue
            by_driver.setdefault(dn, []).append({
                "lap_number": lap.get("lap_number"),
                "date_start": lap.get("date_start"),
                "lap_duration": lap.get("lap_duration"),
                "duration_sector_1": lap.get("duration_sector_1"),
                "duration_sector_2": lap.get("duration_sector_2"),
                "duration_sector_3": lap.get("duration_sector_3"),
                "i1_speed": lap.get("i1_speed"),
                "i2_speed": lap.get("i2_speed"),
                "st_speed": lap.get("st_speed"),
                "is_pit_out_lap": lap.get("is_pit_out_lap", False),
                "segments_sector_1": lap.get("segments_sector_1"),
                "segments_sector_2": lap.get("segments_sector_2"),
                "segments_sector_3": lap.get("segments_sector_3"),
            })
        return {"session_key": session_key, "laps": by_driver}
    except Exception as e:
        logger.error(f"Failed to fetch laps: {e}")
        return {"error": str(e), "laps": {}}


@app.get("/pit")
def get_pit(session_key: int = 9158):
    """Fetch pit stop data for all drivers in a session."""
    url = f"https://api.openf1.org/v1/pit?session_key={session_key}"
    try:
        raw = cached_get(url, timeout=10)
        by_driver = {}
        for p in raw:
            dn = p.get("driver_number")
            if dn is None:
                continue
            by_driver.setdefault(dn, []).append({
                "lap_number": p.get("lap_number"),
                "lane_duration": p.get("lane_duration"),
                "pit_duration": p.get("pit_duration"),
                "stop_duration": p.get("stop_duration"),
                "date": p.get("date"),
            })
        return {"session_key": session_key, "pit_stops": by_driver}
    except Exception as e:
        logger.error(f"Failed to fetch pit data: {e}")
        return {"error": str(e), "pit_stops": {}}


@app.get("/radio")
def get_radio(session_key: int = 9158, refresh: bool = False):
    """Fetch team radio messages for a session."""
    url = f"https://api.openf1.org/v1/team_radio?session_key={session_key}"
    try:
        raw = cached_get(url, timeout=10, force_refresh=refresh)
        # Sort by date
        raw.sort(key=lambda x: x.get("date", ""))
        messages = []
        for msg in raw:
            messages.append({
                "date": msg.get("date"),
                "driver_number": msg.get("driver_number"),
                "recording_url": msg.get("recording_url"),
            })
        return {"session_key": session_key, "messages": messages}
    except Exception as e:
        logger.error(f"Failed to fetch radio: {e}")
        return {"error": str(e), "messages": []}


# ── Total laps lookup ──
_TOTAL_LAPS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "total_laps.json")
_total_laps_data = None

def _load_total_laps():
    global _total_laps_data
    if _total_laps_data is None:
        try:
            with open(_TOTAL_LAPS_PATH, "r") as f:
                _total_laps_data = json.load(f)
        except Exception:
            _total_laps_data = {}
    return _total_laps_data

@app.get("/total-laps")
def get_total_laps(circuit: str = None):
    """Return total race laps for a circuit (or all circuits)."""
    data = _load_total_laps()
    if circuit:
        key = circuit.lower().replace(" ", "_")
        return {"circuit": circuit, "total_laps": data.get(key, data.get(circuit))}
    return {"circuits": data}


@app.get("/telemetry-window")
def get_telemetry_window(session_key: int, start: str, end: str):
    """Fetch location telemetry for all drivers within a specific time window."""
    try:
        start_dt = _parse_iso_datetime(start)
        end_dt = _parse_iso_datetime(end)
        if not start_dt or not end_dt:
            return {"error": "Invalid date format", "packets": []}
        
        # We reuse the internal window fetcher
        raw = _fetch_location_window(session_key, start_dt, end_dt)
        return {"session_key": session_key, "packets": raw}
    except Exception as e:
        logger.error(f"Failed to fetch telemetry window: {e}")
        return {"error": str(e), "packets": []}


@app.get("/pit-hotspot")
def get_pit_hotspot(session_key: int = 9158, refresh: bool = False):
    """Infer a session-level pit hotspot from telemetry around known pit-stop timestamps."""
    try:
        return _build_pit_hotspot(session_key=int(session_key), force_refresh=bool(refresh))
    except Exception as e:
        logger.error(f"Failed to build pit hotspot: {e}")
        return {
            "error": str(e),
            "session_key": int(session_key),
            "hotspot": None,
            "sample_points": [],
            "num_stops": 0,
        }


@app.get("/race-info")
def get_race_info(session_key: str = "latest", refresh: bool = False):
    """
    Aggregates session, meeting, weather, and weekend schedule data.
    Supports session_key="latest" to auto-detect the current/most recent session.
    """
    base = "https://api.openf1.org/v1"
    result = {
        "session": None,
        "meeting": None,
        "weather": None,
        "schedule": [],
    }

    try:
        # 1. Fetch the session
        session_url = f"{base}/sessions?session_key={session_key}"
        sessions = cached_get(session_url, timeout=10, force_refresh=refresh)
        if not sessions:
            return {"error": "No session found", **result}
        session = sessions[0]
        result["session"] = {
            "session_key": session.get("session_key"),
            "session_type": session.get("session_type"),
            "session_name": session.get("session_name"),
            "date_start": session.get("date_start"),
            "date_end": session.get("date_end"),
            "circuit_short_name": session.get("circuit_short_name"),
            "country_name": session.get("country_name"),
            "country_code": session.get("country_code"),
            "location": session.get("location"),
            "gmt_offset": session.get("gmt_offset"),
            "year": session.get("year"),
        }

        meeting_key = session.get("meeting_key")

        # 2. Fetch the meeting (country flag, circuit image, official name)
        if meeting_key:
            meetings = cached_get(f"{base}/meetings?meeting_key={meeting_key}", timeout=10, force_refresh=refresh)
            if meetings:
                m = meetings[0]
                result["meeting"] = {
                    "meeting_key": m.get("meeting_key"),
                    "meeting_name": m.get("meeting_name"),
                    "meeting_official_name": m.get("meeting_official_name"),
                    "country_flag": m.get("country_flag"),
                    "circuit_image": m.get("circuit_image"),
                    "circuit_type": m.get("circuit_type"),
                    "circuit_short_name": m.get("circuit_short_name"),
                    "date_start": m.get("date_start"),
                    "date_end": m.get("date_end"),
                }

            # 3. Fetch all sessions for the meeting (weekend schedule)
            all_sessions = cached_get(f"{base}/sessions?meeting_key={meeting_key}", timeout=10, force_refresh=refresh)
            result["schedule"] = [
                {
                    "session_key": s.get("session_key"),
                    "session_type": s.get("session_type"),
                    "session_name": s.get("session_name"),
                    "date_start": s.get("date_start"),
                    "date_end": s.get("date_end"),
                }
                for s in all_sessions
            ]

        # 4. Fetch latest weather for this session
        sk = session.get("session_key")
        try:
            weather_data = cached_get(f"{base}/weather?session_key={sk}&limit=1", timeout=5, force_refresh=refresh)
            if weather_data:
                w = weather_data[0]
                result["weather"] = {
                    "air_temperature": w.get("air_temperature"),
                    "track_temperature": w.get("track_temperature"),
                    "humidity": w.get("humidity"),
                    "pressure": w.get("pressure"),
                    "wind_speed": w.get("wind_speed"),
                    "wind_direction": w.get("wind_direction"),
                    "rainfall": w.get("rainfall"),
                }
            else:
                # Try without limit if limit=1 was empty
                weather_data = cached_get(f"{base}/weather?session_key={sk}", timeout=5, force_refresh=refresh)
                if weather_data:
                    w = weather_data[-1] 
                    result["weather"] = {
                        "air_temperature": w.get("air_temperature"),
                        "track_temperature": w.get("track_temperature"),
                        "humidity": w.get("humidity"),
                        "pressure": w.get("pressure"),
                        "wind_speed": w.get("wind_speed"),
                        "wind_direction": w.get("wind_direction"),
                        "rainfall": w.get("rainfall"),
                    }
        except Exception as we:
            logger.warning(f"Weather fetch failed for session {sk}: {we}")
            pass

        return result

    except Exception as e:
        logger.error(f"Failed to fetch race info: {e}")
        return {"error": str(e), **result}


# Track data directory (pre-baked by scripts/generate_tracks.py)
TRACK_DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "tracks")
_session_circuit_cache = {}  # session_key → circuit_key
_session_xy_track_cache = {}  # session_key → x/y track derived from location endpoint
_session_mv_track_cache = {}  # session_key → x/y track from multiviewer circuit geometry
_replay_timeline_cache = {}  # (session_key, fps) -> precomputed replay arrays
_replay_build_events = {}  # (session_key, fps) -> threading.Event for in-flight builds
_replay_cache_lock = threading.Lock()

REPLAY_WINDOW_SECONDS = 1200
REPLAY_MAX_FPS = 40
REPLAY_MIN_FPS = 10
REPLAY_CACHE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "computed_replay")
REPLAY_CACHE_VERSION = 5


def _iso_no_micros_z(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _parse_iso_datetime(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None


def _ensure_replay_cache_dir() -> None:
    os.makedirs(REPLAY_CACHE_DIR, exist_ok=True)


def _replay_cache_path(session_key: int, fps: int) -> str:
    _ensure_replay_cache_dir()
    return os.path.join(REPLAY_CACHE_DIR, f"session_{int(session_key)}_fps_{int(fps)}.pkl")


def _load_replay_from_disk(session_key: int, fps: int) -> dict | None:
    path = _replay_cache_path(session_key, fps)
    if not os.path.exists(path):
        return None
    try:
        with open(path, "rb") as f:
            replay = pickle.load(f)
        if not isinstance(replay, dict):
            return None
        if replay.get("cache_version") != REPLAY_CACHE_VERSION:
            return None
        if replay.get("session_key") != int(session_key) or replay.get("fps") != int(fps):
            return None
        if "timeline" not in replay or "drivers" not in replay:
            return None
        return replay
    except Exception as e:
        logger.warning(f"Failed to load replay cache {path}: {e}")
        return None


def _save_replay_to_disk(replay: dict) -> None:
    path = _replay_cache_path(replay["session_key"], replay["fps"])
    tmp_path = f"{path}.tmp"
    try:
        with open(tmp_path, "wb") as f:
            pickle.dump(replay, f, protocol=pickle.HIGHEST_PROTOCOL)
        os.replace(tmp_path, path)
    except Exception as e:
        logger.warning(f"Failed to save replay cache {path}: {e}")
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except OSError:
            pass


def _fetch_location_window(session_key: int, start_dt: datetime, end_dt: datetime, retries: int = 4) -> list[dict]:
    start_q = quote(_iso_no_micros_z(start_dt), safe="")
    end_q = quote(_iso_no_micros_z(end_dt), safe="")
    base_url = (
        f"https://api.openf1.org/v1/location?session_key={session_key}"
        f"&date%3E={start_q}&date%3C={end_q}"
    )
    headers = {"User-Agent": "Mozilla/5.0"}

    last_error = None
    for attempt in range(retries):
        try:
            resp = requests.get(base_url, timeout=20, headers=headers)
            if resp.status_code == 429:
                retry_after = resp.headers.get("Retry-After")
                wait_seconds = float(retry_after) if retry_after else (attempt + 1) * 1.0
                time.sleep(wait_seconds)
                continue
            resp.raise_for_status()
            payload = resp.json()
            return payload if isinstance(payload, list) else []
        except Exception as e:
            last_error = e
            if attempt < retries - 1:
                time.sleep((attempt + 1) * 0.8)
                continue
            raise
    raise last_error if last_error else RuntimeError("Failed to fetch location window")


def _fetch_pit_rows(session_key: int) -> list[dict]:
    url = f"https://api.openf1.org/v1/pit?session_key={session_key}"
    raw = cached_get(url, timeout=10)
    return raw if isinstance(raw, list) else []


def _collect_stop_window_points(session_key: int, driver_number: int, stop_dt: datetime) -> list[dict]:
    # The pit timestamp is near the stop event, so a tight location window keeps the hotspot localized.
    for seconds in (2, 4, 6):
        start_dt = stop_dt - timedelta(seconds=seconds)
        end_dt = stop_dt + timedelta(seconds=seconds)
        try:
            rows = _fetch_location_window(session_key, start_dt, end_dt)
        except Exception as e:
            logger.warning(
                f"Pit hotspot location fetch failed for session={session_key}, driver={driver_number}: {e}"
            )
            return []

        points = []
        for row in rows:
            if int(row.get("driver_number", -1)) != int(driver_number):
                continue
            x = row.get("x")
            y = row.get("y")
            if x is None or y is None:
                continue
            try:
                xf = float(x)
                yf = float(y)
            except Exception:
                continue
            if not np.isfinite(xf) or not np.isfinite(yf) or (xf == 0.0 and yf == 0.0):
                continue
            points.append({"x": xf, "y": yf, "date": row.get("date")})
        if points:
            return points
    return []


def _build_pit_hotspot(session_key: int, force_refresh: bool = False) -> dict:
    cache_key = int(session_key)
    now = _time.time()
    if not force_refresh and cache_key in _pit_hotspot_cache:
        cached, ts = _pit_hotspot_cache[cache_key]
        if now - ts < _PIT_HOTSPOT_TTL:
            return cached

    pit_rows = _fetch_pit_rows(session_key)
    # Sort, skip lap-1 standing-start events
    valid_stops = sorted(
        [s for s in pit_rows if int(s.get("lap_number") or 0) > 1 and s.get("date")],
        key=lambda s: s.get("date", ""),
    )
    num_stops = len(valid_stops)
    if not valid_stops:
        result = {"session_key": int(session_key), "hotspot": None, "sample_points": [], "num_stops": 0}
        _pit_hotspot_cache[cache_key] = (result, now)
        return result

    # Sample at most 3 unique drivers to minimise API calls (1-3 instead of N).
    collected = []
    seen_drivers: set = set()
    for stop in valid_stops:
        driver_number = stop.get("driver_number")
        if driver_number in seen_drivers or len(seen_drivers) >= 3:
            if len(collected) >= 12:
                break
            continue
        stop_dt = _parse_iso_datetime(stop.get("date"))
        if stop_dt is None:
            continue
        points = _collect_stop_window_points(int(session_key), int(driver_number), stop_dt)
        if points:
            seen_drivers.add(driver_number)
            collected.extend(points)

    if not collected:
        result = {"session_key": int(session_key), "hotspot": None, "sample_points": [], "num_stops": num_stops}
        _pit_hotspot_cache[cache_key] = (result, now)
        return result

    xs = np.array([p["x"] for p in collected], dtype=np.float64)
    ys = np.array([p["y"] for p in collected], dtype=np.float64)
    center_x = float(np.median(xs))
    center_y = float(np.median(ys))
    distances = np.sqrt((xs - center_x) ** 2 + (ys - center_y) ** 2)
    # Tight radius – pit lane is compact
    radius = float(np.quantile(distances, 0.85) * 1.1) if distances.size else 0.0
    radius = max(radius, 80.0)

    # All collected points as sample_points so the frontend can draw the scatter
    sample_points = [
        {"x": round(p["x"], 2), "y": round(p["y"], 2)}
        for p in collected
    ]

    result = {
        "session_key": int(session_key),
        "hotspot": {
            "x": round(center_x, 2),
            "y": round(center_y, 2),
            "radius": round(radius, 2),
        },
        "sample_points": sample_points,
        "num_stops": num_stops,
    }
    _pit_hotspot_cache[cache_key] = (result, now)
    return result


def _extract_location_points(
    rows: list[dict],
    start_ts: float,
    valid_driver_numbers: set[int] | None = None,
) -> dict[int, list[tuple[float, float, float]]]:
    points: dict[int, list[tuple[float, float, float]]] = {}
    for p in rows or []:
        dn = p.get("driver_number")
        x = p.get("x")
        y = p.get("y")
        date_raw = p.get("date")
        if dn is None or x is None or y is None or date_raw is None:
            continue
        dn_int = int(dn)
        if valid_driver_numbers and dn_int not in valid_driver_numbers:
            continue
        try:
            xf = float(x)
            yf = float(y)
        except Exception:
            continue
        if xf == 0.0 and yf == 0.0:
            continue
        dt = _parse_iso_datetime(date_raw)
        if dt is None:
            continue
        rel_t = dt.timestamp() - start_ts
        if rel_t < 0:
            continue
        points.setdefault(dn_int, []).append((rel_t, xf, yf))
    return points


def _fetch_driver_full_session_points(
    session_key: int,
    driver_number: int,
    start_ts: float,
) -> list[tuple[float, float, float]]:
    try:
        rows = cached_get(
            f"https://api.openf1.org/v1/location?session_key={session_key}&driver_number={driver_number}",
            timeout=25,
        )
    except Exception as e:
        logger.warning(f"Full-session location fetch failed for driver {driver_number}: {e}")
        return []
    parsed = _extract_location_points(rows if isinstance(rows, list) else [], start_ts, {int(driver_number)})
    return parsed.get(int(driver_number), [])


def _smooth_series(arr: np.ndarray, kernel: np.ndarray) -> np.ndarray:
    if arr.size < 3:
        return arr.astype(np.float32, copy=True)
    smoothed = np.convolve(arr.astype(np.float64), kernel, mode="same")
    return smoothed.astype(np.float32)


def _to_float_or_nan(value) -> float:
    try:
        n = float(value)
    except Exception:
        return float("nan")
    return n if np.isfinite(n) else float("nan")


def _interp_continuous(t_src: np.ndarray, y_src: np.ndarray, timeline: np.ndarray) -> np.ndarray:
    if t_src.size == 0 or y_src.size == 0:
        return np.full_like(timeline, np.nan, dtype=np.float32)
    mask = np.isfinite(y_src)
    if not np.any(mask):
        return np.full_like(timeline, np.nan, dtype=np.float32)
    t = t_src[mask]
    y = y_src[mask]
    if t.size == 1:
        return np.full_like(timeline, float(y[0]), dtype=np.float32)
    return np.interp(timeline, t, y).astype(np.float32)


def _interp_discrete_step(t_src: np.ndarray, y_src: np.ndarray, timeline: np.ndarray) -> np.ndarray:
    if t_src.size == 0 or y_src.size == 0:
        return np.full_like(timeline, -1, dtype=np.int16)
    mask = np.isfinite(y_src)
    if not np.any(mask):
        return np.full_like(timeline, -1, dtype=np.int16)
    t = t_src[mask]
    y = np.rint(y_src[mask]).astype(np.int16)
    if t.size == 1:
        return np.full_like(timeline, int(y[0]), dtype=np.int16)
    idxs = np.searchsorted(t, timeline, side="right") - 1
    idxs = np.clip(idxs, 0, t.size - 1)
    return y[idxs].astype(np.int16)


def _fetch_driver_car_data_raw(session_key: int, driver_number: int, start_ts: float) -> dict:
    url = f"https://api.openf1.org/v1/car_data?session_key={session_key}&driver_number={driver_number}"
    rows = cached_get(url, timeout=25)
    data = rows if isinstance(rows, list) else []

    t_vals = []
    speed_vals = []
    throttle_vals = []
    brake_vals = []
    gear_vals = []
    rpm_vals = []

    for row in data:
        dt = _parse_iso_datetime(row.get("date"))
        if dt is None:
            continue
        rel_t = dt.timestamp() - start_ts
        if rel_t < 0:
            continue

        t_vals.append(float(rel_t))
        speed_vals.append(_to_float_or_nan(row.get("speed")))
        throttle_vals.append(_to_float_or_nan(_coerce_percent(row.get("throttle"))))
        brake_vals.append(_to_float_or_nan(_coerce_percent(row.get("brake"))))
        gear_vals.append(_to_float_or_nan(row.get("n_gear")))
        rpm_vals.append(_to_float_or_nan(row.get("rpm")))

    if not t_vals:
        return {"t": np.array([], dtype=np.float64)}

    t = np.asarray(t_vals, dtype=np.float64)
    speed = np.asarray(speed_vals, dtype=np.float64)
    throttle = np.asarray(throttle_vals, dtype=np.float64)
    brake = np.asarray(brake_vals, dtype=np.float64)
    gear = np.asarray(gear_vals, dtype=np.float64)
    rpm = np.asarray(rpm_vals, dtype=np.float64)

    order = np.argsort(t)
    t = t[order]
    speed = speed[order]
    throttle = throttle[order]
    brake = brake[order]
    gear = gear[order]
    rpm = rpm[order]

    unique_t, unique_idx = np.unique(t, return_index=True)
    idx = unique_idx

    return {
        "t": unique_t.astype(np.float64),
        "speed": speed[idx],
        "throttle": throttle[idx],
        "brake": brake[idx],
        "gear": gear[idx],
        "rpm": rpm[idx],
    }


def _build_driver_car_series(raw: dict, timeline: np.ndarray) -> dict:
    t = raw.get("t")
    if not isinstance(t, np.ndarray) or t.size == 0:
        return {
            "speed": np.full_like(timeline, np.nan, dtype=np.float32),
            "throttle": np.full_like(timeline, np.nan, dtype=np.float32),
            "brake": np.full_like(timeline, np.nan, dtype=np.float32),
            "gear": np.full_like(timeline, -1, dtype=np.int16),
            "rpm": np.full_like(timeline, np.nan, dtype=np.float32),
        }

    speed = _interp_continuous(t, np.asarray(raw.get("speed", []), dtype=np.float64), timeline)
    throttle = _interp_continuous(t, np.asarray(raw.get("throttle", []), dtype=np.float64), timeline)
    brake = _interp_continuous(t, np.asarray(raw.get("brake", []), dtype=np.float64), timeline)
    rpm = _interp_continuous(t, np.asarray(raw.get("rpm", []), dtype=np.float64), timeline)
    gear = _interp_discrete_step(t, np.asarray(raw.get("gear", []), dtype=np.float64), timeline)

    throttle = np.clip(throttle, 0.0, 100.0).astype(np.float32)
    brake = np.clip(brake, 0.0, 100.0).astype(np.float32)
    speed = np.clip(speed, 0.0, None).astype(np.float32)
    rpm = np.clip(rpm, 0.0, None).astype(np.float32)

    return {
        "speed": speed,
        "throttle": throttle,
        "brake": brake,
        "gear": gear,
        "rpm": rpm,
    }


def _compute_replay_timeline(session_key: int, fps: int) -> dict:
    session_rows = cached_get(f"https://api.openf1.org/v1/sessions?session_key={session_key}", timeout=12)
    if not session_rows:
        raise RuntimeError(f"No session found for session_key={session_key}")

    session = session_rows[0]
    start_dt = _parse_iso_datetime(session.get("date_start"))
    end_dt = _parse_iso_datetime(session.get("date_end"))
    if start_dt is None or end_dt is None or end_dt <= start_dt:
        raise RuntimeError(f"Invalid session bounds for session_key={session_key}")

    driver_rows = cached_get(f"https://api.openf1.org/v1/drivers?session_key={session_key}", timeout=12)
    valid_driver_numbers = {
        int(d.get("driver_number"))
        for d in driver_rows
        if d.get("driver_number") is not None
    }

    start_ts = start_dt.timestamp()

    driver_points: dict[int, list[tuple[float, float, float]]] = {}
    cursor = start_dt
    saw_points = False
    empty_after_points = 0

    while cursor < end_dt:
        window_end = min(cursor + timedelta(seconds=REPLAY_WINDOW_SECONDS), end_dt)
        try:
            window = _fetch_location_window(session_key, cursor, window_end)
        except Exception as e:
            logger.warning(f"Location window fetch failed ({cursor}..{window_end}) for session {session_key}: {e}")
            window = []

        if not window:
            if saw_points:
                empty_after_points += 1
                if empty_after_points >= 60:  # Allow up to 30 minutes of data gaps (e.g. red flags)
                    logger.info(
                        f"Stopping replay timeline scan early after {empty_after_points} empty windows "
                        f"for session {session_key}"
                    )
                    break
            cursor = window_end + timedelta(milliseconds=10)
            continue

        empty_after_points = 0
        window_points = _extract_location_points(window, start_ts, valid_driver_numbers)
        window_had_points = bool(window_points)
        if window_had_points:
            for dn, pts in window_points.items():
                driver_points.setdefault(int(dn), []).extend(pts)

        if window_had_points:
            saw_points = True

        cursor = window_end + timedelta(milliseconds=10)

    # Fallback to per-driver full-session fetch when windowed coverage is too short
    # (observed in some sessions where ranged location queries under-return data).
    session_span = max(1.0, (end_dt - start_dt).total_seconds())
    min_rel = None
    max_rel = None
    for pts in driver_points.values():
        if not pts:
            continue
        times = [row[0] for row in pts]
        local_min = min(times)
        local_max = max(times)
        min_rel = local_min if min_rel is None else min(min_rel, local_min)
        max_rel = local_max if max_rel is None else max(max_rel, local_max)
    covered_span = 0.0 if min_rel is None or max_rel is None else max(0.0, max_rel - min_rel)
    min_expected_coverage = min(1800.0, session_span * 0.40)

    if covered_span < min_expected_coverage and valid_driver_numbers:
        logger.warning(
            f"Replay coverage too short via windows for session {session_key}: "
            f"{covered_span:.1f}s < {min_expected_coverage:.1f}s. Falling back to full-session per-driver fetch."
        )
        fallback_points: dict[int, list[tuple[float, float, float]]] = {}
        for dn in sorted(valid_driver_numbers):
            pts = _fetch_driver_full_session_points(session_key, int(dn), start_ts)
            if pts:
                fallback_points[int(dn)] = pts
        if fallback_points:
            driver_points = fallback_points

    if not driver_points:
        raise RuntimeError(f"No location telemetry found for session_key={session_key}")

    driver_points_sorted: dict[int, tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
    global_min_rel = None
    global_max_rel = None
    for dn, raw_points in driver_points.items():
        if not raw_points:
            continue
        points = np.array(raw_points, dtype=np.float64)
        t = points[:, 0]
        x = points[:, 1]
        y = points[:, 2]

        order = np.argsort(t)
        t = t[order]
        x = x[order]
        y = y[order]

        unique_t, unique_idx = np.unique(t, return_index=True)
        t = unique_t
        x = x[unique_idx]
        y = y[unique_idx]
        if len(t) == 0:
            continue

        driver_points_sorted[int(dn)] = (t, x, y)
        t_min = float(t[0])
        t_max = float(t[-1])
        global_min_rel = t_min if global_min_rel is None else min(global_min_rel, t_min)
        global_max_rel = t_max if global_max_rel is None else max(global_max_rel, t_max)

    if not driver_points_sorted or global_min_rel is None or global_max_rel is None:
        raise RuntimeError(f"No valid location telemetry found for session_key={session_key}")

    dt_seconds = 1.0 / float(fps)
    timeline = np.arange(global_min_rel, global_max_rel + dt_seconds * 0.5, dt_seconds, dtype=np.float32)
    duration_seconds = max(0.0, float(global_max_rel - global_min_rel))

    # Preprocess full driver car telemetry onto the same replay timeline.
    # This mirrors replay-f1's approach: one aligned frame source for map + telemetry panels.
    car_series_by_driver: dict[int, dict] = {}
    driver_ids = sorted(driver_points_sorted.keys())
    if driver_ids:
        max_workers = max(1, min(6, len(driver_ids)))
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            future_map = {
                pool.submit(_fetch_driver_car_data_raw, session_key, int(dn), start_ts): int(dn)
                for dn in driver_ids
            }
            for future in as_completed(future_map):
                dn = future_map[future]
                try:
                    raw_car = future.result()
                    car_series_by_driver[dn] = _build_driver_car_series(raw_car, timeline)
                except Exception as e:
                    logger.warning(f"Failed to preprocess car telemetry for driver {dn}: {e}")
                    car_series_by_driver[dn] = _build_driver_car_series({"t": np.array([], dtype=np.float64)}, timeline)

    interpolated = {}
    # Lightweight low-pass kernel to reduce frame-to-frame jitter while preserving trajectory.
    smooth_kernel = np.array([1.0, 2.0, 3.0, 2.0, 1.0], dtype=np.float64)
    smooth_kernel /= smooth_kernel.sum()
    for dn, (t, x, y) in driver_points_sorted.items():
        if len(t) == 1:
            x_interp = np.full_like(timeline, float(x[0]), dtype=np.float32)
            y_interp = np.full_like(timeline, float(y[0]), dtype=np.float32)
        else:
            # Replay-f1 style: interpolate on a shared global timeline without masking.
            # np.interp clamps to edge values outside [t0, tN], keeping all cars present from frame 0.
            x_interp = np.interp(timeline, t, x).astype(np.float32)
            y_interp = np.interp(timeline, t, y).astype(np.float32)

        x_interp = _smooth_series(x_interp, smooth_kernel)
        y_interp = _smooth_series(y_interp, smooth_kernel)
        car = car_series_by_driver.get(int(dn)) or _build_driver_car_series({"t": np.array([], dtype=np.float64)}, timeline)

        interpolated[int(dn)] = {
            "x": x_interp,
            "y": y_interp,
            "speed": car["speed"],
            "throttle": car["throttle"],
            "brake": car["brake"],
            "gear": car["gear"],
            "rpm": car["rpm"],
            "active_start": float(t[0]),
            "active_end": float(t[-1]),
        }

    return {
        "cache_version": REPLAY_CACHE_VERSION,
        "session_key": session_key,
        "fps": int(fps),
        "date_start": start_dt,
        "date_end": end_dt,
        "replay_start_date": (start_dt + timedelta(seconds=float(global_min_rel))),
        "replay_end_date": (start_dt + timedelta(seconds=float(global_max_rel))),
        "timeline_start_offset": float(global_min_rel),
        "timeline_end_offset": float(global_max_rel),
        "timeline": timeline,
        "frame_dt": dt_seconds,
        "drivers": interpolated,
        "num_frames": int(len(timeline)),
        "duration_seconds": float(global_max_rel - global_min_rel),
    }


def _get_or_build_replay_timeline(session_key: int, fps: int, force_refresh: bool = False) -> dict:
    safe_fps = max(REPLAY_MIN_FPS, min(REPLAY_MAX_FPS, int(round(fps))))
    key = (int(session_key), safe_fps)

    with _replay_cache_lock:
        cached = _replay_timeline_cache.get(key)
        if cached and not force_refresh:
            return cached

    if not force_refresh:
        cached_disk = _load_replay_from_disk(int(session_key), safe_fps)
        if cached_disk is not None:
            with _replay_cache_lock:
                _replay_timeline_cache[key] = cached_disk
            return cached_disk

    am_builder = False
    with _replay_cache_lock:
        event = _replay_build_events.get(key)
        if event is None:
            event = threading.Event()
            _replay_build_events[key] = event
            am_builder = True

    if not am_builder:
        # Another request is building this replay; wait for it.
        event.wait(timeout=900)
        with _replay_cache_lock:
            cached_after_wait = _replay_timeline_cache.get(key)
        if cached_after_wait is not None:
            return cached_after_wait
        cached_disk = _load_replay_from_disk(int(session_key), safe_fps)
        if cached_disk is not None:
            with _replay_cache_lock:
                _replay_timeline_cache[key] = cached_disk
            return cached_disk

    logger.info(f"Building replay timeline for session={session_key}, fps={safe_fps}")
    try:
        built = _compute_replay_timeline(int(session_key), safe_fps)
        _save_replay_to_disk(built)
        with _replay_cache_lock:
            _replay_timeline_cache[key] = built
        return built
    finally:
        with _replay_cache_lock:
            pending = _replay_build_events.pop(key, None)
            if pending is not None:
                pending.set()


def _load_track_index() -> dict:
    """Load the track index mapping circuit_key → filename."""
    index_path = os.path.join(TRACK_DATA_DIR, "index.json")
    if os.path.exists(index_path):
        with open(index_path) as f:
            return json.load(f)
    return {}


def _downsample_points(points: list[dict], max_points: int = 2200) -> list[dict]:
    if len(points) <= max_points:
        return points
    step = max(1, len(points) // max_points)
    sampled = points[::step]
    if sampled and sampled[-1] != points[-1]:
        sampled.append(points[-1])
    return sampled


def _clean_session_xy_points(points_raw: list[dict]) -> list[dict]:
    cleaned = []
    prev = None
    for p in points_raw:
        x = p.get("x")
        y = p.get("y")
        if x is None or y is None:
            continue
        try:
            xf = float(x)
            yf = float(y)
            zf = float(p.get("z", 0) or 0.0)
        except Exception:
            continue

        if xf == 0.0 and yf == 0.0:
            continue
        if prev is not None and xf == prev["x"] and yf == prev["y"]:
            continue

        point = {"x": xf, "y": yf, "z": zf}
        cleaned.append(point)
        prev = point

    if len(cleaned) < 20:
        return cleaned

    # Remove extreme coordinate outliers (API glitches) using robust quantile bounds.
    xs = np.array([p["x"] for p in cleaned], dtype=np.float64)
    ys = np.array([p["y"] for p in cleaned], dtype=np.float64)
    x_lo, x_hi = np.percentile(xs, [1, 99])
    y_lo, y_hi = np.percentile(ys, [1, 99])
    x_pad = max(50.0, (x_hi - x_lo) * 0.25)
    y_pad = max(50.0, (y_hi - y_lo) * 0.25)
    bounded = [
        p for p in cleaned
        if (x_lo - x_pad) <= p["x"] <= (x_hi + x_pad)
        and (y_lo - y_pad) <= p["y"] <= (y_hi + y_pad)
    ]
    if len(bounded) >= 20:
        cleaned = bounded

    # Remove large discontinuities so one bad jump doesn't distort the whole map.
    if len(cleaned) >= 3:
        arr = np.array([[p["x"], p["y"]] for p in cleaned], dtype=np.float64)
        deltas = np.hypot(np.diff(arr[:, 0]), np.diff(arr[:, 1]))
        if len(deltas) > 0:
            typical_step = float(np.percentile(deltas, 90))
            jump_threshold = max(typical_step * 6.0, 250.0)
            jump_threshold = min(jump_threshold, 4000.0)

            filtered = [cleaned[0]]
            for p in cleaned[1:]:
                prev_p = filtered[-1]
                step = float(np.hypot(p["x"] - prev_p["x"], p["y"] - prev_p["y"]))
                if step <= jump_threshold:
                    filtered.append(p)
            if len(filtered) >= 20:
                cleaned = filtered

    return cleaned


def _extract_lap_windows(laps_rows: list[dict]) -> list[tuple[datetime, datetime, float]]:
    windows: list[tuple[datetime, datetime, float]] = []
    for lap in laps_rows or []:
        start_dt = _parse_iso_datetime(lap.get("date_start"))
        duration = lap.get("lap_duration")
        if start_dt is None or duration is None:
            continue
        try:
            lap_seconds = float(duration)
        except Exception:
            continue
        if lap_seconds < 45.0 or lap_seconds > 200.0:
            continue
        if bool(lap.get("is_pit_out_lap", False)):
            continue
        end_dt = start_dt + timedelta(seconds=lap_seconds + 0.8)
        windows.append((start_dt, end_dt, lap_seconds))
    windows.sort(key=lambda row: row[2])
    return windows


def _fetch_driver_lap_points(session_key: int, driver_number: int) -> list[dict]:
    laps_rows = cached_get(
        f"https://api.openf1.org/v1/laps?session_key={session_key}&driver_number={driver_number}",
        timeout=12,
    )
    lap_windows = _extract_lap_windows(laps_rows if isinstance(laps_rows, list) else [])
    if not lap_windows:
        return []

    best_points: list[dict] = []
    best_score = -1
    for start_dt, end_dt, _lap_seconds in lap_windows[:5]:
        try:
            raw = _fetch_location_window(session_key, start_dt, end_dt, retries=3)
        except Exception:
            continue

        points_raw = [
            {"x": p.get("x"), "y": p.get("y"), "z": p.get("z", 0)}
            for p in raw
            if p.get("driver_number") == driver_number and p.get("x") is not None and p.get("y") is not None
        ]
        cleaned = _clean_session_xy_points(points_raw)
        if len(cleaned) < 80:
            continue

        score = len(cleaned)
        if score > best_score:
            best_score = score
            best_points = cleaned

    return best_points


def _build_session_xy_track(session_key: int) -> dict | None:
    if session_key in _session_xy_track_cache:
        return _session_xy_track_cache[session_key]

    try:
        drivers = cached_get(f"https://api.openf1.org/v1/drivers?session_key={session_key}", timeout=12)
        driver_numbers = sorted({
            d.get("driver_number") for d in drivers if d.get("driver_number") is not None
        })
        if not driver_numbers:
            return None

        best_points = []
        best_score = -1
        best_span = -1.0
        for dn in driver_numbers:
            cleaned = _fetch_driver_lap_points(session_key, int(dn))

            # Fallback: use full-session points for this driver if lap-window fetch is unavailable.
            if len(cleaned) < 80:
                raw = cached_get(
                    f"https://api.openf1.org/v1/location?session_key={session_key}&driver_number={dn}",
                    timeout=18,
                )
                points_raw = [
                    {"x": p.get("x"), "y": p.get("y"), "z": p.get("z", 0)}
                    for p in raw
                    if p.get("x") is not None and p.get("y") is not None
                ]
                cleaned = _clean_session_xy_points(points_raw)

            if len(cleaned) < 20:
                continue

            xs = [p["x"] for p in cleaned]
            ys = [p["y"] for p in cleaned]
            span = (max(xs) - min(xs)) + (max(ys) - min(ys))
            score = len(cleaned)
            if score > best_score or (score == best_score and span > best_span):
                best_score = score
                best_span = span
                best_points = cleaned

            # Single-lap tracks are usually enough once we have a few hundred clean points.
            if best_score >= 260 and best_span >= 3500:
                break

        if len(best_points) < 20:
            return None

        xy_track = {
            "name": f"Session {session_key} Track",
            "coordinate_space": "session_xy",
            "session_key": session_key,
            "points": _downsample_points(best_points),
        }
        _session_xy_track_cache[session_key] = xy_track
        return xy_track
    except Exception as e:
        logger.error(f"Failed to build session x/y track for {session_key}: {e}")
        return None


def _build_multiviewer_track(session_key: int, circuit_key: int, year: int | None) -> dict | None:
    cached = _session_mv_track_cache.get(session_key)
    if cached is not None:
        return cached

    if circuit_key is None:
        return None

    query_year = int(year) if year is not None else datetime.now(timezone.utc).year
    mv_url = f"https://api.multiviewer.app/api/v1/circuits/{int(circuit_key)}/{query_year}"

    try:
        payload = cached_get(mv_url, timeout=12)
        if not isinstance(payload, dict):
            return None

        xs = payload.get("x")
        ys = payload.get("y")
        if not isinstance(xs, list) or not isinstance(ys, list) or len(xs) != len(ys) or len(xs) < 30:
            return None

        points_raw = []
        for x, y in zip(xs, ys):
            try:
                points_raw.append({"x": float(x), "y": float(y), "z": 0.0})
            except Exception:
                continue

        cleaned = _clean_session_xy_points(points_raw)
        if len(cleaned) < 30:
            return None

        mv_track = {
            "name": payload.get("circuitName") or f"Circuit {circuit_key}",
            "coordinate_space": "session_xy",
            "source": "multiviewer",
            "session_key": int(session_key),
            "circuit_key": int(circuit_key),
            "year": int(payload.get("year", query_year)),
            "points": _downsample_points(cleaned, max_points=1600),
        }
        _session_mv_track_cache[session_key] = mv_track
        return mv_track
    except Exception as e:
        logger.warning(f"Failed to fetch multiviewer track for session {session_key}: {e}")
        return None


@app.get("/track")
def get_track_data(session_key: int = 9158):
    """
    Returns pre-baked track outline data (x, y, z points) for the circuit
    associated with the given session_key.
    """
    # Step 1: Resolve session_key → circuit_key
    circuit_key = _session_circuit_cache.get(session_key)
    session_year = None

    if circuit_key is None:
        try:
            url = f"https://api.openf1.org/v1/sessions?session_key={session_key}"
            sessions = cached_get(url, timeout=10)
            if sessions:
                circuit_key = sessions[0].get("circuit_key")
                session_year = sessions[0].get("year")
                _session_circuit_cache[session_key] = circuit_key
        except Exception as e:
            logger.error(f"Failed to resolve circuit for session {session_key}: {e}")
            return {"error": "Could not resolve circuit", "points": []}
    else:
        try:
            sessions = cached_get(f"https://api.openf1.org/v1/sessions?session_key={session_key}", timeout=10)
            if sessions:
                session_year = sessions[0].get("year")
        except Exception:
            session_year = None

    if circuit_key is None:
        return {"error": "No circuit found for this session", "points": []}

    # Step 2: Prefer canonical circuit geometry (multiviewer x/y arrays).
    mv_track = _build_multiviewer_track(session_key, int(circuit_key), session_year)
    if mv_track:
        return mv_track

    # Step 3: Fallback to session x/y lap-derived track.
    session_xy = _build_session_xy_track(session_key)
    if session_xy:
        return session_xy

    # Step 4: Fallback to pre-baked track data
    index = _load_track_index()
    entry = index.get(str(circuit_key))

    if not entry:
        return {"error": f"No track data for circuit_key={circuit_key}", "points": []}

    track_path = os.path.join(TRACK_DATA_DIR, entry["filename"])
    try:
        with open(track_path) as f:
            track_data = json.load(f)

        return track_data
    except Exception as e:
        logger.error(f"Failed to load track file {track_path}: {e}")
        return {"error": str(e), "points": []}


@app.get("/positions")
def get_positions(session_key: int = 9158):
    """
    Returns the position history for each driver in the session.
    """
    url = f"https://api.openf1.org/v1/position?session_key={session_key}"
    try:
        raw = cached_get(url, timeout=12)
        # Group by driver
        by_driver = {}
        for entry in raw:
            dn = entry.get("driver_number")
            if dn is not None:
                by_driver.setdefault(dn, []).append({
                    "date": entry.get("date"),
                    "position": entry.get("position"),
                })
        return {"session_key": session_key, "positions": by_driver}
    except Exception as e:
        logger.error(f"Failed to fetch positions: {e}")
        return {"error": str(e), "positions": []}


@app.get("/laps")
def get_laps(session_key: int = 9158, driver_number: int = None):
    """
    Returns lap and sector times for a driver (or all drivers).
    """
    url = f"https://api.openf1.org/v1/laps?session_key={session_key}"
    if driver_number is not None:
        url += f"&driver_number={driver_number}"
    try:
        laps = cached_get(url)
        return {"session_key": session_key, "driver_number": driver_number, "laps": laps}
    except Exception as e:
        logger.error(f"Failed to fetch laps: {e}")
        return {"error": str(e), "laps": []}


def _coerce_percent(value) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return 100.0 if value else 0.0
    try:
        n = float(value)
    except Exception:
        return None
    if 0.0 <= n <= 1.0:
        n *= 100.0
    return float(max(0.0, min(100.0, n)))


@app.get("/driver-telemetry")
def get_driver_telemetry(
    session_key: int = 9158,
    driver_number: int = 1,
    max_hz: float = 8.0,
    fps: int = 24,
    refresh: bool = False,
):
    """
    Returns reduced car telemetry for one driver, intended for replay-side panels
    (speed/gear/rpm + throttle/brake pedal visualization).
    """
    safe_hz = max(1.0, min(25.0, float(max_hz)))

    # Prefer timeline-preprocessed telemetry (same source as replay frames).
    try:
        replay = _get_or_build_replay_timeline(
            session_key=int(session_key),
            fps=int(round(fps)),
            force_refresh=bool(refresh),
        )
        series = replay.get("drivers", {}).get(int(driver_number))
        if isinstance(series, dict) and "speed" in series:
            replay_fps = int(replay.get("fps", 24))
            step = max(1, int(round(replay_fps / safe_hz)))
            timeline = replay["timeline"]
            start_dt = replay["date_start"]
            num_frames = int(replay.get("num_frames", len(timeline)))
            speed_arr = series.get("speed")
            gear_arr = series.get("gear")
            rpm_arr = series.get("rpm")
            throttle_arr = series.get("throttle")
            brake_arr = series.get("brake")

            samples = []
            for idx in range(0, num_frames, step):
                now_dt = start_dt + timedelta(seconds=float(timeline[idx]))
                speed = float(speed_arr[idx]) if speed_arr is not None else None
                throttle = float(throttle_arr[idx]) if throttle_arr is not None else None
                brake = float(brake_arr[idx]) if brake_arr is not None else None
                gear = int(gear_arr[idx]) if gear_arr is not None else None
                rpm = float(rpm_arr[idx]) if rpm_arr is not None else None
                samples.append({
                    "date": now_dt.isoformat().replace("+00:00", "Z"),
                    "date_ms": int(now_dt.timestamp() * 1000),
                    "speed": speed if speed is not None and np.isfinite(speed) else None,
                    "gear": gear if gear is not None and gear >= 0 else None,
                    "rpm": int(round(rpm)) if rpm is not None and np.isfinite(rpm) else None,
                    "throttle": throttle if throttle is not None and np.isfinite(throttle) else None,
                    "brake": brake if brake is not None and np.isfinite(brake) else None,
                })

            return {
                "session_key": int(session_key),
                "driver_number": int(driver_number),
                "source": "preprocessed_replay",
                "fps": replay_fps,
                "samples": samples,
            }
    except Exception as e:
        logger.warning(f"Falling back to raw car telemetry for session={session_key}, driver={driver_number}: {e}")

    # Fallback for live mode or replay build failures.
    url = f"https://api.openf1.org/v1/car_data?session_key={session_key}&driver_number={driver_number}"
    try:
        session_rows = cached_get(f"https://api.openf1.org/v1/sessions?session_key={session_key}", timeout=10)
        session_start = None
        session_end = None
        if isinstance(session_rows, list) and session_rows:
            session_start = _parse_iso_datetime(session_rows[0].get("date_start"))
            session_end = _parse_iso_datetime(session_rows[0].get("date_end"))

        filter_start = session_start - timedelta(minutes=3) if session_start else None
        filter_end = session_end + timedelta(minutes=2) if session_end else None

        raw = cached_get(url, timeout=22)
        rows = raw if isinstance(raw, list) else []
        min_dt = 1.0 / safe_hz

        samples = []
        last_keep_dt = None
        last_speed = None
        last_throttle = None
        last_brake = None

        for row in rows:
            dt = _parse_iso_datetime(row.get("date"))
            if dt is None:
                continue
            if filter_start and dt < filter_start:
                continue
            if filter_end and dt > filter_end:
                continue

            speed = row.get("speed")
            gear = row.get("n_gear")
            rpm = row.get("rpm")
            throttle = _coerce_percent(row.get("throttle"))
            brake = _coerce_percent(row.get("brake"))

            if speed is None and throttle is None and brake is None and gear is None and rpm is None:
                continue

            should_keep = False
            if last_keep_dt is None:
                should_keep = True
            else:
                dt_seconds = (dt - last_keep_dt).total_seconds()
                if dt_seconds >= min_dt:
                    should_keep = True
                else:
                    # Keep edge transitions for pedals/gear to avoid visual lag.
                    if throttle is not None and last_throttle is not None and abs(throttle - last_throttle) >= 8.0:
                        should_keep = True
                    if brake is not None and last_brake is not None and abs(brake - last_brake) >= 8.0:
                        should_keep = True
                    if speed is not None and last_speed is not None and abs(float(speed) - float(last_speed)) >= 8.0:
                        should_keep = True
                    if gear is not None and len(samples) > 0 and samples[-1].get("gear") != gear:
                        should_keep = True

            if not should_keep:
                continue

            speed_val = float(speed) if speed is not None else None
            sample = {
                "date": dt.isoformat().replace("+00:00", "Z"),
                "date_ms": int(dt.timestamp() * 1000),
                "speed": speed_val,
                "gear": int(gear) if gear is not None else None,
                "rpm": int(rpm) if rpm is not None else None,
                "throttle": throttle,
                "brake": brake,
            }
            samples.append(sample)

            last_keep_dt = dt
            last_speed = speed_val
            last_throttle = throttle
            last_brake = brake

        return {
            "session_key": int(session_key),
            "driver_number": int(driver_number),
            "source": "raw_car_data",
            "samples": samples,
        }
    except Exception as e:
        logger.error(f"Failed to fetch driver telemetry: {e}")
        return {"error": str(e), "session_key": session_key, "driver_number": driver_number, "samples": []}


@app.get("/stints")
def get_stints(session_key: int = 9158):
    """
    Returns stint data (tire compounds, stint lengths) for all drivers.
    """
    url = f"https://api.openf1.org/v1/stints?session_key={session_key}"
    try:
        stints = cached_get(url)
        return {"session_key": session_key, "stints": stints}
    except Exception as e:
        logger.error(f"Failed to fetch stints: {e}")
        return {"error": str(e), "stints": []}


@app.get("/race-control")
def get_race_control(session_key: int = 9158):
    """
    Returns race control messages (flags, safety car, DRS, incidents).
    """
    url = f"https://api.openf1.org/v1/race_control?session_key={session_key}"
    try:
        messages = cached_get(url)
        return {"session_key": session_key, "messages": messages}
    except Exception as e:
        logger.error(f"Failed to fetch race control: {e}")
        return {"error": str(e), "messages": []}


@app.get("/intervals")
def get_intervals(session_key: int = 9158):
    """
    Returns the latest interval (gap) data for each driver.
    """
    url = f"https://api.openf1.org/v1/intervals?session_key={session_key}"
    try:
        raw = cached_get(url)
        # Keep only the latest interval per driver
        latest = {}
        for entry in raw:
            dn = entry.get("driver_number")
            if dn is not None:
                latest[dn] = entry
        return {"session_key": session_key, "intervals": list(latest.values())}
    except Exception as e:
        logger.error(f"Failed to fetch intervals: {e}")
        return {"error": str(e), "intervals": []}


@app.get("/replay-metadata")
def get_replay_metadata(session_key: int = 9158, fps: int = 25, refresh: bool = False):
    """
    Prepares and returns replay timeline metadata for a session.
    The timeline itself stays in server memory and is used by historical playback.
    """
    try:
        replay = _get_or_build_replay_timeline(session_key=session_key, fps=fps, force_refresh=bool(refresh))
        return {
            "session_key": replay["session_key"],
            "fps": replay["fps"],
            "num_frames": replay["num_frames"],
            "duration_seconds": replay["duration_seconds"],
            "preprocessed_driver_telemetry": True,
            "date_start": replay["date_start"].isoformat().replace("+00:00", "Z"),
            "date_end": replay["date_end"].isoformat().replace("+00:00", "Z"),
            "replay_start_date": replay["replay_start_date"].isoformat().replace("+00:00", "Z"),
            "replay_end_date": replay["replay_end_date"].isoformat().replace("+00:00", "Z"),
            "timeline_start_offset": replay["timeline_start_offset"],
            "timeline_end_offset": replay["timeline_end_offset"],
            "drivers": sorted(replay["drivers"].keys()),
        }
    except Exception as e:
        logger.error(f"Failed to prepare replay metadata: {e}")
        return {"error": str(e)}


@app.websocket("/ws/telemetry")
async def websocket_telemetry(websocket: WebSocket):
    """
    A persistent WebSocket connection streaming synchronized telemetry and alerts.
    """
    await websocket.accept()
    logger.info("Client connected to telemetry stream.")
    
    # Wait for the client to send a configuration message to start streaming
    try:
        config_msg = await websocket.receive_text()
        config = json.loads(config_msg)
        
        mode = config.get("mode", "live") # defaults to live
        raw_session_key = config.get("session_key", 9158)
        session_key = int(raw_session_key) if str(raw_session_key).isdigit() else 9158
        delay_seconds = float(config.get("delay_seconds", 0.0))
        playback_speed = float(config.get("playback_speed", 5.0)) # Default 5x speed for historical
        target_fps = max(8.0, min(60.0, float(config.get("target_fps", 24.0))))
        enable_incidents = bool(config.get("enable_incidents", False))
        compact_mode = bool(config.get("compact_mode", True))
        timeline_mode = bool(config.get("timeline_mode", True))
        refresh_replay = bool(config.get("refresh_replay", False))
        
        driver_number = config.get("driver_number", 1) # Must provide a single driver to draw the trace map
        session_start = config.get("session_start")
        resume_from = config.get("resume_from")
        
        logger.info(f"Client requested config: {config}")

        # Historical replay path: precompute a fixed timeline once, then play by frame index.
        if mode != "live" and timeline_mode:
            await websocket.send_json({"type": "status", "state": "preparing_replay"})

            replay = await asyncio.to_thread(
                _get_or_build_replay_timeline,
                session_key,
                int(round(target_fps)),
                refresh_replay,
            )
            start_dt = replay["date_start"]
            fps = replay["fps"]
            num_frames = replay["num_frames"]
            timeline = replay["timeline"]
            drivers = replay["drivers"]
            frame_dt = replay["frame_dt"]

            resume_dt = _parse_iso_datetime(resume_from)
            session_start_dt = _parse_iso_datetime(session_start)
            cursor_dt = resume_dt or session_start_dt or start_dt
            cursor_offset = (cursor_dt - start_dt).total_seconds()
            start_idx = int(max(0, round((cursor_offset - replay["timeline_start_offset"]) / frame_dt)))
            if start_idx >= num_frames:
                start_idx = max(0, num_frames - 1)

            await websocket.send_json({
                "type": "status",
                "state": "replay_ready",
                "fps": fps,
                "num_frames": num_frames,
                "start_index": start_idx,
                "duration_seconds": replay["duration_seconds"],
                "replay_start_date": replay["replay_start_date"].isoformat().replace("+00:00", "Z"),
                "replay_end_date": replay["replay_end_date"].isoformat().replace("+00:00", "Z"),
            })

            for idx in range(start_idx, num_frames):
                now_dt = start_dt + timedelta(seconds=float(timeline[idx]))
                date_str = now_dt.isoformat().replace("+00:00", "Z")
                packets = []
                for dn, series in drivers.items():
                    x_val = float(series["x"][idx])
                    y_val = float(series["y"][idx])
                    if not np.isfinite(x_val) or not np.isfinite(y_val):
                        continue
                    speed_val = float(series["speed"][idx]) if "speed" in series else None
                    throttle_val = float(series["throttle"][idx]) if "throttle" in series else None
                    brake_val = float(series["brake"][idx]) if "brake" in series else None
                    gear_val = int(series["gear"][idx]) if "gear" in series else None
                    rpm_val = float(series["rpm"][idx]) if "rpm" in series else None
                    packets.append({
                        "driver_number": int(dn),
                        "x": x_val,
                        "y": y_val,
                        "date": date_str,
                        "speed": speed_val if speed_val is not None and np.isfinite(speed_val) else None,
                        "throttle": throttle_val if throttle_val is not None and np.isfinite(throttle_val) else None,
                        "brake": brake_val if brake_val is not None and np.isfinite(brake_val) else None,
                        "gear": gear_val if gear_val is not None and gear_val >= 0 else None,
                        "rpm": int(round(rpm_val)) if rpm_val is not None and np.isfinite(rpm_val) else None,
                    })

                await websocket.send_json({
                    "type": "telemetry_batch",
                    "date": date_str,
                    "packets": packets,
                })

                if idx < num_frames - 1:
                    await asyncio.sleep((1.0 / fps) / max(0.1, playback_speed))

            return

        # Initialize the appropriate data source
        if mode == "live":
            source = TelemetryStreamer()
            raw_stream = source.get_stream()
            sync_delay = delay_seconds
        else:
            source = HistoricalFetcher(
                session_key=session_key,
                driver_number=driver_number,
                session_start=session_start,
                resume_from=resume_from,
            )
            raw_stream = source.get_stream(playback_speed=playback_speed)
            sync_delay = 0.0

        sync_engine = SyncEngine(delay_seconds=sync_delay)
        agent = IncidentAgent() if enable_incidents else None

        # Start ingesting
        ingestion_task = asyncio.create_task(sync_engine.ingest_stream(raw_stream))
        synced_stream = sync_engine.sync_generator()

        # Iterate synced_stream once, evaluating incidents inline
        async def forward_data():
            loop = asyncio.get_running_loop()
            frame_interval = 1.0 / target_fps
            last_flush = loop.time()
            latest_by_driver = {}
            incident_queue = []
            max_packet_date = None

            async for packet in synced_stream:
                latest_by_driver[packet.driver_number] = packet
                max_packet_date = packet.date

                if agent is not None:
                    alerts = agent.evaluate(packet)
                    incident_queue.extend(alerts)

                now = loop.time()
                if now - last_flush >= frame_interval:
                    if latest_by_driver:
                        if compact_mode:
                            payload = {
                                "type": "telemetry_batch",
                                "date": max_packet_date.isoformat().replace("+00:00", "Z") if max_packet_date else None,
                                "packets": [
                                    {
                                        "driver_number": p.driver_number,
                                        "x": p.x,
                                        "y": p.y,
                                        "date": p.date.isoformat().replace("+00:00", "Z"),
                                    }
                                    for p in latest_by_driver.values()
                                ],
                            }
                            await websocket.send_json(payload)
                        else:
                            for emit_packet in latest_by_driver.values():
                                data = emit_packet.model_dump(mode='json')
                                data["type"] = "telemetry"
                                await websocket.send_json(data)

                        latest_by_driver.clear()
                        max_packet_date = None

                    if incident_queue:
                        for alert in incident_queue:
                            alert_data = alert.model_dump(mode='json')
                            alert_data["type"] = "incident"
                            await websocket.send_json(alert_data)
                        incident_queue.clear()

                    last_flush = now

            # Flush any remaining packets at stream end
            if latest_by_driver:
                if compact_mode:
                    payload = {
                        "type": "telemetry_batch",
                        "date": max_packet_date.isoformat().replace("+00:00", "Z") if max_packet_date else None,
                        "packets": [
                            {
                                "driver_number": p.driver_number,
                                "x": p.x,
                                "y": p.y,
                                "date": p.date.isoformat().replace("+00:00", "Z"),
                            }
                            for p in latest_by_driver.values()
                        ],
                    }
                    await websocket.send_json(payload)
                else:
                    for emit_packet in latest_by_driver.values():
                        data = emit_packet.model_dump(mode='json')
                        data["type"] = "telemetry"
                        await websocket.send_json(data)
                    
        # Run forwarder
        telemetry_task = asyncio.create_task(forward_data())
        
        # Wait until the client disconnects or an error occurs
        await telemetry_task

    except WebSocketDisconnect:
        logger.info("Client disconnected.")
    except Exception as e:
        logger.error(f"WebSocket error: {e}")
    finally:
        # Cleanup tasks
        if 'ingestion_task' in locals():
            ingestion_task.cancel()
        if 'telemetry_task' in locals():
            telemetry_task.cancel()
        if 'incident_task' in locals():
            incident_task.cancel()
        logger.info("Stream tasks cleaned up.")

if __name__ == "__main__":
    import uvicorn
    # Standard entry point for running locally
    uvicorn.run("server:app", host="0.0.0.0", port=8000, reload=True)
