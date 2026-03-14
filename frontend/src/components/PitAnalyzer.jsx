import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fetchApiJson } from '../lib/api';
import { Fuel, MapPin, Pause, Play, TimerReset, Wrench } from 'lucide-react';

function formatTrackTime(isoString, gmtOffset) {
  if (!isoString || !gmtOffset) return '—';
  try {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '—';
    const parts = String(gmtOffset).split(':').map(Number);
    const offsetMs = (parts[0] * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0)) * 1000;
    const trackDate = new Date(date.getTime() + offsetMs);
    return trackDate.toISOString().slice(11, 19);
  } catch {
    return '—';
  }
}

function toPath(points) {
  if (!Array.isArray(points) || points.length < 2) return '';
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
}

function inferPitBadgePosition(points, hotspot, radius = 180) {
  if (hotspot?.x == null || hotspot?.y == null) return null;
  const trackPoints = Array.isArray(points) ? points : [];
  if (!trackPoints.length) {
    return { x: hotspot.x, y: hotspot.y };
  }

  const center = trackPoints.reduce((acc, point) => ({
    x: acc.x + point.x,
    y: acc.y + point.y,
  }), { x: 0, y: 0 });
  center.x /= trackPoints.length;
  center.y /= trackPoints.length;

  let dx = hotspot.x - center.x;
  let dy = hotspot.y - center.y;
  const magnitude = Math.hypot(dx, dy) || 1;
  dx /= magnitude;
  dy /= magnitude;

  const offset = Math.max(radius * 2.8, 420);
  return {
    x: hotspot.x + dx * offset,
    y: hotspot.y + dy * offset,
  };
}

export default function PitAnalyzer({
  pitEvents,
  selectedEventId,
  manualSelectedEventId,
  activeEventId,
  onSelectEvent,
  driverMeta,
  trackOutline,
  sessionKey,
  gmtOffset,
  pitHotspot,
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [position, setPosition] = useState({ x: 24, y: window.innerHeight - 430 });
  const [clipData, setClipData] = useState(null);
  const [clipLoading, setClipLoading] = useState(false);
  const [frameIndex, setFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const dragRef = useRef(null);
  const timerRef = useRef(null);

  const selectedEvent = useMemo(
    () => pitEvents.find((event) => event.id === selectedEventId) || null,
    [pitEvents, selectedEventId]
  );

  const replayEvent = useMemo(
    () => pitEvents.find((event) => event.id === manualSelectedEventId) || null,
    [pitEvents, manualSelectedEventId]
  );

  const selectedTeamName = selectedEvent?.teamName || null;

  const visibleTeamStops = useMemo(() => {
    if (!selectedTeamName) return [];
    return pitEvents.filter((event) => event.teamName === selectedTeamName);
  }, [pitEvents, selectedTeamName]);

  const hasStopDuration = useMemo(
    () => visibleTeamStops.some((event) => Number.isFinite(event.stopDuration)),
    [visibleTeamStops]
  );

  const bestMetric = useMemo(() => {
    const durations = visibleTeamStops
      .map((event) => Number.isFinite(event.stopDuration) ? Number(event.stopDuration) : Number(event.laneDuration))
      .filter(Number.isFinite);
    return durations.length ? Math.min(...durations) : null;
  }, [visibleTeamStops]);

  useEffect(() => {
    const handleMouseMove = (event) => {
      if (!dragRef.current) return;
      const dx = event.clientX - dragRef.current.startX;
      const dy = event.clientY - dragRef.current.startY;
      setPosition({ x: dragRef.current.initialX + dx, y: dragRef.current.initialY + dy });
    };
    const handleMouseUp = () => {
      dragRef.current = null;
      document.body.style.cursor = 'default';
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  useEffect(() => {
    if (!replayEvent || !sessionKey) {
      setClipData(null);
      return;
    }

    let cancelled = false;
    const loadClip = async () => {
      setClipLoading(true);
      try {
        const center = new Date(replayEvent.date);
        const start = new Date(center.getTime() - 8000).toISOString();
        const end = new Date(center.getTime() + 12000).toISOString();
        const payload = await fetchApiJson(
          `/telemetry-window?session_key=${sessionKey}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
        );
        if (cancelled) return;

        const byDriver = {};
        const times = new Set();
        for (const packet of payload?.packets || []) {
          if (packet?.x == null || packet?.y == null || packet?.driver_number == null || !packet?.date) continue;
          const driverKey = String(packet.driver_number);
          if (!byDriver[driverKey]) byDriver[driverKey] = [];
          byDriver[driverKey].push({
            x: Number(packet.x),
            y: Number(packet.y),
            t: packet.date,
          });
          times.add(packet.date);
        }

        const timeline = Array.from(times).sort();
        Object.values(byDriver).forEach((series) => {
          series.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
        });

        setClipData({ byDriver, timeline });
        setFrameIndex(0);
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to load pit clip', error);
          setClipData(null);
        }
      } finally {
        if (!cancelled) setClipLoading(false);
      }
    };

    loadClip();
    return () => {
      cancelled = true;
    };
  }, [replayEvent, sessionKey]);

  useEffect(() => {
    if (!isPlaying || !clipData?.timeline?.length) return undefined;
    timerRef.current = setInterval(() => {
      setFrameIndex((current) => {
        const next = current + 1;
        return next >= clipData.timeline.length ? 0 : next;
      });
    }, 120);
    return () => clearInterval(timerRef.current);
  }, [isPlaying, clipData]);

  const currentCars = useMemo(() => {
    if (!clipData?.timeline?.length) return [];
    const currentTime = Date.parse(clipData.timeline[Math.min(frameIndex, clipData.timeline.length - 1)]);
    return Object.entries(clipData.byDriver || {}).flatMap(([driverNumber, series]) => {
      let best = null;
      for (const packet of series) {
        if (Date.parse(packet.t) <= currentTime) best = packet;
        else break;
      }
      if (!best) return [];
      return [{
        driverNumber: Number(driverNumber),
        x: best.x,
        y: best.y,
        isPrimary: String(driverNumber) === String(replayEvent?.driverNumber),
      }];
    });
  }, [clipData, frameIndex, replayEvent]);

  const primaryCar = useMemo(
    () => currentCars.find((car) => car.isPrimary) || null,
    [currentCars]
  );

  const clipViewBox = useMemo(() => {
    const hotspotRadius = Number(pitHotspot?.radius) || 1200;
    if (pitHotspot?.x != null && pitHotspot?.y != null) {
      const size = hotspotRadius * 5;
      return `${pitHotspot.x - size / 2} ${pitHotspot.y - size / 2} ${size} ${size}`;
    }
    if (primaryCar) {
      return `${primaryCar.x - 2200} ${primaryCar.y - 2200} 4400 4400`;
    }
    return '0 0 1 1';
  }, [pitHotspot, primaryCar]);

  const clipPitBadge = useMemo(
    () => inferPitBadgePosition(trackOutline?.points || [], pitHotspot, Number(pitHotspot?.radius) || 180),
    [trackOutline, pitHotspot]
  );

  const onMouseDown = (event) => {
    if (event.target.closest('button') || event.target.closest('.pit-analyzer-event')) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      initialX: position.x,
      initialY: position.y,
    };
    document.body.style.cursor = 'grabbing';
  };

  const metricLabel = hasStopDuration ? 'Stop Time' : 'Pit Lane Time';
  const bestMetricLabel = hasStopDuration ? 'Best Team Stop' : 'Best Team Lane';
  const selectedMetric = Number.isFinite(selectedEvent?.stopDuration)
    ? selectedEvent.stopDuration
    : Number(selectedEvent?.laneDuration);

  if (!pitEvents.length) {
    return (
      <div
        className={`pit-analyzer-panel ${collapsed ? 'collapsed' : ''}`}
        style={{ left: position.x, top: position.y }}
        onMouseDown={onMouseDown}
      >
        <div className="pit-analyzer-header">
          <div>
            <div className="pit-analyzer-kicker">PIT ANALYZER</div>
            <div className="pit-analyzer-title">Waiting for first stop</div>
          </div>
          <button className="pit-analyzer-toggle" onClick={() => setCollapsed((value) => !value)}>
            {collapsed ? 'SHOW ▸' : '◂ HIDE'}
          </button>
        </div>
        {!collapsed && <div className="pit-analyzer-empty">Pit events will appear here as they happen.</div>}
      </div>
    );
  }

  return (
    <div
      className={`pit-analyzer-panel ${collapsed ? 'collapsed' : ''}`}
      style={{ left: position.x, top: position.y }}
      onMouseDown={onMouseDown}
    >
      <div className="pit-analyzer-header">
        <div>
          <div className="pit-analyzer-kicker">PIT ANALYZER</div>
          <div className="pit-analyzer-title">{selectedEvent ? `${selectedEvent.abbr} Lap ${selectedEvent.lapNumber}` : 'No stop selected'}</div>
        </div>
        <button className="pit-analyzer-toggle" onClick={() => setCollapsed((value) => !value)}>
          {collapsed ? 'SHOW ▸' : '◂ HIDE'}
        </button>
      </div>

      {!collapsed && selectedEvent && (
        <>
          <div className="pit-analyzer-summary">
            <div className="pit-stat-card accent">
              <span><TimerReset size={13} /> {metricLabel}</span>
              <strong>{Number.isFinite(selectedMetric) ? `${selectedMetric.toFixed(3)}s` : '—'}</strong>
            </div>
            <div className="pit-stat-card">
              <span><Fuel size={13} /> Compound</span>
              <strong>{selectedEvent.compoundIn || selectedEvent.compoundOut || 'UNKNOWN'}</strong>
            </div>
            <div className="pit-stat-card">
              <span><Wrench size={13} /> {bestMetricLabel}</span>
              <strong>{bestMetric != null ? `${bestMetric.toFixed(3)}s` : '—'}</strong>
              <small>{selectedTeamName || '—'}</small>
            </div>
            <div className="pit-stat-card muted">
              <span><MapPin size={13} /> Track Time</span>
              <strong>{formatTrackTime(selectedEvent.date, gmtOffset)}</strong>
            </div>
          </div>

          <div className={`pit-analyzer-body ${replayEvent ? 'with-clip' : 'without-clip'}`}>
            {replayEvent && (
              <div className="pit-analyzer-clip-card">
                <div className="pit-analyzer-clip-head">
                  <span>Replay Snippet</span>
                  <div className="pit-analyzer-clip-actions">
                    <button type="button" onClick={() => setIsPlaying((value) => !value)}>
                      {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                    </button>
                    <button type="button" onClick={() => setFrameIndex(0)}>
                      <TimerReset size={13} />
                    </button>
                  </div>
                </div>
                <div className="pit-analyzer-clip-map">
                  {clipLoading ? (
                    <div className="pit-analyzer-empty">Loading pit replay...</div>
                  ) : !clipData?.timeline?.length ? (
                    <div className="pit-analyzer-empty">No replay window available for this stop.</div>
                  ) : (
                    <svg viewBox={clipViewBox} className="pit-analyzer-svg" preserveAspectRatio="xMidYMid meet">
                      <path
                        d={toPath(trackOutline?.points || [])}
                        fill="none"
                        stroke="rgba(255,255,255,0.12)"
                        strokeWidth="180"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      {pitHotspot?.x != null && pitHotspot?.y != null && clipPitBadge && (
                        <>
                          <path
                            d={`M ${pitHotspot.x} ${pitHotspot.y} L ${clipPitBadge.x} ${clipPitBadge.y}`}
                            fill="none"
                            stroke="rgba(251, 146, 60, 0.28)"
                            strokeWidth="22"
                            strokeLinecap="round"
                            strokeDasharray="36 28"
                          />
                          <circle
                            cx={clipPitBadge.x}
                            cy={clipPitBadge.y}
                            r="250"
                            fill="rgba(249, 115, 22, 0.08)"
                            stroke="rgba(251, 146, 60, 0.55)"
                            strokeWidth="28"
                            strokeDasharray="40 26"
                          />
                          <text
                            x={clipPitBadge.x}
                            y={clipPitBadge.y}
                            dy=".36em"
                            textAnchor="middle"
                            fill="#fff"
                            fontSize="2720"
                            fontWeight="900"
                          >
                            P
                          </text>
                        </>
                      )}
                      {currentCars.map((car) => {
                        const meta = driverMeta?.[String(car.driverNumber)];
                        return (
                          <g key={car.driverNumber}>
                            <circle
                              cx={car.x}
                              cy={car.y}
                              r={car.isPrimary ? 240 : 160}
                              fill={meta?.color || '#fff'}
                              stroke="#fff"
                              strokeWidth={car.isPrimary ? 40 : 16}
                              opacity={car.isPrimary ? 1 : 0.55}
                            />
                            {car.isPrimary && (
                              <text
                                x={car.x}
                                y={car.y - 320}
                                textAnchor="middle"
                                fill="#fff"
                                fontSize="260"
                                fontWeight="900"
                              >
                                {meta?.abbr || car.driverNumber}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </svg>
                  )}
                </div>
              </div>
            )}

            <div className="pit-analyzer-sidebar">
              <div className="pit-analyzer-event-list">
                {pitEvents.slice().reverse().slice(0, 8).map((event) => {
                  const meta = driverMeta?.[String(event.driverNumber)];
                  const isActive = event.id === activeEventId;
                  const isSelected = event.id === selectedEvent?.id;
                  const eventMetric = Number.isFinite(event.stopDuration) ? event.stopDuration : Number(event.laneDuration);
                  return (
                    <button
                      type="button"
                      key={event.id}
                      className={`pit-analyzer-event ${isSelected ? 'selected' : ''} ${isActive ? 'active' : ''}`}
                      onClick={() => onSelectEvent(manualSelectedEventId === event.id ? null : event.id)}
                    >
                      <span className="pit-event-driver" style={{ color: meta?.color || '#fff' }}>
                        {meta?.abbr || event.driverNumber}
                      </span>
                      <span className="pit-event-meta">Lap {event.lapNumber}</span>
                      <span className="pit-event-meta">{Number.isFinite(eventMetric) ? `${eventMetric.toFixed(3)}s` : '—'}</span>
                    </button>
                  );
                })}
              </div>
              <div className="pit-analyzer-note">
                Click a stop to open its replay snippet. Click the same stop again to hide the replay.
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
