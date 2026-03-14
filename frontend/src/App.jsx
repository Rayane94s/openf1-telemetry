import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import { useOpenF1 } from './hooks/useOpenF1';
import { fetchApiJson } from './lib/api';
import TrackMap from './components/TrackMap';
import LandingPage from './components/LandingPage';
import ErrorBoundary from './components/ErrorBoundary';
import SpeedTrace from './components/SpeedTrace';
import RadioPanel from './components/RadioPanel';
import RadioContextReplay from './components/RadioContextReplay';
import RaceControlFeed from './components/RaceControlFeed';
import DriverInsightCard from './components/DriverInsightCard';
import { Thermometer, CloudRain, Clock, Sun, Droplets, Wind, RotateCcw } from 'lucide-react';

function formatTrackTime(isoString, gmtOffset) {
  if (!isoString || !gmtOffset) return '—';
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return '—';
    const parts = String(gmtOffset).split(':').map(Number);
    const offsetMs = (parts[0] * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0)) * 1000;
    const trackDate = new Date(date.getTime() + offsetMs);
    return trackDate.toISOString().substr(11, 8);
  } catch (e) {
    return '—';
  }
}

function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor((ms || 0) / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function toFiniteNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function buildTrackModel(rawPoints) {
  const points = (rawPoints || [])
    .map((p) => ({ x: toFiniteNumber(p?.x), y: toFiniteNumber(p?.y) }))
    .filter((p) => p.x !== null && p.y !== null);
  if (points.length < 3) return null;

  const cumulative = [0];
  for (let i = 1; i < points.length; i += 1) {
    cumulative.push(cumulative[i - 1] + dist(points[i], points[i - 1]));
  }
  const total = cumulative[cumulative.length - 1];
  if (!Number.isFinite(total) || total <= 0) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);

  return { points, cumulative, total, span };
}

function nearestTrackProgress(trackModel, x, y, previousState = {}) {
  if (!trackModel || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const previousProgress = Number.isFinite(previousState?.progress) ? previousState.progress : null;
  const previousSegmentIndex = Number.isFinite(previousState?.segmentIndex) ? previousState.segmentIndex : null;
  const points = trackModel.points;
  const maxSegIndex = points.length - 2;
  if (maxSegIndex < 0) return null;

  const evalSegment = (i) => {
    if (i < 0 || i >= points.length - 1) return null;
    const a = points[i];
    const b = points[i + 1];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    if (len2 <= 1e-9) return null;
    const t = Math.max(0, Math.min(1, (((x - a.x) * vx) + ((y - a.y) * vy)) / len2));
    const px = a.x + vx * t;
    const py = a.y + vy * t;
    const dx = x - px;
    const dy = y - py;
    const d2 = dx * dx + dy * dy;
    const segLen = Math.sqrt(len2);
    const progress = trackModel.cumulative[i] + segLen * t;
    return { i, progress, d2 };
  };

  let best = null;
  let bestScore = Infinity;

  // Lock onto neighboring segments first for temporal continuity.
  const localRadius = 56;
  const lockDistance = Math.max(35, trackModel.span * 0.02);
  if (previousSegmentIndex !== null) {
    for (let d = -localRadius; d <= localRadius; d += 1) {
      const i = (previousSegmentIndex + d + (maxSegIndex + 1)) % (maxSegIndex + 1);
      const candidate = evalSegment(i);
      if (!candidate) continue;
      if (candidate.d2 < bestScore) {
        bestScore = candidate.d2;
        best = candidate;
      }
    }
    if (best && best.d2 <= lockDistance * lockDistance) {
      return best;
    }
    best = null;
    bestScore = Infinity;
  }

  for (let i = 0; i < points.length - 1; i += 1) {
    const candidate = evalSegment(i);
    if (!candidate) continue;
    let score = candidate.d2;
    if (Number.isFinite(previousProgress)) {
      const raw = Math.abs(candidate.progress - previousProgress);
      const circularDelta = Math.min(raw, trackModel.total - raw);
      score += circularDelta * circularDelta * 0.0035;
    }
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  if (best && Number.isFinite(best.progress)) return best;
  return null;
}

function App() {
  const {
    isConnected,
    isPreparingReplay,
    metadata,
    raceInfo,
    trackOutline,
    telemetry,
    radioMessages,
    replayCursor,
    replayElapsedMs,
    replayDurationMs,
    config,
    setConfig,
    toggleConnection,
    restartConnection,
    clearData,
    replayStartDate,
  } = useOpenF1();

  const [showLanding, setShowLanding] = useState(true);
  const [showDriverLabels, setShowDriverLabels] = useState(true);
  const [leaderboard, setLeaderboard] = useState([]);
  const [selectedDriver, setSelectedDriver] = useState(null);
  const [compareDriver, setCompareDriver] = useState(null);
  const [hoveredDriver, setHoveredDriver] = useState(null);
  const [activeRadioContext, setActiveRadioContext] = useState(null);
  const [activeRadioDriver, setActiveRadioDriver] = useState(null);
  const [currentLap, setCurrentLap] = useState(1);
  const [gapMode, setGapMode] = useState('LEADER'); // 'LEADER' vs 'INTERVAL'
  const [stintsData, setStintsData] = useState({});
  const [lapsData, setLapsData] = useState({});
  const [pitData, setPitData] = useState({});
  const [positionData, setPositionData] = useState({});
  const [raceControl, setRaceControl] = useState([]);
  const [totalLaps, setTotalLaps] = useState(null);
  const progressStateRef = useRef({ cursorMs: null, byDriver: {} });
  const gapStateRef = useRef({});
  const rankStateRef = useRef({});
  const rowRefs = useRef({});
  const rowTopsRef = useRef(new Map());
  const rowAnimationsRef = useRef(new Map());

  const driverMetaByNumber = useMemo(() => {
    const out = {};
    for (const d of metadata?.drivers || []) {
      const key = String(d.driver_number);
      out[key] = {
        abbr: d?.name_acronym || key,
        fullName: d?.full_name || `Driver ${key}`,
        color: d?.team_colour ? `#${d.team_colour}` : '#7a7a7a',
        teamName: d?.team_name || 'Independent',
        headshot: d?.headshot_url,
        countryCode: d?.country_code,
        number: d?.driver_number,
      };
    }
    return out;
  }, [metadata]);

  const trackModel = useMemo(
    () => buildTrackModel(trackOutline?.points || []),
    [trackOutline]
  );

  // Fetch race enrichment data when session starts and periodically for live
  useEffect(() => {
    if (showLanding || !config.session_key) return;
    const isLive = config.session_key === 'latest' || config.mode === 'live';
    const sk = isLive ? 'latest' : config.session_key;
    
    let isSubscribed = true;
    const load = async () => {
      try {
        const [stints, laps, pit, pos, ctrl] = await Promise.allSettled([
          fetchApiJson(`/stints?session_key=${sk}`),
          fetchApiJson(`/laps?session_key=${sk}`),
          fetchApiJson(`/pit?session_key=${sk}`),
          fetchApiJson(`/positions?session_key=${sk}`),
          fetchApiJson(`/race-control?session_key=${sk}`),
        ]);
        if (!isSubscribed) return;
        if (stints.status === 'fulfilled') setStintsData(stints.value?.stints || {});
        if (laps.status === 'fulfilled') setLapsData(laps.value?.laps || {});
        if (pit.status === 'fulfilled') setPitData(pit.value?.pit_stops || {});
        if (pos.status === 'fulfilled') setPositionData(pos.value?.positions || {});
        if (ctrl.status === 'fulfilled') setRaceControl(ctrl.value?.messages || []);
      } catch (e) {
        console.warn('[App] Failed to load enrichment data:', e);
      }
    };

    load();

    // Poll every 15s ONLY if live
    if (isLive) {
      const timer = setInterval(load, 15000);
      return () => { isSubscribed = false; clearInterval(timer); };
    }
    return () => { isSubscribed = false; };
  }, [showLanding, config.session_key, config.mode]); // REMOVED isConnected to prevent seek-hammering

  // Fetch total laps from circuit data
  useEffect(() => {
    if (!raceInfo?.session?.circuit_short_name) return;
    const circuit = raceInfo.session.circuit_short_name;
    fetchApiJson(`/total-laps?circuit=${encodeURIComponent(circuit)}`)
      .then(data => { if (data?.total_laps) setTotalLaps(data.total_laps); })
      .catch(() => {});
  }, [raceInfo?.session?.circuit_short_name]);

  // Compute current tire compound per driver based on current lap
  const currentTires = useMemo(() => {
    const tires = {};
    for (const [dn, stints] of Object.entries(stintsData)) {
      if (!Array.isArray(stints) || stints.length === 0) continue;
      // Find the stint that covers the current lap
      let current = stints[stints.length - 1]; // default to last stint
      for (const s of stints) {
        if (currentLap >= s.lap_start && (s.lap_end == null || currentLap <= s.lap_end)) {
          current = s;
          break;
        }
      }
      tires[String(dn)] = current?.compound || 'UNKNOWN';
    }
    return tires;
  }, [stintsData, currentLap]);

  // Compute fastest lap holder
  const fastestLapDriver = useMemo(() => {
    let bestTime = Infinity;
    let bestDriver = null;
    for (const [dn, laps] of Object.entries(lapsData)) {
      if (!Array.isArray(laps)) continue;
      for (const lap of laps) {
        if (lap.lap_duration && lap.lap_duration > 0 && lap.lap_duration < bestTime && !lap.is_pit_out_lap) {
          bestTime = lap.lap_duration;
          bestDriver = String(dn);
        }
      }
    }
    return bestDriver;
  }, [lapsData]);

  // Compute pit stop count per driver
  const pitCounts = useMemo(() => {
    const counts = {};
    for (const [dn, stops] of Object.entries(pitData)) {
      // Filter out lap 1 pit (grid start) - only count actual mid-race stops
      const realStops = Array.isArray(stops) ? stops.filter(s => s.lap_number > 1 && s.lap_number <= currentLap) : [];
      counts[String(dn)] = realStops.length;
    }
    return counts;
  }, [pitData, currentLap]);

  // Compute pit stop count per driver → tire compound tally
  const stintsTally = useMemo(() => {
    const COMPOUND_MAP = { SOFT: 'S', MEDIUM: 'M', HARD: 'H', WET: 'W', INTERMEDIATE: 'I', UNKNOWN: '?' };
    const COMPOUND_COLORS = { S: '#ef4444', M: '#eab308', H: '#f0f0f5', W: '#3b82f6', I: '#22c55e' };
    const tallies = {};
    for (const [dn, stints] of Object.entries(stintsData)) {
      if (!Array.isArray(stints) || stints.length === 0) continue;
      // Only show stints up to current lap
      const relevant = stints.filter(s => s.lap_start <= currentLap);
      tallies[String(dn)] = relevant.map(s => {
        const letter = COMPOUND_MAP[s.compound] || '?';
        const color = COMPOUND_COLORS[letter] || '#888';
        return { letter, color };
      });
    }
    return tallies;
  }, [stintsData, currentLap]);

  const handleStartLive = () => {
    if (isConnected) toggleConnection();
    clearData();
    setStintsData({});
    setLapsData({});
    setPitData({});
    setPositionData({});
    setRaceControl([]);
    setConfig((c) => ({
      ...c,
      mode: 'live',
      session_key: 'latest',
      session_start: null,
      resume_from: null,
    }));
    setShowLanding(false);
  };

  const handleStartReplay = (sessionKey, sessionStart = null) => {
    if (isConnected) toggleConnection();
    clearData();
    setStintsData({});
    setLapsData({});
    setPitData({});
    setPositionData({});
    setRaceControl([]);
    setConfig((c) => ({
      ...c,
      mode: 'historical',
      session_key: sessionKey,
      session_start: sessionStart,
      resume_from: sessionStart,
    }));
    setShowLanding(false);
  };

  const handleBack = () => {
    if (isConnected) toggleConnection();
    clearData();
    setStintsData({});
    setLapsData({});
    setPitData({});
    setPositionData({});
    setRaceControl([]);
    setShowLanding(true);
  };

  const handleStartPause = () => {
    if (config.mode !== 'historical') {
      toggleConnection();
      return;
    }

    if (isConnected) {
      if (replayCursor) {
        setConfig((c) => ({ ...c, resume_from: replayCursor }));
      }
      toggleConnection();
      return;
    }

    const resumeFrom = replayCursor || config.resume_from || config.session_start || null;
    const nextConfig = { ...config, resume_from: resumeFrom };
    setConfig(nextConfig);
    toggleConnection(nextConfig);
  };

  const applyPlaybackSpeed = useCallback((speedValue) => {
    if (config.mode !== 'historical') return;
    const safeSpeed = Math.max(0.5, Math.min(8, speedValue));
    const resumeFrom = replayCursor || config.resume_from || config.session_start || null;
    const nextConfig = {
      ...config,
      playback_speed: safeSpeed,
      resume_from: resumeFrom,
    };
    setConfig(nextConfig);
    if (isConnected) {
      restartConnection(nextConfig);
    }
  }, [config, replayCursor, isConnected, restartConnection, setConfig]);

  const handleSeek = useCallback((newElapsedMs) => {
    if (config.mode !== 'historical') return;
    const startMs = Date.parse(replayStartDate || config.session_start);
    if (Number.isNaN(startMs)) return;
    const targetDate = new Date(startMs + newElapsedMs);
    const resumeFrom = targetDate.toISOString()
        .replace(/\.\d{3}Z$/, 'Z'); // Match format expected by openf1

    const nextConfig = {
      ...config,
      resume_from: resumeFrom,
    };
    setConfig(nextConfig);
    if (isConnected) {
      restartConnection(nextConfig);
    } else {
      // If we seek while paused, we just want to update the configs resume_from, 
      // so when they hit play it resumes from there. We visually can't scrub seamlessly while offline.
    }
  }, [config, replayStartDate, isConnected, restartConnection, setConfig]);
  useEffect(() => {
    if (showLanding || config.mode !== 'historical') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCurrentLap(1);
       
      setLeaderboard([]);
      return;
    }

    if (!trackModel) {
       
      setCurrentLap(1);
       
      setLeaderboard([]);
      return;
    }

    const cursorMsRaw = replayCursor ? Date.parse(replayCursor) : NaN;
    const cursorMs = Number.isFinite(cursorMsRaw) ? cursorMsRaw : null;
    const state = progressStateRef.current;
    
    // We shouldn't mutate refs in a useMemo. Instead, we compute the
    // delta/actions we need to perform in a subsequent useEffect
    let shouldClearByDriver = false;

    // Only clear full state (including isOut/moving timers) on a major seek / restart
    if (
      cursorMs !== null
      && state.cursorMs !== null
      && Math.abs(cursorMs - state.cursorMs) > 15000
    ) {
      shouldClearByDriver = true;
    }

    const rows = [];
    const nextByDriver = {};
    for (const [driverKey, data] of Object.entries(telemetry || {})) {
      const latest = data?.latest;
      if (!latest) continue;
      const x = Number(latest.x);
      const y = Number(latest.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

      const prev = shouldClearByDriver ? {} : (state.byDriver[driverKey] || {});
      const projected = nearestTrackProgress(trackModel, x, y, prev);
      if (!projected || !Number.isFinite(projected.progress)) continue;
      const progressRaw = projected.progress;
      let progress = progressRaw;
      let lap = Number.isFinite(prev.lap) ? prev.lap : 0;
      let unwrapped = Number.isFinite(prev.unwrapped) ? prev.unwrapped : progressRaw;
      let dt = null;
      if (cursorMs !== null && Number.isFinite(prev.timeMs)) {
        dt = (cursorMs - prev.timeMs) / 1000;
      }
      
      let speed = Number.isFinite(prev.speed) ? prev.speed : null;

      if (Number.isFinite(prev.progress)) {
        // Continuous playback check
        // Allow dt === 0 for lap crossing logic to handle re-renders at the exact moment of crossing
        if (dt !== null && dt >= 0 && dt < 5.0) {
          let rawDelta = progressRaw - prev.progress;
          if (rawDelta < -trackModel.total * 0.5) rawDelta += trackModel.total;
          if (rawDelta > trackModel.total * 0.5) rawDelta -= trackModel.total;

          // Only validate movement if time actually passed
          if (dt > 0) {
            const maxAllowedJump = Math.max(1500.0 * dt, trackModel.total * 0.10);
            if (rawDelta > maxAllowedJump || rawDelta < -maxAllowedJump) {
              // Likely a coordinate glitch. Ignore new progress.
              progress = prev.progress;
            } else {
              // Valid continuous movement
              // Compute speed
              const rawSpeed = rawDelta / dt;
              if (Number.isFinite(rawSpeed) && rawSpeed >= 0) {
                speed = Number.isFinite(speed) ? (speed * 0.7 + rawSpeed * 0.3) : rawSpeed;
              }
            }
          }

          // ALWAYS check for lap crossing if we have continuous data, even if dt is 0
          if (progressRaw - prev.progress < -trackModel.total * 0.5) {
             lap += 1;
          } else if (progressRaw - prev.progress > trackModel.total * 0.5) {
             lap -= 1;
          }
        }
      }

      // If we seeked or have a large gap, resync lap from official data
      if (dt === null || Math.abs(dt) > 5.0 || (config.mode === 'live' && Math.random() < 0.05)) {
          const dLaps = lapsData[String(driverKey)] || [];
          let hasOfficialLap = false;
          let officialLap = 0;
          
          // Use cursorMs or current real time for live
          const compareTimeMs = (config.mode === 'live') ? Date.now() : (cursorMs || 0);

          for (const l of dLaps) {
            if (l.date_start) {
              const startMs = Date.parse(l.date_start);
              if (startMs <= compareTimeMs) {
                const potentialLap = l.lap_number - 1;
                officialLap = Math.max(officialLap, potentialLap);
                hasOfficialLap = true;
              }
            }
          }

          if (hasOfficialLap) {
            // Apply official sync but prevent "jumping back" during minor jitter
            if (dt !== null && dt > 0 && lap > officialLap && (lap - officialLap) === 1) {
                // Keep our higher geometric lap if it just crossed and official data hasn't updated yet
            } else {
                lap = officialLap;
            }
          } else if (prev.lap != null) {
              // FALLBACK: If API data is missing for this driver during a seek, 
              // use a rough geometric heuristic to maintain continuity.
              if (dt !== null && dt > 0 && dt < 60.0) {
                  const rawDelta = progressRaw - prev.progress;
                  if (rawDelta < -trackModel.total * 0.3) lap += 1;
              } else if (dt !== null && dt < 0 && dt > -60.0) {
                  const rawDelta = progressRaw - prev.progress;
                  if (rawDelta > trackModel.total * 0.3) lap -= 1;
              }
          }
      }

      // Absolute geometric anchoring to prevent tracking drift
      unwrapped = lap * trackModel.total + progress;

      // Check if driver is DNF / Out. 
      const telSpeed = latest.speed || 0; // km/h from telemetry
      const telRpm = latest.rpm || 0;

      // Movement tracking (using 5km/h as threshold for "moving")
      let lastMovingTimeMs = prev.lastMovingTimeMs || cursorMs;
      if (telSpeed > 5.0) {
        lastMovingTimeMs = cursorMs;
      }
      
      // Engine activity tracking (RPM > 500 means engine is running)
      let lastActiveEngineTimeMs = prev.lastActiveEngineTimeMs || cursorMs;
      if (telRpm > 500) {
        lastActiveEngineTimeMs = cursorMs;
      }

      // Signal health tracking
      const lastSignalTimeMs = latest.timeMs || cursorMs;
      const signalAge = (cursorMs - lastSignalTimeMs) / 1000;

      const timeIdle = (cursorMs && lastMovingTimeMs) ? (cursorMs - lastMovingTimeMs) / 1000 : 0;
      const timeEngineDead = (cursorMs && lastActiveEngineTimeMs) ? (cursorMs - lastActiveEngineTimeMs) / 1000 : 0;

      let isOut = prev.isOut || false;
      
      // Simplified DNF detection: 
      // If both Speed is 0 and RPM is 0 for more than 15 seconds, they are retired.
      // We removed the lap > 0 guard to catch drivers who are out from the start.
      if (!isOut) {
          if (timeIdle > 15.0 && timeEngineDead > 15.0) {
              isOut = true;
          }
      }

      // If they somehow get moving again (e.g. they were just in the garage), clear the flag.
      if (isOut && telSpeed > 10.0) {
        isOut = false;
        lastMovingTimeMs = cursorMs;
        lastActiveEngineTimeMs = cursorMs;
      }

      const driverState = {
        lap,
        progress,
        unwrapped,
        timeMs: cursorMs,
        lastMovingTimeMs,
        lastActiveEngineTimeMs,
        speed, // keep geometric speed for sorting/interpolation
        segmentIndex: projected.i,
        isOut,
      };

      nextByDriver[driverKey] = driverState;

      const meta = driverMetaByNumber[driverKey] || {
        abbr: driverKey,
        fullName: `Driver ${driverKey}`,
        color: '#7a7a7a',
      };

      rows.push({
        driverNumber: Number(driverKey),
        abbr: meta.abbr,
        fullName: meta.fullName,
        color: meta.color,
        unwrapped,
        speed,
        lap,
        isOut,
      });
    }

    // STABILIZED HYBRID SORTING
    // 1. Primary: Lap count (Official anchored)
    // 2. Secondary: Official Position (from positions endpoint)
    // 3. Tertiary: Telemetry Progress (for real-time overtaking within a lap)
    
    rows.sort((a, b) => {
      if (a.isOut !== b.isOut) return a.isOut ? 1 : -1;

      // Tier 1: Lap crossing is absolute
      if (a.lap !== b.lap) return b.lap - a.lap;

      const posA = positionData[String(a.driverNumber)]?.position || 99;
      const posB = positionData[String(b.driverNumber)]?.position || 99;

      // Tier 2: If official positions are available and distinct, use them as the anchor
      // but allow telemetry to "negotiate" overtakes within a small buffer.
      const distDelta = b.unwrapped - a.unwrapped;
      
      // Hysteresis: only allow telemetry to swap if the distance lead is significant
      // or if official positions are not currently providing a rank.
      if (posA !== 99 && posB !== 99 && Math.abs(posA - posB) < 3) {
          // If cars are officially close, trust telemetry more for the "local" battle
          if (Math.abs(distDelta) > 15.0) return distDelta;
          // Otherwise, stick to official rank to prevent flickering
          return posA - posB;
      }
      
      // Fallback: strictly geometric
      return distDelta;
    });

    if (rows.length === 0) {
      setCurrentLap(1);
      setLeaderboard([]);
      return;
    }

    // The leader is the first row after sorting (active driver with max progress)
    const trueLeader = rows[0];
    const trueLeaderUnwrapped = trueLeader.unwrapped;
    const nextGapState = {};

    const nextRanks = {};
    const ranked = rows.map((row, idx) => {
      const isLeader = row.driverNumber === trueLeader.driverNumber;
      
      const gapDistance = Math.max(0, trueLeaderUnwrapped - row.unwrapped);
      const rawGapSeconds = isLeader ? 0 : (gapDistance / 10.0) / 55.56;

      const prevRow = idx > 0 ? rows[idx - 1] : null;
      const intervalDistance = prevRow ? Math.max(0, prevRow.unwrapped - row.unwrapped) : 0;
      const rawIntervalSeconds = isLeader ? 0 : (intervalDistance / 10.0) / 55.56;

      const prevGapInfo = gapStateRef.current[String(row.driverNumber)] || {};
      const prevGap = prevGapInfo.gap;
      let gapSeconds = isLeader
        ? 0
        : (Number.isFinite(prevGap) ? (prevGap * 0.6 + rawGapSeconds * 0.4) : rawGapSeconds);
      if (!isLeader && Number.isFinite(prevGap) && Math.abs(gapSeconds - prevGap) < 0.01) {
        gapSeconds = prevGap;
      }

      const prevInterval = prevGapInfo.interval;
      let intervalSeconds = isLeader
        ? 0
        : (Number.isFinite(prevInterval) ? (prevInterval * 0.6 + rawIntervalSeconds * 0.4) : rawIntervalSeconds);
      if (!isLeader && Number.isFinite(prevInterval) && Math.abs(intervalSeconds - prevInterval) < 0.01) {
        intervalSeconds = prevInterval;
      }

      nextGapState[String(row.driverNumber)] = { gap: gapSeconds, interval: intervalSeconds };
      nextRanks[row.driverNumber] = idx + 1;
      return {
        ...row,
        position: idx + 1,
        gapSeconds,
        intervalSeconds,
        isLeader,
        compound: currentTires[String(row.driverNumber)] || null,
        tally: stintsTally[String(row.driverNumber)] || [],
        pitCount: pitCounts[String(row.driverNumber)] || 0,
        isFastestLap: String(row.driverNumber) === fastestLapDriver,
      };
    });
    
    // Apply computed state to refs
    progressStateRef.current.byDriver = shouldClearByDriver ? {} : nextByDriver;
    progressStateRef.current.cursorMs = cursorMs;
    gapStateRef.current = nextGapState;
    rankStateRef.current = nextRanks;

    setCurrentLap((trueLeader?.lap ?? 0) + 1);
    setLeaderboard(ranked);

  }, [showLanding, config.mode, telemetry, replayCursor, trackModel, driverMetaByNumber, currentTires, stintsTally, pitCounts, fastestLapDriver, lapsData, positionData]);
  // Reset state when ending a session
  useEffect(() => {
    if (showLanding || config.mode !== 'historical') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedDriver(null);
      progressStateRef.current = { cursorMs: null, byDriver: {} };
      gapStateRef.current = {};
      rankStateRef.current = {};
    }
  }, [showLanding, config.mode]);

  const selectedDriverMeta = useMemo(() => {
    if (selectedDriver == null) return null;
    return driverMetaByNumber[String(selectedDriver)] || {
      abbr: String(selectedDriver),
      fullName: `Driver ${selectedDriver}`,
      color: '#a8a8a8',
    };
  }, [selectedDriver, driverMetaByNumber]);
  
  const livePositions = useMemo(() => {
      const map = {};
      for (const row of leaderboard) {
          map[String(row.driverNumber)] = row.position;
      }
      return map;
  }, [leaderboard]);

  const selectedDriverSnapshot = useMemo(() => {
    if (selectedDriver == null) return null;
    const latest = telemetry?.[String(selectedDriver)]?.latest;
    return latest || null;
  }, [selectedDriver, telemetry]);

  useLayoutEffect(() => {
    const nextTops = new Map();
    for (const row of leaderboard) {
      const el = rowRefs.current[row.driverNumber];
      if (!el) continue;
      const top = el.offsetTop;
      const prevTop = rowTopsRef.current.get(row.driverNumber);
      if (Number.isFinite(prevTop)) {
        const delta = prevTop - top;
        if (Math.abs(delta) > 0.5) {
          const prior = rowAnimationsRef.current.get(row.driverNumber);
          if (prior && typeof prior.cancel === 'function') {
            prior.cancel();
          }
          if (typeof el.animate === 'function') {
            const anim = el.animate(
              [
                { transform: `translateY(${delta}px)` },
                { transform: 'translateY(0px)' },
              ],
              {
                duration: 190,
                easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
              }
            );
            rowAnimationsRef.current.set(row.driverNumber, anim);
            anim.onfinish = () => {
              if (rowAnimationsRef.current.get(row.driverNumber) === anim) {
                rowAnimationsRef.current.delete(row.driverNumber);
              }
            };
          }
        }
      }
      nextTops.set(row.driverNumber, top);
    }
    for (const [driverNumber, anim] of rowAnimationsRef.current.entries()) {
      if (!nextTops.has(driverNumber)) {
        if (anim && typeof anim.cancel === 'function') {
          anim.cancel();
        }
        rowAnimationsRef.current.delete(driverNumber);
      }
    }
    rowTopsRef.current = nextTops;
  }, [leaderboard]);

  useEffect(() => {
    if (showLanding || config.mode !== 'historical') return undefined;

    const onKeyDown = (event) => {
      const target = event.target;
      const tag = target?.tagName?.toLowerCase?.();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (event.repeat) return;

      if (event.key === '1' || event.key === '2' || event.key === '3' || event.key === '4') {
        event.preventDefault();
        applyPlaybackSpeed(Number(event.key));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showLanding, config.mode, applyPlaybackSpeed]);

  if (showLanding) {
    return (
      <>
        <div style={{ position: 'fixed', top: 0, left: 0, color: 'white', zIndex: 9999, background: 'red' }}>Rendering App</div>
        <LandingPage onStartLive={handleStartLive} onStartReplay={handleStartReplay} />
      </>
    );
  }

  const sessionLabel = raceInfo?.meeting?.meeting_name
    || raceInfo?.session?.session_name
    || `Session ${config.session_key}`;

  const sessionStartMs = Date.parse(raceInfo?.session?.date_start);
  const sessionEndMs = Date.parse(raceInfo?.session?.date_end);
  let sessionDurationMs = 0;
  // Try to use true replay complete duration if available from metadata
  if (replayDurationMs && replayDurationMs > 0) {
    sessionDurationMs = replayDurationMs;
  } else if (telemetry && Object.keys(telemetry).length > 0) {
    // Fallback if metadata isn't ready
    let maxMs = 0;
    for (const key in telemetry) {
      if (telemetry[key]?.latest?.timeMs > maxMs) {
        maxMs = telemetry[key].latest.timeMs;
      }
    }
    if (maxMs > 0) sessionDurationMs = maxMs;
  }

  // Fallback to metadata duration
  if (sessionDurationMs === 0 && !Number.isNaN(sessionStartMs) && !Number.isNaN(sessionEndMs) && sessionEndMs > sessionStartMs) {
    sessionDurationMs = sessionEndMs - sessionStartMs;
  }
  
  // Last resort fallback
  if (sessionDurationMs <= 0) sessionDurationMs = 2 * 3600 * 1000;

  const connectionLabel = config.mode === 'historical'
    ? (isPreparingReplay ? 'Preparing…' : (isConnected ? 'Pause' : 'Start'))
    : (isConnected ? 'Disconnect' : 'Connect');

    return (
      <div className="minimal-shell">
        <div style={{ position: 'fixed', top: 0, right: 0, color: 'white', zIndex: 9999, background: 'blue' }}>App shell rendered</div>
        <header className="minimal-toolbar">
        <button className="minimal-btn" onClick={handleBack}>Back</button>

        <div className="minimal-title-wrap">
          <div className="minimal-title">{sessionLabel}</div>
          <div className="minimal-subtitle">
            {config.mode === 'historical' ? 'Replay' : 'Live'}
            {' • '}
            {isPreparingReplay ? 'Preparing' : (isConnected ? 'Running' : 'Paused')}
            {' • '}
            Lap {currentLap}
          </div>
        </div>

        <div className="minimal-session-stats">
          <div className="minimal-weather">
            <div className="mw-item" title="Air Temperature">
              <Thermometer size={13} />
              <span>{raceInfo?.weather?.air_temperature ?? '—'}°C</span>
            </div>
            <div className="mw-item" title="Track Temperature">
              <Sun size={13} className="text-yellow" />
              <span>{raceInfo?.weather?.track_temperature ?? '—'}°C</span>
            </div>
            <div className="mw-item" title="Humidity">
              <Droplets size={13} className="text-blue" />
              <span>{raceInfo?.weather?.humidity ?? '—'}%</span>
            </div>
            <div className="mw-item" title="Rainfall">
              <CloudRain size={13} className={raceInfo?.weather?.rainfall > 0 ? 'text-blue' : 'text-muted'} />
              <span>{raceInfo?.weather?.rainfall > 0 ? 'Rain' : 'Dry'}</span>
            </div>
          </div>
          <div className="minimal-track-time" title="Local Track Time">
            <Clock size={13} />
            <span>{formatTrackTime(replayCursor || replayStartDate, raceInfo?.session?.gmt_offset)}</span>
          </div>
        </div>

        <div className="minimal-controls">
          {config.mode === 'historical' && (
            <div className="minimal-scrubber-wrap">
              <button className="minimal-btn minimal-btn-skip" onClick={() => handleSeek(Math.max(0, (replayElapsedMs || 0) - 10000))} title="-10s">-10s</button>
              <span className="minimal-elapsed">{formatElapsed(replayElapsedMs)}</span>
              <input 
                type="range" 
                className="minimal-scrubber"
                min={0}
                max={sessionDurationMs}
                value={replayElapsedMs || 0}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  handleSeek(Math.max(0, Math.min(val, sessionDurationMs)));
                }}
              />
              <span className="minimal-elapsed dim">{formatElapsed(sessionDurationMs)}</span>
              <button className="minimal-btn minimal-btn-skip" onClick={() => handleSeek(Math.min(sessionDurationMs, (replayElapsedMs || 0) + 10000))} title="+10s">+10s</button>
            </div>
          )}

          {config.mode === 'historical' && (
            <label className="minimal-speed">
              Speed
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="8"
                value={config.playback_speed}
                onChange={(e) => {
                  const speed = parseFloat(e.target.value);
                  if (Number.isFinite(speed)) {
                    applyPlaybackSpeed(speed);
                  }
                }}
              />
            </label>
          )}

          {config.mode === 'historical' && (
            <button
              className="minimal-btn"
              onClick={() => setShowDriverLabels((v) => !v)}
              title="Toggle driver labels on map"
            >
              {showDriverLabels ? 'Labels On' : 'Labels Off'}
            </button>
          )}

          <button
            className="minimal-btn minimal-btn-primary"
            onClick={handleStartPause}
            disabled={isPreparingReplay}
          >
            {connectionLabel}
          </button>
        </div>
      </header>

      <main className="minimal-map-wrap">
        <div className="minimal-map-grid">
          <div className="minimal-map-canvas">
            <ErrorBoundary>
            <TrackMap
              telemetry={telemetry}
              metadata={metadata}
              trackOutline={trackOutline}
              isRunning={isConnected}
              showLabels={showDriverLabels}
              selectedDriver={selectedDriver}
              compareDriver={compareDriver}
              hoveredDriver={hoveredDriver}
              activeRadioDriver={activeRadioDriver}
            />
            {config.mode === 'historical' && (
              <div className="lap-counter-overlay">
                LAP {currentLap}{totalLaps ? `/${totalLaps}` : ''}
              </div>
            )}
            {(config.mode === 'historical' || isConnected) && selectedDriver && (
              <SpeedTrace
                telemetry={telemetry}
                selectedDriver={selectedDriver}
                compareDriver={compareDriver}
                driverMeta={driverMetaByNumber}
                currentTires={currentTires}
                stintData={stintsData}
                currentLap={currentLap}
                activeRadioDriver={activeRadioDriver}
                positions={livePositions}
              />
            )}
            <RadioPanel
              radioMessages={radioMessages}
              replayCursor={replayCursor}
              driverMeta={driverMetaByNumber}
              onSelectContext={setActiveRadioContext}
              onActiveRadioDriver={setActiveRadioDriver}
              gmtOffset={raceInfo?.session?.gmt_offset}
            />

            {activeRadioContext && (
              <RadioContextReplay 
                message={activeRadioContext}
                sessionKey={config.session_key}
                trackOutline={trackOutline}
                driverMeta={driverMetaByNumber}
                onClose={() => setActiveRadioContext(null)}
              />
            )}

            <RaceControlFeed 
              messages={raceControl} 
              replayCursor={replayCursor} 
            />

            {hoveredDriver && String(hoveredDriver) !== String(selectedDriver) && (
                <DriverInsightCard 
                    driver={hoveredDriver}
                    telemetry={telemetry[String(hoveredDriver)]}
                    meta={driverMetaByNumber[String(hoveredDriver)]}
                    currentTires={currentTires}
                    stintData={stintsData}
                    currentLap={currentLap}
                />
            )}
            </ErrorBoundary>
          </div>

          {config.mode === 'historical' && (
            <ErrorBoundary>
            <aside className="minimal-leaderboard">
              <div className="lb-header">
                <span>Pos</span>
                <span>Driver</span>
                <span style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setGapMode(m => m === 'LEADER' ? 'INTERVAL' : 'LEADER')}>
                  {gapMode === 'LEADER' ? 'Gap' : 'Interval'}
                </span>
              </div>
              <div className="lb-list">
                {leaderboard.map((row) => {
                  const isSelected = selectedDriver === row.driverNumber;
                  const isCompare = compareDriver === row.driverNumber;
                  return (
                    <button
                      type="button"
                      className={`lb-row ${isSelected ? 'selected' : ''} ${isCompare ? 'selected compare' : ''} ${row.isOut ? 'is-out' : ''} ${row.isFastestLap ? 'fastest-lap' : ''}`}
                      key={row.driverNumber}
                      onClick={(e) => {
                        if (e.ctrlKey || e.metaKey) {
                          // Ctrl/Cmd+Click for comparison
                          setCompareDriver((prev) => (prev === row.driverNumber ? null : row.driverNumber));
                        } else {
                          setSelectedDriver((current) => (current === row.driverNumber ? null : row.driverNumber));
                          setCompareDriver(null);
                        }
                      }}
                      onMouseEnter={() => setHoveredDriver(row.driverNumber)}
                      onMouseLeave={() => setHoveredDriver(null)}
                      ref={(el) => {
                        if (el) rowRefs.current[row.driverNumber] = el;
                        else delete rowRefs.current[row.driverNumber];
                      }}
                      style={undefined}
                    >
                      <div className="lb-pos">{row.position}</div>
                      <div className="lb-driver">
                        <span className="lb-color" style={{ background: row.isOut ? '#444' : row.color }} />
                        <span className="lb-abbr" style={{ color: row.isOut ? '#777' : row.color }}>{row.abbr}</span>
                      </div>
                      <div className="lb-info">
                        {row.compound && (
                          <div className="lb-tire-wrap" title={`${row.compound}`}>
                             <span 
                                className="lb-tire-circle" 
                                style={{ 
                                    borderColor: row.compound.includes('SOFT') ? '#ef4444' : 
                                                 row.compound.includes('MEDIUM') ? '#eab308' : 
                                                 row.compound.includes('HARD') ? '#f0f0f5' : 
                                                 row.compound.includes('INTER') ? '#22c55e' : '#3b82f6'
                                }}
                             >
                                {row.compound[0]}
                             </span>
                          </div>
                        )}
                        {row.pitCount > 0 && (
                          <span className="lb-pit-tally-marks">
                            {'I'.repeat(row.pitCount)}
                          </span>
                        )}
                        <span className={`lb-gap ${row.isOut ? 'out-badge' : ''}`}>
                          {row.isOut ? 'OUT' : (row.isLeader ? 'LEADER' : `+${(gapMode === 'LEADER' ? row.gapSeconds : row.intervalSeconds).toFixed(2)}s`)}
                        </span>
                      </div>
                    </button>
                  );
                })}
                {leaderboard.length === 0 && (
                  <div className="lb-empty">Awaiting telemetry...</div>
                )}
              </div>
              {selectedDriverMeta && (
                <div className="driver-telemetry-panel">
                  <div className="dt-head">
                    <span className="dt-name" style={{ color: selectedDriverMeta.color }}>
                      {selectedDriverMeta.abbr}
                    </span>
                    <span className="dt-fullname">{selectedDriverMeta.fullName}</span>
                  </div>

                  {!selectedDriverSnapshot && (
                    <div className="dt-loading">No telemetry available for this driver.</div>
                  )}

                  {selectedDriverSnapshot && (
                    <>
                      <div className="dt-metrics">
                        <div><span>Speed</span><strong>{Math.round(selectedDriverSnapshot.speed || 0)} km/h</strong></div>
                        <div><span>Gear</span><strong>{selectedDriverSnapshot.gear ?? '—'}</strong></div>
                        <div><span>RPM</span><strong>{selectedDriverSnapshot.rpm ?? '—'}</strong></div>
                      </div>
                      <div className="dt-pedals">
                        <div className="pedal">
                          <div className="pedal-fill throttle" style={{ height: `${Math.max(0, Math.min(100, selectedDriverSnapshot.throttle ?? 0))}%` }} />
                          <div className="pedal-label">THR {Math.round(selectedDriverSnapshot.throttle ?? 0)}%</div>
                        </div>
                        <div className="pedal">
                          <div className="pedal-fill brake" style={{ height: `${Math.max(0, Math.min(100, selectedDriverSnapshot.brake ?? 0))}%` }} />
                          <div className="pedal-label">BRK {Math.round(selectedDriverSnapshot.brake ?? 0)}%</div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
              <div className="lb-footnote">
                {showDriverLabels
                  ? 'Labels On — click disabled'
                  : '⌘/Ctrl+Click to compare two drivers'
                }
              </div>
            </aside>
            </ErrorBoundary>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
