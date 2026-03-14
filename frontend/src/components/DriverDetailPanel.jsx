import React from 'react';
import { X } from 'lucide-react';
import SpeedGauge from './SpeedGauge';

/**
 * Right panel: Deep telemetry view for the selected driver.
 * Shows speed gauge, throttle/brake, DRS, sector times, best lap, tire compound.
 */
export default function DriverDetailPanel({ driverNumber, metadata, telemetry, laps, stints, onClose }) {
    const drivers = metadata?.drivers || [];
    const driver = drivers.find(d => d.driver_number === driverNumber);
    const color = driver?.team_colour ? `#${driver.team_colour}` : '#38bdf8';
    const driverName = driver?.full_name || `Driver ${driverNumber}`;
    const teamName = driver?.team_name || '';

    // Latest telemetry for this driver
    const driverTelemetry = telemetry?.[driverNumber]?.latest || {};
    const speed = driverTelemetry.speed || 0;
    const rpm = driverTelemetry.rpm || 0;
    const gear = driverTelemetry.n_gear || 0;
    const throttle = driverTelemetry.throttle || 0;
    const brake = driverTelemetry.brake || 0;
    const drs = driverTelemetry.drs || 0;

    // Laps data for this driver
    const driverLaps = (laps || []).filter(l => l.driver_number === driverNumber);
    const latestLap = driverLaps.length > 0 ? driverLaps[driverLaps.length - 1] : null;

    // Best lap
    const bestLapTime = driverLaps
        .filter(l => l.lap_duration != null)
        .reduce((best, l) => (best === null || l.lap_duration < best) ? l.lap_duration : best, null);

    // Sector times from latest lap
    const s1 = latestLap?.duration_sector_1;
    const s2 = latestLap?.duration_sector_2;
    const s3 = latestLap?.duration_sector_3;

    // Best sectors across all laps
    const bestS1 = driverLaps.filter(l => l.duration_sector_1).reduce((b, l) => b === null || l.duration_sector_1 < b ? l.duration_sector_1 : b, null);
    const bestS2 = driverLaps.filter(l => l.duration_sector_2).reduce((b, l) => b === null || l.duration_sector_2 < b ? l.duration_sector_2 : b, null);
    const bestS3 = driverLaps.filter(l => l.duration_sector_3).reduce((b, l) => b === null || l.duration_sector_3 < b ? l.duration_sector_3 : b, null);

    const sectorClass = (value, best) => {
        if (value == null) return 'none';
        if (best != null && value <= best) return 'purple';
        return 'yellow';
    };

    // Current tire
    const driverStints = (stints || []).filter(s => s.driver_number === driverNumber);
    const currentStint = driverStints.length > 0 ? driverStints[driverStints.length - 1] : null;
    const compound = currentStint?.compound || null;
    const tireAge = currentStint?.tyre_age_at_start != null
        ? (currentStint.tyre_age_at_start + (currentStint.lap_end || 0) - (currentStint.lap_start || 0))
        : null;

    const tireColor = {
        'SOFT': 'var(--tire-soft)',
        'MEDIUM': 'var(--tire-medium)',
        'HARD': 'var(--tire-hard)',
        'INTERMEDIATE': 'var(--tire-inter)',
        'WET': 'var(--tire-wet)',
    }[compound] || 'var(--text-dim)';

    const formatTime = (seconds) => {
        if (seconds == null) return '—';
        const mins = Math.floor(seconds / 60);
        const secs = (seconds % 60).toFixed(3);
        return mins > 0 ? `${mins}:${secs.padStart(6, '0')}` : secs;
    };

    // DRS is active when value >= 10 (various statuses in F1 data)
    const drsActive = drs >= 10;

    return (
        <div className="driver-detail">
            {/* Header */}
            <div className="detail-header">
                <div className="detail-header-color" style={{ background: color }} />
                <div className="detail-header-info">
                    <div className="detail-driver-name">{driverName}</div>
                    <div className="detail-team-name">{teamName}</div>
                </div>
                <button className="detail-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </div>

            {/* Speed Gauge */}
            <div className="detail-section">
                <SpeedGauge speed={speed} rpm={rpm} gear={gear} teamColor={color} />
            </div>

            {/* Throttle / Brake / DRS */}
            <div className="detail-section">
                <div className="detail-section-title">Pedal Input</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                    <div className="pedal-bars">
                        <div className="pedal-bar-wrapper">
                            <div className="pedal-bar-track">
                                <div
                                    className="pedal-bar-fill throttle"
                                    style={{ height: `${throttle}%` }}
                                />
                            </div>
                            <div className="pedal-value">{throttle}%</div>
                            <div className="pedal-label">Throttle</div>
                        </div>
                        <div className="pedal-bar-wrapper">
                            <div className="pedal-bar-track">
                                <div
                                    className="pedal-bar-fill brake"
                                    style={{ height: `${brake}%` }}
                                />
                            </div>
                            <div className="pedal-value">{brake}%</div>
                            <div className="pedal-label">Brake</div>
                        </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
                        <div className={`drs-badge ${drsActive ? 'active' : 'inactive'}`}>
                            DRS {drsActive ? 'ON' : 'OFF'}
                        </div>
                    </div>
                </div>
            </div>

            {/* Sector Times */}
            <div className="detail-section">
                <div className="detail-section-title">Sector Times</div>
                <div className="sectors-grid">
                    <div className="sector-card">
                        <div className="sector-label">S1</div>
                        <div className={`sector-time ${sectorClass(s1, bestS1)}`}>
                            {formatTime(s1)}
                        </div>
                    </div>
                    <div className="sector-card">
                        <div className="sector-label">S2</div>
                        <div className={`sector-time ${sectorClass(s2, bestS2)}`}>
                            {formatTime(s2)}
                        </div>
                    </div>
                    <div className="sector-card">
                        <div className="sector-label">S3</div>
                        <div className={`sector-time ${sectorClass(s3, bestS3)}`}>
                            {formatTime(s3)}
                        </div>
                    </div>
                </div>
            </div>

            {/* Best Lap */}
            <div className="detail-section">
                <div className="best-lap-row">
                    <div className="best-lap-label">Best Lap</div>
                    <div className="best-lap-time">{formatTime(bestLapTime)}</div>
                </div>
            </div>

            {/* Tire Compound */}
            {compound && (
                <div className="detail-section">
                    <div className="detail-section-title">Tire</div>
                    <div className="tire-row">
                        <div className="tire-icon" style={{ borderColor: tireColor, color: tireColor }}>
                            {compound?.charAt(0)}
                        </div>
                        <div className="tire-info">
                            <div className="tire-compound-name" style={{ color: tireColor }}>{compound}</div>
                            <div className="tire-stint-info">
                                {tireAge != null ? `${tireAge} laps old` : 'New'}
                                {currentStint?.lap_start ? ` • Since lap ${currentStint.lap_start}` : ''}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Current Lap Info */}
            {latestLap && (
                <div className="detail-section">
                    <div className="detail-section-title">Current</div>
                    <div className="stat-row">
                        <span className="stat-label">Lap</span>
                        <span className="stat-value">{latestLap.lap_number || '—'}</span>
                    </div>
                    {latestLap.lap_duration != null && (
                        <div className="stat-row">
                            <span className="stat-label">Lap Time</span>
                            <span className="stat-value">{formatTime(latestLap.lap_duration)}</span>
                        </div>
                    )}
                    {latestLap.st_speed != null && (
                        <div className="stat-row">
                            <span className="stat-label">Speed Trap</span>
                            <span className="stat-value">{latestLap.st_speed} km/h</span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
