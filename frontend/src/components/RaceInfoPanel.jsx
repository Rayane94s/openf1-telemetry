import React, { useState, useEffect } from 'react';
import {
    MapPin, Clock, Cloud, Droplets, Wind, Thermometer,
    CalendarDays, Flag, CircleDot, CheckCircle2, Timer
} from 'lucide-react';

// Color map for session types
const SESSION_COLORS = {
    Race: { bg: 'rgba(225, 6, 0, 0.15)', border: '#e10600', text: '#ff4040' },
    Qualifying: { bg: 'rgba(245, 158, 11, 0.15)', border: '#f59e0b', text: '#fbbf24' },
    Sprint: { bg: 'rgba(168, 85, 247, 0.15)', border: '#a855f7', text: '#c084fc' },
    Practice: { bg: 'rgba(16, 185, 129, 0.15)', border: '#10b981', text: '#34d399' },
};

const getSessionStyle = (type) => SESSION_COLORS[type] || SESSION_COLORS.Practice;

// Format a date+offset into local track time string
const formatTrackTime = (gmtOffset) => {
    if (!gmtOffset) return null;
    const [h, m] = gmtOffset.split(':').map(Number);
    const offsetMs = (h * 60 + m) * 60 * 1000;
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60 * 1000;
    const trackTime = new Date(utcMs + offsetMs);
    return trackTime.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

const formatSessionDate = (dateStr, gmtOffset) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (!gmtOffset) return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    const [h, m] = gmtOffset.split(':').map(Number);
    const offsetMs = (h * 60 + m) * 60 * 1000;
    const utcMs = d.getTime() + d.getTimezoneOffset() * 60 * 1000;
    const localDate = new Date(utcMs + offsetMs);
    return localDate.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
};

const formatSessionTime = (dateStr, gmtOffset) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (!gmtOffset) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const [h, m] = gmtOffset.split(':').map(Number);
    const offsetMs = (h * 60 + m) * 60 * 1000;
    const utcMs = d.getTime() + d.getTimezoneOffset() * 60 * 1000;
    const localDate = new Date(utcMs + offsetMs);
    return localDate.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};

const getSessionStatus = (session) => {
    const now = new Date();
    const start = new Date(session.date_start);
    const end = new Date(session.date_end);
    if (now > end) return 'completed';
    if (now >= start && now <= end) return 'live';
    return 'upcoming';
};

export default function RaceInfoPanel({ raceInfo }) {
    const [trackTime, setTrackTime] = useState('--:--:--');

    const session = raceInfo?.session;
    const meeting = raceInfo?.meeting;
    const weather = raceInfo?.weather;
    const schedule = raceInfo?.schedule || [];

    // Live clock that ticks every second
    useEffect(() => {
        if (!session?.gmt_offset) return;
        const tick = () => setTrackTime(formatTrackTime(session.gmt_offset));
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [session?.gmt_offset]);

    if (!session) {
        return (
            <div className="race-info-panel">
                <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', fontStyle: 'italic', textAlign: 'center', padding: '1rem 0' }}>
                    Loading race info…
                </div>
            </div>
        );
    }

    const sessionStyle = getSessionStyle(session.session_type);

    return (
        <div className="race-info-panel">

            {/* Meeting Header */}
            <div className="ri-header">
                <div className="ri-header-text">
                    <h2 className="ri-meeting-name">{meeting?.meeting_name || session.circuit_short_name}</h2>
                    <span className="ri-session-badge" style={{
                        background: sessionStyle.bg,
                        borderColor: sessionStyle.border,
                        color: sessionStyle.text,
                    }}>
                        {session.session_name}
                    </span>
                </div>
                <div className="ri-year-badge">{session.year}</div>
            </div>

            {/* Country + Circuit Visual Row */}
            <div className="ri-visuals">
                {meeting?.country_flag && (
                    <div className="ri-visual-card">
                        <img
                            src={meeting.country_flag}
                            alt={`${session.country_name} flag`}
                            className="ri-flag-img"
                        />
                        <div className="ri-visual-label">
                            <MapPin size={12} />
                            {session.country_name}
                        </div>
                    </div>
                )}
                {meeting?.circuit_image && (
                    <div className="ri-visual-card ri-circuit-card">
                        <img
                            src={meeting.circuit_image}
                            alt={`${session.circuit_short_name} layout`}
                            className="ri-circuit-img"
                        />
                        <div className="ri-visual-label">
                            {session.circuit_short_name} • {meeting?.circuit_type || 'Circuit'}
                        </div>
                    </div>
                )}
            </div>

            {/* Local Time + Location */}
            <div className="ri-time-row">
                <div className="ri-time-block">
                    <Clock size={16} className="ri-time-icon" />
                    <div>
                        <div className="ri-time-value">{trackTime}</div>
                        <div className="ri-time-label">Track Local Time (UTC+{session.gmt_offset?.slice(0, 5)})</div>
                    </div>
                </div>
                <div className="ri-location-badge">
                    <MapPin size={12} />
                    {session.location}
                </div>
            </div>

            {/* Weather */}
            <div className="ri-section">
                <div className="ri-section-title">
                    <Cloud size={14} /> Conditions
                </div>
                {weather ? (
                    <div className="ri-weather-grid">
                        <div className="ri-weather-item">
                            <Thermometer size={14} className="ri-weather-icon" />
                            <div className="ri-weather-value">{weather.air_temperature}°C</div>
                            <div className="ri-weather-label">Air</div>
                        </div>
                        <div className="ri-weather-item">
                            <Thermometer size={14} className="ri-weather-icon" style={{ color: '#f59e0b' }} />
                            <div className="ri-weather-value">{weather.track_temperature}°C</div>
                            <div className="ri-weather-label">Track</div>
                        </div>
                        <div className="ri-weather-item">
                            <Droplets size={14} className="ri-weather-icon" style={{ color: '#3b82f6' }} />
                            <div className="ri-weather-value">{weather.humidity}%</div>
                            <div className="ri-weather-label">Humidity</div>
                        </div>
                        <div className="ri-weather-item">
                            <Wind size={14} className="ri-weather-icon" style={{ color: '#a78bfa' }} />
                            <div className="ri-weather-value">{weather.wind_speed} m/s</div>
                            <div className="ri-weather-label">Wind</div>
                        </div>
                        {weather.rainfall > 0 && (
                            <div className="ri-weather-item">
                                <Droplets size={14} className="ri-weather-icon" style={{ color: '#60a5fa' }} />
                                <div className="ri-weather-value">Yes</div>
                                <div className="ri-weather-label">Rain</div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="ri-no-data">No weather data available</div>
                )}
            </div>

            {/* Weekend Schedule */}
            {schedule.length > 0 && (
                <div className="ri-section">
                    <div className="ri-section-title">
                        <CalendarDays size={14} /> Weekend Schedule
                    </div>
                    <div className="ri-schedule">
                        {schedule.map((s, i) => {
                            const status = getSessionStatus(s);
                            const style = getSessionStyle(s.session_type);
                            const isActive = s.session_key === session.session_key;

                            return (
                                <div
                                    key={s.session_key || i}
                                    className={`ri-schedule-item ${isActive ? 'ri-schedule-active' : ''}`}
                                >
                                    <div className="ri-schedule-indicator">
                                        {status === 'completed' && <CheckCircle2 size={14} style={{ color: '#10b981' }} />}
                                        {status === 'live' && <CircleDot size={14} style={{ color: '#e10600' }} className="ri-pulse" />}
                                        {status === 'upcoming' && <Timer size={14} style={{ color: 'var(--text-muted)' }} />}
                                    </div>
                                    <div className="ri-schedule-info">
                                        <span className="ri-schedule-name" style={{ color: isActive ? style.text : 'var(--text-main)' }}>
                                            {s.session_name}
                                        </span>
                                        <span className="ri-schedule-type" style={{ color: style.text, background: style.bg }}>
                                            {s.session_type}
                                        </span>
                                    </div>
                                    <div className="ri-schedule-time">
                                        <div>{formatSessionDate(s.date_start, session.gmt_offset)}</div>
                                        <div style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>
                                            {formatSessionTime(s.date_start, session.gmt_offset)} – {formatSessionTime(s.date_end, session.gmt_offset)}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}
