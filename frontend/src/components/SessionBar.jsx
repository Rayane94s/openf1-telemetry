import React, { useState, useEffect } from 'react';
import { Thermometer, Droplets, Wind, Cloud } from 'lucide-react';

/**
 * Bottom session info bar: status indicator, session type, timer, weather strip.
 */
function formatElapsed(ms) {
    const totalSeconds = Math.max(0, Math.floor((ms || 0) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds].map(v => String(v).padStart(2, '0')).join(':');
}

export default function SessionBar({ raceInfo, isConnected, weather, config, replayElapsedMs, onReplayToggle }) {
    const [trackTime, setTrackTime] = useState('--:--:--');

    const session = raceInfo?.session;
    const meeting = raceInfo?.meeting;
    const w = weather || raceInfo?.weather;
    const isHistorical = config?.mode === 'historical';
    const statusLabel = isHistorical ? (isConnected ? 'RUNNING' : 'PAUSED') : (isConnected ? 'LIVE' : 'OFFLINE');
    const statusColor = isConnected ? 'var(--f1-red)' : 'var(--text-dim)';

    // Tick local track time
    useEffect(() => {
        if (!session?.gmt_offset) return;
        const tick = () => {
            const [h, m] = session.gmt_offset.split(':').map(Number);
            const offsetMs = (h * 60 + m) * 60 * 1000;
            const now = new Date();
            const utcMs = now.getTime() + now.getTimezoneOffset() * 60 * 1000;
            const localTime = new Date(utcMs + offsetMs);
            setTrackTime(localTime.toLocaleTimeString('en-GB', {
                hour: '2-digit', minute: '2-digit', second: '2-digit'
            }));
        };
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [session?.gmt_offset]);

    // Session type colors
    const typeColors = {
        Race: { bg: 'rgba(225,6,0,0.2)', color: '#ff4040' },
        Qualifying: { bg: 'rgba(245,158,11,0.2)', color: '#fbbf24' },
        Sprint: { bg: 'rgba(168,85,247,0.2)', color: '#c084fc' },
        Practice: { bg: 'rgba(16,185,129,0.2)', color: '#34d399' },
    };
    const sStyle = typeColors[session?.session_type] || typeColors.Practice;

    return (
        <div className="session-bar">
            {/* Left: Status + Session */}
            <div className="session-bar-left">
                <div className="session-status">
                    <div className={`session-status-dot ${isConnected ? 'live' : 'offline'}`} />
                    <span style={{ color: statusColor }}>
                        {statusLabel}
                    </span>
                </div>
                {session && (
                    <span className="session-badge" style={{ background: sStyle.bg, color: sStyle.color }}>
                        {session.session_name}
                    </span>
                )}
                {isHistorical && (
                    <button className="session-control-btn" onClick={onReplayToggle}>
                        {isConnected ? 'Pause' : 'Start'}
                    </button>
                )}
            </div>

            {/* Center: Timer + Track */}
            <div className="session-bar-center">
                <span className="session-timer">{isHistorical ? `Race Elapsed ${formatElapsed(replayElapsedMs)}` : trackTime}</span>
                {session && (
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        {session.circuit_short_name || meeting?.circuit_short_name || ''}
                        {session.country_name ? ` • ${session.country_name}` : ''}
                    </span>
                )}
            </div>

            {/* Right: Weather strip */}
            <div className="session-bar-right">
                {w && (
                    <>
                        <div className="session-weather-item">
                            <Thermometer size={13} style={{ color: 'var(--text-accent)' }} />
                            <span className="session-weather-value">{w.air_temperature}°C</span>
                        </div>
                        <div className="session-weather-item">
                            <Thermometer size={13} style={{ color: '#f59e0b' }} />
                            <span className="session-weather-value">{w.track_temperature}°C</span>
                            <span style={{ fontSize: '0.65rem', color: 'var(--text-dim)' }}>Track</span>
                        </div>
                        <div className="session-weather-item">
                            <Droplets size={13} style={{ color: '#3b82f6' }} />
                            <span className="session-weather-value">{w.humidity}%</span>
                        </div>
                        {w.wind_speed != null && (
                            <div className="session-weather-item">
                                <Wind size={13} style={{ color: '#a78bfa' }} />
                                <span className="session-weather-value">{w.wind_speed} m/s</span>
                            </div>
                        )}
                        {w.rainfall > 0 && (
                            <div className="session-weather-item">
                                <Cloud size={13} style={{ color: '#60a5fa' }} />
                                <span className="session-weather-value" style={{ color: '#60a5fa' }}>WET</span>
                            </div>
                        )}
                    </>
                )}
                <div className="session-bar-brand">OpenF1</div>
            </div>
        </div>
    );
}
