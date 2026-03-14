import React, { useState, useEffect } from 'react';
import { Play, Calendar, Activity, ChevronRight } from 'lucide-react';
import './LandingPage.css';
import { fetchApiJson } from '../lib/api';

const CURRENT_YEAR = new Date().getFullYear();
const START_YEAR = 2023;
const DEFAULT_YEAR = Math.min(CURRENT_YEAR, 2025);
const YEAR_OPTIONS = Array.from(
    { length: Math.max(1, CURRENT_YEAR - START_YEAR + 1) },
    (_, index) => CURRENT_YEAR - index
);

export default function LandingPage({ onStartReplay, onStartLive }) {
    const [year, setYear] = useState(DEFAULT_YEAR);
    const [meetings, setMeetings] = useState([]);
    const [selectedMeeting, setSelectedMeeting] = useState("");
    const [sessions, setSessions] = useState([]);
    const [selectedSession, setSelectedSession] = useState("");
    const [loading, setLoading] = useState(false);

    // Fetch meetings when year changes
    useEffect(() => {
        setLoading(true);
        fetchApiJson(`/meetings?year=${year}`)
            .then(data => {
                setMeetings(data.meetings || []);
                setSelectedMeeting("");
                setSessions([]);
                setSelectedSession("");
                setLoading(false);
            })
            .catch(err => {
                console.error(err);
                setLoading(false);
            });
    }, [year]);

    // Fetch sessions when meeting is selected
    useEffect(() => {
        if (!selectedMeeting) return;
        setLoading(true);
        fetchApiJson(`/sessions_list?meeting_key=${selectedMeeting}`)
            .then(data => {
                setSessions(data.sessions || []);
                if (data.sessions && data.sessions.length > 0) {
                    // Default to the first session, usually FP1, or maybe try to find "Race"
                    const race = data.sessions.find(s => s.session_name === 'Race');
                    setSelectedSession(race ? race.session_key : data.sessions[data.sessions.length - 1].session_key);
                }
                setLoading(false);
            })
            .catch(err => {
                console.error(err);
                setLoading(false);
            });
    }, [selectedMeeting]);

    const handleWatchReplay = () => {
        if (!selectedSession) return;
        const session = sessions.find(s => String(s.session_key) === String(selectedSession));
        onStartReplay(Number(selectedSession), session?.date_start || null);
    };

    return (
        <div className="landing-container">
            <div className="landing-overlay"></div>

            <div className="landing-content">
                <header className="landing-header">
                    <div className="logo-area">
                        <h1>OPEN<span>F1</span></h1>
                        <p className="tagline">Advanced Telemetry Engine</p>
                    </div>
                </header>

                <main className="landing-main">
                    {/* Card 1: Next Event Countdown / Live Status */}
                    <section className="landing-card live-card">
                        <div className="card-header">
                            <Activity className="icon pulse" />
                            <h2>Live Session</h2>
                        </div>
                        <div className="card-body">
                            <p className="status-text">Ready to connect to the live F1 stream.</p>
                            <button className="btn primary full-width" onClick={onStartLive}>
                                <Play size={18} fill="currentColor" /> Watch Live
                            </button>
                        </div>
                    </section>

                    {/* Card 2: Replay Vault */}
                    <section className="landing-card replay-card">
                        <div className="card-header">
                            <Calendar className="icon" />
                            <h2>Race Replay Vault</h2>
                        </div>

                        <div className="card-body controls-group">
                            <div className="control-item">
                                <label>Year</label>
                                <select value={year} onChange={e => setYear(Number(e.target.value))}>
                                    {YEAR_OPTIONS.map(optionYear => (
                                        <option key={optionYear} value={optionYear}>
                                            {optionYear}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="control-item">
                                <label>Grand Prix</label>
                                <select
                                    value={selectedMeeting}
                                    onChange={e => setSelectedMeeting(e.target.value)}
                                    disabled={loading || meetings.length === 0}
                                >
                                    <option value="">Select a Grand Prix...</option>
                                    {meetings.map(m => (
                                        <option key={m.meeting_key} value={m.meeting_key}>
                                            {m.meeting_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="control-item">
                                <label>Session</label>
                                <select
                                    value={selectedSession}
                                    onChange={e => setSelectedSession(e.target.value)}
                                    disabled={loading || sessions.length === 0}
                                >
                                    {sessions.map(s => (
                                        <option key={s.session_key} value={s.session_key}>
                                            {s.session_name} ({new Date(s.date_start).toLocaleDateString()})
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <button
                                className="btn glass full-width"
                                disabled={!selectedSession}
                                onClick={handleWatchReplay}
                                style={{ marginTop: '1rem' }}
                            >
                                Launch Replay <ChevronRight size={18} />
                            </button>
                        </div>
                    </section>
                </main>
            </div>
        </div>
    );
}
