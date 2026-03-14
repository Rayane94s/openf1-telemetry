import React, { useRef, useEffect, useState } from 'react';
import { User, Radio } from 'lucide-react';

const CHART_H = 120;
const HISTORY_LEN = 200; // data points to keep

const METRICS = {
    speed: { label: 'Speed', unit: 'km/h', max: 360, color: '#ffffff', grid: 80 },
    throttle: { label: 'Throttle', unit: '%', max: 100, color: '#00ff00', grid: 50 },
    brake: { label: 'Brake', unit: '%', max: 100, color: '#ff0000', grid: 50 },
    rpm: { label: 'RPM', unit: '', max: 15000, color: '#f59e0b', grid: 5000 },
    gear: { label: 'Gear', unit: '', max: 8, color: '#a855f7', grid: 1 },
};

const COMPOUND_COLORS = { 
    SOFT: '#ef4444', 
    MEDIUM: '#eab308', 
    HARD: '#f0f0f5', 
    WET: '#3b82f6', 
    INTERMEDIATE: '#22c55e',
    '—': '#888'
};

export default function SpeedTrace({ 
    telemetry, selectedDriver, compareDriver, driverMeta,
    currentTires, stintData, currentLap, activeRadioDriver,
    positions
}) {
    const canvasRef = useRef(null);
    const historyRef = useRef({ selected: {}, compare: {} });
    const [collapsed, setCollapsed] = useState(false);
    const [activeMetric, setActiveMetric] = useState('speed');
    const [pos, setPos] = useState({ x: 20, y: window.innerHeight - 240 });
    const draggingRef = useRef(null);

    // Initial positioning: Bottom-Center
    useEffect(() => {
        setPos({ x: window.innerWidth / 2 - 350, y: window.innerHeight - 240 });
    }, []);

    const selectedMeta = driverMeta?.[String(selectedDriver)];
    const compareMeta = driverMeta?.[String(compareDriver)];
    
    const getDriverStats = (driverId) => {
        if (!driverId) return null;
        const compound = currentTires?.[String(driverId)] || '—';
        const stints = stintData?.[String(driverId)] || [];
        const stint = stints.find(s => currentLap >= s.lap_start && (s.lap_end == null || currentLap <= s.lap_end));
        const tyreAge = stint ? (currentLap - stint.lap_start + stint.tyre_age_at_start) : 0;
        const isSpeaking = String(driverId) === String(activeRadioDriver);
        const meta = driverMeta?.[String(driverId)];
        const position = positions?.[String(driverId)] || '—';
        return { meta, compound, tyreAge, isSpeaking, position };
    };

    const selStats = getDriverStats(selectedDriver);
    const compStats = getDriverStats(compareDriver);

    useEffect(() => {
        const handleMouseMove = (e) => {
            if (!draggingRef.current) return;
            const dx = e.clientX - draggingRef.current.startX;
            const dy = e.clientY - draggingRef.current.startY;
            setPos({
                x: draggingRef.current.initialX + dx,
                y: draggingRef.current.initialY + dy
            });
        };
        const handleMouseUp = () => { draggingRef.current = null; document.body.style.cursor = 'default'; };
        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        return () => { window.removeEventListener('mousemove', handleMouseMove); window.removeEventListener('mouseup', handleMouseUp); };
    }, []);

    const onMouseDown = (e) => {
        if (e.target.closest('.trace-tab') || e.target.closest('.speed-trace-collapse-btn') || e.target.closest('.st-collapse-toggle')) return;
        draggingRef.current = { startX: e.clientX, startY: e.clientY, initialX: pos.x, initialY: pos.y };
        document.body.style.cursor = 'grabbing';
    };

    useEffect(() => {
        const h = historyRef.current;
        Object.keys(METRICS).forEach(m => {
            if (!h.selected[m]) h.selected[m] = [];
            if (!h.compare[m]) h.compare[m] = [];
        });

        const selectedLatest = telemetry?.[String(selectedDriver)]?.latest;
        const compareLatest = telemetry?.[String(compareDriver)]?.latest;

        if (selectedDriver && selectedLatest) {
            Object.keys(METRICS).forEach(m => {
                const val = selectedLatest[m];
                if (val != null && Number.isFinite(val)) {
                    h.selected[m].push(val);
                    if (h.selected[m].length > HISTORY_LEN) h.selected[m].shift();
                }
            });
        }
        if (compareDriver && compareLatest) {
            Object.keys(METRICS).forEach(m => {
                const val = compareLatest[m];
                if (val != null && Number.isFinite(val)) {
                    h.compare[m].push(val);
                    if (h.compare[m].length > HISTORY_LEN) h.compare[m].shift();
                }
            });
        }
    }, [telemetry, selectedDriver, compareDriver]);

    useEffect(() => {
        if (collapsed || !selectedDriver) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        
        const config = METRICS[activeMetric];
        const { max: Y_MAX, grid: gridStep } = config;
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        canvas.width = rect.width * dpr;
        canvas.height = rect.height * dpr;

        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const w = rect.width;
        const h = rect.height;
        const history = historyRef.current;

        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#0a0a0f';
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        for (let val = gridStep; val <= Y_MAX; val += gridStep) {
            const y = h - (val / Y_MAX) * h;
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        }

        const drawTrace = (data, color) => {
            if (data.length < 2) return;
            ctx.strokeStyle = color;
            ctx.lineWidth = 2.5;
            ctx.lineJoin = 'round';
            ctx.beginPath();
            for (let i = 0; i < data.length; i++) {
                const x = (i / (HISTORY_LEN - 1)) * w;
                const y = h - (Math.min(data[i], Y_MAX) / Y_MAX) * h;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.globalAlpha = 0.1;
            ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath();
            ctx.fillStyle = color; ctx.fill();
            ctx.globalAlpha = 1;
        };

        const cData = history.compare[activeMetric] || [];
        const sData = history.selected[activeMetric] || [];
        if (cData.length > 1 && compareMeta) drawTrace(cData, compareMeta.color || '#38bdf8');
        if (sData.length > 1 && selectedMeta) drawTrace(sData, selectedMeta.color || '#ffffff');
    }, [telemetry, selectedDriver, compareDriver, collapsed, selectedMeta, compareMeta, activeMetric]);

    if (!selectedDriver || !selectedMeta) return null;

    const renderProfile = (stats, isCompare = false) => {
        if (!stats) return null;
        const { meta, compound, tyreAge, isSpeaking } = stats;
        return (
            <div className={`st-profile-side ${isCompare ? 'compare-side' : ''}`}>
                <div className="st-avatar-box">
                    {meta.headshot ? (
                        <img src={meta.headshot} alt={meta.fullName} className="st-avatar" />
                    ) : (
                        <div className="st-placeholder"><User size={24} /></div>
                    )}
                    {isSpeaking && <div className="st-radio-pulse"><Radio size={16} color="#ef4444" /></div>}
                </div>
                <div className="st-info">
                    <div className="st-name-row">
                        <span className="st-abbr" style={{ color: meta.color }}>
                            P{stats.position} {meta.abbr}
                        </span>
                        {meta.countryCode && (
                            <img src={`https://purecatamphetamine.github.io/country-flag-icons/3x2/${meta.countryCode}.svg`} className="st-flag" alt="" />
                        )}
                    </div>
                    <div className="st-team">{meta.teamName}</div>
                    <div className="st-tyre-row">
                         <span className="st-tyre-dot" style={{ background: COMPOUND_COLORS[compound.toUpperCase()] || '#888' }} />
                         <span className="st-tyre-label">{compound} <small>({tyreAge}L)</small></span>
                    </div>
                </div>
            </div>
        );
    };

    const currentVal = (historyRef.current.selected[activeMetric] || []).at(-1);
    const currentCompareVal = (historyRef.current.compare[activeMetric] || []).at(-1);
    const delta = (currentVal != null && currentCompareVal != null) ? (currentVal - currentCompareVal) : null;

    return (
        <div 
            className={`speed-trace-panel-v2 ${collapsed ? 'collapsed' : ''} ${compareDriver ? 'has-compare' : ''}`}
            style={{ left: pos.x, top: pos.y }}
            onMouseDown={onMouseDown}
        >
            <div className="st-main-container">
                <div className="st-profiles-wrap">
                    {renderProfile(selStats)}
                    {compareDriver && renderProfile(compStats, true)}
                </div>

                {!collapsed && (
                    <div className="st-chart-side">
                        <div className="st-chart-header">
                            <div className="st-tabs">
                                {Object.entries(METRICS).map(([key, cfg]) => (
                                    <button
                                        key={key}
                                        className={`trace-tab ${activeMetric === key ? 'active' : ''}`}
                                        onClick={(e) => { e.stopPropagation(); setActiveMetric(key); }}
                                        style={{ color: activeMetric === key ? cfg.color : '#555' }}
                                    >
                                        {cfg.label.toUpperCase()}
                                    </button>
                                ))}
                            </div>
                            <div className="st-values-row">
                                <div className="st-current-val" style={{ color: selectedMeta?.color }}>
                                    {currentVal != null ? Math.round(currentVal) : '—'}
                                    <small>{METRICS[activeMetric].unit}</small>
                                </div>
                                
                                {compareDriver && currentCompareVal != null && (
                                    <>
                                        {delta !== null && (
                                            <div className={`st-delta ${delta >= 0 ? 'pos' : 'neg'}`}>
                                                {delta >= 0 ? '+' : '-'}{Math.abs(Math.round(delta))}
                                            </div>
                                        )}
                                        <div className="st-current-val compare" style={{ color: compareMeta?.color }}>
                                            {Math.round(currentCompareVal)}
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                        <div className="st-canvas-wrap">
                            <canvas ref={canvasRef} style={{ width: '100%', height: CHART_H }} />
                        </div>
                    </div>
                )}
            </div>

            <button className="st-collapse-toggle" onClick={(e) => { e.stopPropagation(); setCollapsed(!collapsed); }}>
                {collapsed ? 'SHOW TELEMETRY ▸' : '◂ HIDE'}
            </button>
        </div>
    );
}
