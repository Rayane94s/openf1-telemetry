"""
Offline Track Data Generator
=============================
Combines GeoJSON circuit outlines (accurate 2D shape) with
OpenF1 location data (z elevation) to produce pre-baked track
JSON files for instant 2D/3D rendering.

Usage:
    python scripts/generate_tracks.py

Output:
    data/tracks/circuit_{circuit_key}.json  (one per circuit)
"""

import json
import math
import os
import sys
import time
import requests
import numpy as np
from datetime import datetime, timedelta, timezone
from typing import List, Tuple, Dict, Optional

# ---------------------
# Configuration
# ---------------------
GEOJSON_URL = "https://raw.githubusercontent.com/bacinger/f1-circuits/master/f1-circuits.geojson"
OPENF1_BASE = "https://api.openf1.org/v1"
OUTPUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "tracks")
REQUEST_DELAY = 0.5  # seconds between API calls to avoid rate limiting


def api_get(url: str, retries: int = 3) -> Optional[list]:
    """Make a GET request to the OpenF1 API with retries."""
    for attempt in range(retries):
        try:
            resp = requests.get(url, headers={"User-Agent": "OpenF1-TrackGen/1.0"}, timeout=30)
            if resp.status_code == 200:
                return resp.json()
            print(f"    API returned {resp.status_code} for {url}")
        except Exception as e:
            print(f"    Request error (attempt {attempt + 1}): {e}")
        time.sleep(REQUEST_DELAY * (attempt + 1))
    return None


# ---------------------
# GeoJSON Handling
# ---------------------
def download_geojson() -> dict:
    """Download the f1-circuits GeoJSON file from GitHub."""
    print("📥 Downloading GeoJSON circuit data...")
    resp = requests.get(GEOJSON_URL, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    print(f"   Found {len(data['features'])} circuits in GeoJSON")
    return data


# ---------------------
# OpenF1 Session Discovery
# ---------------------
def fetch_recent_sessions() -> List[dict]:
    """Fetch all recent race sessions from OpenF1."""
    all_sessions = []
    for year in [2024, 2023]:
        data = api_get(f"{OPENF1_BASE}/sessions?year={year}&session_name=Race")
        if data:
            all_sessions.extend(data)
        time.sleep(REQUEST_DELAY)
    print(f"   Found {len(all_sessions)} recent race sessions")
    return all_sessions


def match_circuit_to_session(location: str, circuit_name: str, sessions: List[dict]) -> Optional[dict]:
    """Find the best matching OpenF1 session for a GeoJSON circuit."""
    # Manual overrides for known mismatches between GeoJSON and OpenF1 location names
    LOCATION_OVERRIDES = {
        "singapore": "marina bay",
        "montreal": "montréal",
        "sao paulo": "são paulo",
        "le castellet": "le castellet",
    }

    location_lower = location.lower().strip()
    name_lower = circuit_name.lower().strip()

    # Check if there's a manual override for this location
    override = LOCATION_OVERRIDES.get(location_lower)

    for session in sessions:
        s_location = session.get("location", "").lower().strip()
        s_circuit = session.get("circuit_short_name", "").lower().strip()

        # Direct location match
        if s_location == location_lower:
            return session
        # Override match
        if override and s_location == override:
            return session
        # Circuit name contains match
        if s_circuit and (s_circuit in name_lower or name_lower in s_circuit):
            return session
        # Circuit short name matches location
        if s_circuit and (s_circuit == location_lower or (override and s_circuit == override)):
            return session
        # Location substring match
        if location_lower in s_location or s_location in location_lower:
            return session

    return None


# ---------------------
# OpenF1 Location Data
# ---------------------
def fetch_first_lap_locations(session_key: int) -> List[dict]:
    """Fetch location data for the first ~90 seconds of a race (roughly one lap)."""
    # Get session info for start time
    session_data = api_get(f"{OPENF1_BASE}/sessions?session_key={session_key}")
    if not session_data:
        return []

    start_str = session_data[0].get("date_start")
    if not start_str:
        return []

    # Parse start time, add buffer for formation lap completion + first racing lap
    start_dt = datetime.fromisoformat(start_str.replace("Z", "+00:00"))
    # Skip first ~60s (formation lap end / lights out) and grab next 120s
    fetch_start = start_dt + timedelta(seconds=60)
    fetch_end = start_dt + timedelta(seconds=240)

    time.sleep(REQUEST_DELAY)
    url = (
        f"{OPENF1_BASE}/location?session_key={session_key}"
        f"&date>{fetch_start.strftime('%Y-%m-%dT%H:%M:%S')}"
        f"&date<{fetch_end.strftime('%Y-%m-%dT%H:%M:%S')}"
    )
    data = api_get(url)
    if not data:
        return []

    # Filter out records with null coordinates
    valid = [d for d in data if d.get("x") is not None and d.get("y") is not None]
    print(f"    Fetched {len(valid)} valid location points from session {session_key}")
    return valid


def extract_driver_path(locations: List[dict]) -> Tuple[List[List[float]], List[float]]:
    """
    Extract the cleanest single-driver path with z data.
    Picks the driver with the most points for best coverage.
    """
    by_driver = {}
    for loc in locations:
        dn = loc["driver_number"]
        if dn not in by_driver:
            by_driver[dn] = []
        by_driver[dn].append(loc)

    if not by_driver:
        return [], []

    # Pick driver with most data points
    best_driver = max(by_driver.keys(), key=lambda d: len(by_driver[d]))
    driver_locs = sorted(by_driver[best_driver], key=lambda l: l["date"])

    path_xy = [[float(l["x"]), float(l["y"])] for l in driver_locs]
    path_z = [float(l.get("z", 0)) for l in driver_locs]

    return path_xy, path_z


def average_z_across_drivers(locations: List[dict], reference_path: List[List[float]]) -> List[float]:
    """
    Average z values from all drivers at each track position.
    Uses nearest-neighbor matching against the reference path.
    """
    # Build a simple spatial lookup from all location data
    all_z_at_pos = [[] for _ in range(len(reference_path))]

    for loc in locations:
        x, y = float(loc["x"]), float(loc["y"])
        z = float(loc.get("z", 0))

        # Find nearest reference path point
        min_dist = float("inf")
        min_idx = 0
        for i, rp in enumerate(reference_path):
            dist = (x - rp[0]) ** 2 + (y - rp[1]) ** 2
            if dist < min_dist:
                min_dist = dist
                min_idx = i
        all_z_at_pos[min_idx].append(z)

    # Average z at each position, fall back to nearest non-empty
    averaged = []
    for zs in all_z_at_pos:
        if zs:
            averaged.append(sum(zs) / len(zs))
        else:
            averaged.append(None)

    # Fill None gaps with nearest known value
    for i in range(len(averaged)):
        if averaged[i] is None:
            # Search left and right
            for offset in range(1, len(averaged)):
                left = (i - offset) % len(averaged)
                right = (i + offset) % len(averaged)
                if averaged[left] is not None:
                    averaged[i] = averaged[left]
                    break
                if averaged[right] is not None:
                    averaged[i] = averaged[right]
                    break
            if averaged[i] is None:
                averaged[i] = 0.0

    return averaged


# ---------------------
# Path Geometry Utilities
# ---------------------
def compute_arc_lengths(points: List[List[float]]) -> List[float]:
    """Compute normalized cumulative arc lengths for a 2D path."""
    dists = [0.0]
    for i in range(1, len(points)):
        dx = points[i][0] - points[i - 1][0]
        dy = points[i][1] - points[i - 1][1]
        dists.append(dists[-1] + math.sqrt(dx * dx + dy * dy))

    total = dists[-1]
    if total == 0:
        return [0.0] * len(points)
    return [d / total for d in dists]


def resample_path_2d(points: List[List[float]], n_samples: int = 300) -> List[List[float]]:
    """Resample a 2D path at uniform arc-length intervals."""
    arcs = compute_arc_lengths(points)
    targets = [i / (n_samples - 1) for i in range(n_samples)]
    resampled = []
    j = 0

    for t in targets:
        while j < len(arcs) - 1 and arcs[j + 1] < t:
            j += 1
        if j >= len(arcs) - 1:
            resampled.append(list(points[-1]))
        else:
            frac = 0.0
            if arcs[j + 1] != arcs[j]:
                frac = (t - arcs[j]) / (arcs[j + 1] - arcs[j])
            p = [
                points[j][0] + frac * (points[j + 1][0] - points[j][0]),
                points[j][1] + frac * (points[j + 1][1] - points[j][1]),
            ]
            resampled.append(p)

    return resampled


# ---------------------
# Alignment & Transform
# ---------------------
def find_best_circular_alignment(
    geo_resampled: np.ndarray, of1_resampled: np.ndarray
) -> Tuple[int, bool]:
    """
    Find the best circular shift + direction that aligns two resampled paths.
    Both should be centered and scaled to unit RMS before calling.
    Returns (shift, is_reversed).
    """
    n = len(geo_resampled)
    best_error = float("inf")
    best_shift = 0
    best_reverse = False

    # Center and normalize
    geo_c = geo_resampled - geo_resampled.mean(axis=0)
    of1_c = of1_resampled - of1_resampled.mean(axis=0)
    geo_s = np.sqrt(np.mean(geo_c ** 2))
    of1_s = np.sqrt(np.mean(of1_c ** 2))
    if geo_s > 0:
        geo_n = geo_c / geo_s
    else:
        geo_n = geo_c
    if of1_s > 0:
        of1_n = of1_c / of1_s
    else:
        of1_n = of1_c

    step = max(1, n // 60)  # Test ~60 shifts

    for reverse in [False, True]:
        path = np.flip(of1_n, axis=0) if reverse else of1_n.copy()
        for shift in range(0, n, step):
            shifted = np.roll(path, shift, axis=0)
            error = np.sum((geo_n - shifted) ** 2)
            if error < best_error:
                best_error = error
                best_shift = shift
                best_reverse = reverse

    return best_shift, best_reverse


def fit_affine_transform(src: np.ndarray, dst: np.ndarray) -> Dict[str, float]:
    """
    Fit affine transform: dst = A @ src + t
    src, dst: Nx2 arrays
    Returns dict with {a, b, tx, c, d, ty} such that:
        dst_x = a * src_x + b * src_y + tx
        dst_y = c * src_x + d * src_y + ty
    """
    n = len(src)
    A = np.column_stack([src, np.ones(n)])  # Nx3

    # Solve for x and y independently
    params_x, _, _, _ = np.linalg.lstsq(A, dst[:, 0], rcond=None)
    params_y, _, _, _ = np.linalg.lstsq(A, dst[:, 1], rcond=None)

    return {
        "a": float(params_x[0]),
        "b": float(params_x[1]),
        "tx": float(params_x[2]),
        "c": float(params_y[0]),
        "d": float(params_y[1]),
        "ty": float(params_y[2]),
    }


def apply_transform(points: List[List[float]], transform: Dict[str, float]) -> List[List[float]]:
    """Apply affine transform to a list of 2D points."""
    result = []
    a, b, tx = transform["a"], transform["b"], transform["tx"]
    c, d, ty = transform["c"], transform["d"], transform["ty"]
    for p in points:
        x = a * p[0] + b * p[1] + tx
        y = c * p[0] + d * p[1] + ty
        result.append([x, y])
    return result


def interpolate_z_for_points(
    transformed_points: List[List[float]],
    of1_path: List[List[float]],
    of1_z: List[float],
) -> List[float]:
    """
    Assign z values to transformed track points using nearest-neighbor
    interpolation against the OpenF1 location path.
    """
    z_values = []
    for tp in transformed_points:
        min_dist = float("inf")
        min_z = 0.0
        for j, op in enumerate(of1_path):
            dist = (tp[0] - op[0]) ** 2 + (tp[1] - op[1]) ** 2
            if dist < min_dist:
                min_dist = dist
                min_z = of1_z[j]
        z_values.append(min_z)
    return z_values


# ---------------------
# Main Generator
# ---------------------
def process_circuit(
    feature: dict, sessions: List[dict]
) -> Optional[dict]:
    """Process a single GeoJSON circuit feature into a track data dict."""
    props = feature["properties"]
    name = props["Name"]
    location = props["Location"]
    altitude = props.get("altitude", 0)
    geom = feature["geometry"]

    # Only handle LineString geometries
    if geom["type"] != "LineString":
        print(f"  ⚠ Skipping {name}: geometry type is {geom['type']}, not LineString")
        return None

    geo_points = [[c[0], c[1]] for c in geom["coordinates"]]  # [lon, lat]
    print(f"  GeoJSON: {len(geo_points)} points")

    # Find matching OpenF1 session
    session = match_circuit_to_session(location, name, sessions)
    if not session:
        print(f"  ⚠ No matching OpenF1 session. Saving with flat z={altitude}.")
        return {
            "name": name,
            "location": location,
            "circuit_key": None,
            "coordinate_space": "geojson",
            "points": [{"x": round(p[0], 6), "y": round(p[1], 6), "z": float(altitude)} for p in geo_points],
            "transform": None,
        }

    circuit_key = session.get("circuit_key")
    session_key = session["session_key"]
    print(f"  Matched session: {session_key} (circuit_key={circuit_key}, {session.get('location')})")

    # Fetch first-lap location data
    locations = fetch_first_lap_locations(session_key)
    if len(locations) < 20:
        print(f"  ⚠ Insufficient location data ({len(locations)} points). Flat z fallback.")
        return {
            "name": name,
            "location": location,
            "circuit_key": circuit_key,
            "coordinate_space": "geojson",
            "points": [{"x": round(p[0], 6), "y": round(p[1], 6), "z": float(altitude)} for p in geo_points],
            "transform": None,
        }

    # Extract single driver's path for alignment
    of1_path, of1_z = extract_driver_path(locations)
    if len(of1_path) < 20:
        print(f"  ⚠ Driver path too short ({len(of1_path)} points). Skipping.")
        return None

    print(f"  OpenF1 path: {len(of1_path)} points from driver with most coverage")

    # Resample both paths to same number of points for alignment
    n_samples = min(300, len(geo_points), len(of1_path))
    geo_resampled = resample_path_2d(geo_points, n_samples)
    of1_resampled = resample_path_2d(of1_path, n_samples)

    geo_arr = np.array(geo_resampled)
    of1_arr = np.array(of1_resampled)

    # Find best circular alignment
    best_shift, best_reverse = find_best_circular_alignment(geo_arr, of1_arr)
    print(f"  Alignment: shift={best_shift}, reversed={best_reverse}")

    # Apply alignment to OpenF1 resampled points
    aligned_of1 = of1_arr.copy()
    if best_reverse:
        aligned_of1 = np.flip(aligned_of1, axis=0)
    aligned_of1 = np.roll(aligned_of1, best_shift, axis=0)

    # Fit affine transform: GeoJSON (lon, lat) → OpenF1 (x, y)
    transform = fit_affine_transform(geo_arr, aligned_of1)

    # Compute transform quality (residual)
    predicted = np.column_stack([
        transform["a"] * geo_arr[:, 0] + transform["b"] * geo_arr[:, 1] + transform["tx"],
        transform["c"] * geo_arr[:, 0] + transform["d"] * geo_arr[:, 1] + transform["ty"],
    ])
    residual = np.sqrt(np.mean((predicted - aligned_of1) ** 2))
    print(f"  Transform residual (RMS): {residual:.1f} units")

    # Transform original GeoJSON points → OpenF1 coordinate space
    transformed = apply_transform(geo_points, transform)

    # Interpolate z values from ALL drivers' data (averaged)
    z_values = average_z_across_drivers(locations, of1_path)
    # Now interpolate z for each transformed GeoJSON point using the reference path
    track_z = interpolate_z_for_points(transformed, of1_path, z_values)

    # Build output
    track_data = {
        "name": name,
        "location": location,
        "circuit_key": circuit_key,
        "session_key_reference": session_key,
        "coordinate_space": "openf1",
        "transform_residual_rms": round(float(residual), 2),
        "points": [
            {
                "x": round(transformed[i][0], 1),
                "y": round(transformed[i][1], 1),
                "z": round(track_z[i], 1),
            }
            for i in range(len(transformed))
        ],
        "transform": {k: round(v, 10) for k, v in transform.items()},
    }

    return track_data


def main():
    os.makedirs(OUTPUT_DIR, exist_ok=True)

    # Step 1: Download GeoJSON
    geojson = download_geojson()

    # Step 2: Fetch recent sessions from OpenF1
    print("\n📡 Fetching recent OpenF1 sessions...")
    sessions = fetch_recent_sessions()
    if not sessions:
        print("❌ No sessions found. Check API connectivity.")
        sys.exit(1)

    # Step 3: Process each circuit
    processed = 0
    skipped = 0

    for feature in geojson["features"]:
        name = feature["properties"]["Name"]
        print(f"\n🏎️  {name}")

        track_data = process_circuit(feature, sessions)
        if track_data is None:
            skipped += 1
            continue

        # Save using circuit_key if available, else location-based name
        if track_data.get("circuit_key"):
            filename = f"circuit_{track_data['circuit_key']}.json"
        else:
            slug = track_data["location"].lower().replace(" ", "-").replace("'", "")
            filename = f"{slug}.json"

        filepath = os.path.join(OUTPUT_DIR, filename)
        with open(filepath, "w") as f:
            json.dump(track_data, f, indent=2)

        print(f"  ✅ Saved {filename} ({len(track_data['points'])} points)")
        processed += 1

    # Also create an index file mapping circuit_key → filename
    index = {}
    for fname in os.listdir(OUTPUT_DIR):
        if fname.endswith(".json") and fname != "index.json":
            with open(os.path.join(OUTPUT_DIR, fname)) as f:
                data = json.load(f)
                key = data.get("circuit_key")
                if key:
                    index[str(key)] = {
                        "filename": fname,
                        "name": data["name"],
                        "location": data["location"],
                    }

    with open(os.path.join(OUTPUT_DIR, "index.json"), "w") as f:
        json.dump(index, f, indent=2)

    print(f"\n🏁 Done! Processed {processed} circuits, skipped {skipped}.")
    print(f"   Output: {OUTPUT_DIR}")


if __name__ == "__main__":
    main()
