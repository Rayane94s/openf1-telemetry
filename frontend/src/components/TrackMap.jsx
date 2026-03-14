import React, { useMemo, useRef, useEffect, useState } from 'react';

const isFiniteCoord = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const quantile = (values, q) => {
    if (!values || values.length === 0) return NaN;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = (sorted.length - 1) * q;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    const t = idx - lo;
    return sorted[lo] * (1 - t) + sorted[hi] * t;
};

function boundsFrom(points) {
    if (!points || points.length === 0) return null;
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

    return {
        minX,
        maxX,
        minY,
        maxY,
        w: maxX - minX,
        h: maxY - minY,
    };
}

function toPath(points) {
    if (!points || points.length < 2) return null;

    const steps = [];
    for (let i = 1; i < points.length; i += 1) {
        steps.push(Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    }
    const p90 = quantile(steps, 0.9);
    const jumpThreshold = Number.isFinite(p90) ? Math.min(Math.max(p90 * 6, 250), 4000) : 1000;

    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1];
        const curr = points[i];
        const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
        d += dist > jumpThreshold ? ` M ${curr.x} ${curr.y}` : ` L ${curr.x} ${curr.y}`;
    }
    return d;
}

function toSectorPaths(points) {
    if (!points || points.length < 6) return [null, null, null];
    const third = Math.floor(points.length / 3);
    return [
        toPath(points.slice(0, third + 1)),
        toPath(points.slice(third, third * 2 + 1)),
        toPath(points.slice(third * 2)),
    ];
}

const SECTOR_COLORS = [
    'rgba(168, 85, 247, 0.35)',  // S1 purple
    'rgba(34, 197, 94, 0.35)',   // S2 green
    'rgba(234, 179, 8, 0.35)',   // S3 yellow
];

function sanitizeTrackPoints(points) {
    const finite = (points || []).filter((p) => isFiniteCoord(p.x) && isFiniteCoord(p.y));
    if (finite.length < 3) return finite;

    const deduped = [];
    let prev = null;
    for (const p of finite) {
        if (!prev || p.x !== prev.x || p.y !== prev.y) {
            deduped.push({ x: p.x, y: p.y });
            prev = p;
        }
    }
    if (deduped.length < 3) return deduped;

    const xs = deduped.map((p) => p.x);
    const ys = deduped.map((p) => p.y);
    const x01 = quantile(xs, 0.01);
    const x99 = quantile(xs, 0.99);
    const y01 = quantile(ys, 0.01);
    const y99 = quantile(ys, 0.99);
    const xPad = Math.max(50, (x99 - x01) * 0.25);
    const yPad = Math.max(50, (y99 - y01) * 0.25);

    let bounded = deduped.filter(
        (p) =>
            p.x >= x01 - xPad
            && p.x <= x99 + xPad
            && p.y >= y01 - yPad
            && p.y <= y99 + yPad
    );
    if (bounded.length < 3) bounded = deduped;

    const steps = [];
    for (let i = 1; i < bounded.length; i += 1) {
        steps.push(Math.hypot(bounded[i].x - bounded[i - 1].x, bounded[i].y - bounded[i - 1].y));
    }
    const p90 = quantile(steps, 0.9);
    const jumpThreshold = Number.isFinite(p90) ? Math.min(Math.max(p90 * 6, 250), 4000) : 1000;

    const filtered = [bounded[0]];
    for (let i = 1; i < bounded.length; i += 1) {
        const last = filtered[filtered.length - 1];
        const next = bounded[i];
        const jump = Math.hypot(next.x - last.x, next.y - last.y);
        if (jump <= jumpThreshold) filtered.push(next);
    }

    return filtered.length >= 3 ? filtered : bounded;
}

export default function TrackMap({ 
    telemetry, metadata, trackOutline, showLabels = false, 
    selectedDriver = null, compareDriver = null, hoveredDriver = null,
    activeRadioDriver = null 
}) {
    const svgRef = useRef(null);

    const driverMetaByNumber = useMemo(() => {
        const map = {};
        for (const d of metadata?.drivers || []) {
            const key = String(d.driver_number);
            map[key] = {
                color: d?.team_colour ? `#${d.team_colour}` : '#ffffff',
                label: d?.name_acronym || String(d.driver_number),
            };
        }
        return map;
    }, [metadata]);

    const trackPoints = useMemo(() => {
        return sanitizeTrackPoints(trackOutline?.points || []);
    }, [trackOutline]);

    const targetCars = useMemo(() => {
        const map = {};
        for (const [driverKey, data] of Object.entries(telemetry || {})) {
            const latest = data?.latest;
            if (!latest || !isFiniteCoord(latest.x) || !isFiniteCoord(latest.y)) continue;
            
            const isOut = data?.history?.[data.history.length - 1]?.isOut || false;

            map[driverKey] = {
                driverKey,
                driverNumber: Number(driverKey),
                x: latest.x,
                y: latest.y,
                isOut,
                color: driverMetaByNumber[driverKey]?.color || '#ffffff',
                label: driverMetaByNumber[driverKey]?.label || String(driverKey),
            };
        }
        return map;
    }, [telemetry, driverMetaByNumber]);

    const cars = useMemo(() => Object.values(targetCars).filter(c => !c.isOut), [targetCars]);

    // Smooth car positions via lerp
    const smoothRef = useRef({});
    const [smoothCars, setSmoothCars] = useState([]);
    const rafRef = useRef(null);

    useEffect(() => {
        const LERP = 0.15;
        let running = true;

        const tick = () => {
            if (!running) return;
            const current = smoothRef.current;
            let changed = false;

            for (const car of cars) {
                const prev = current[car.driverKey];
                const jumpDist = prev ? Math.hypot(car.x - prev.x, car.y - prev.y) : 0;

                if (!prev || jumpDist > 400.0) {
                    current[car.driverKey] = { x: car.x, y: car.y };
                    changed = true;
                } else {
                    const dx = car.x - prev.x;
                    const dy = car.y - prev.y;
                    if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
                        prev.x += dx * LERP;
                        prev.y += dy * LERP;
                        changed = true;
                    } else {
                        prev.x = car.x;
                        prev.y = car.y;
                    }
                }
            }

            if (changed) {
                setSmoothCars(cars.map(c => ({
                    ...c,
                    x: current[c.driverKey]?.x ?? c.x,
                    y: current[c.driverKey]?.y ?? c.y,
                })));
            }

            rafRef.current = requestAnimationFrame(tick);
        };

        rafRef.current = requestAnimationFrame(tick);
        return () => {
            running = false;
            if (rafRef.current) cancelAnimationFrame(rafRef.current);
        };
    }, [cars]);

    const renderCars = smoothCars.length > 0 ? smoothCars : cars;
    const sourcePoints = trackPoints.length > 0 ? trackPoints : renderCars;
    const bounds = boundsFrom(sourcePoints);

    // ALL HOOKS MUST BE ABOVE THIS LINE
    const sectorPaths = useMemo(() => toSectorPaths(trackPoints), [trackPoints]);
    
    // Zoom toward selected driver
    const initialVB = useMemo(() => {
        if (!bounds) return { minX: 0, minY: 0, w: 1000, h: 1000 };
        const span = Math.max(bounds.w, bounds.h) || 1;
        const roadWidth = clamp(span * 0.006, 70, 160);
        const pad = span * 0.055 + roadWidth * 1.4;
        return {
            minX: bounds.minX - pad,
            minY: bounds.minY - pad,
            w: bounds.w + pad * 2,
            h: bounds.h + pad * 2,
        };
    }, [bounds]);

    const zoomRef = useRef({ x: initialVB.minX, y: initialVB.minY, w: initialVB.w, h: initialVB.h });
    const [animatedVB, setAnimatedVB] = useState(initialVB);

    useEffect(() => {
        const ZOOM_LERP = 0.08;
        let running = true;
        let target;

        const focusDriver = selectedDriver || activeRadioDriver;
        if (focusDriver && !compareDriver && targetCars[String(focusDriver)]) {
            const car = targetCars[String(focusDriver)];
            const zoomW = initialVB.w * 0.55;
            const zoomH = initialVB.h * 0.55;
            target = {
                x: car.x - zoomW / 2,
                y: car.y - zoomH / 2,
                w: zoomW,
                h: zoomH,
            };
        } else {
            target = { x: initialVB.minX, y: initialVB.minY, w: initialVB.w, h: initialVB.h };
        }

        const animate = () => {
            if (!running) return;
            const cur = zoomRef.current;
            const dx = target.x - cur.x;
            const dy = target.y - cur.y;
            const dw = target.w - cur.w;
            const dh = target.h - cur.h;

            if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(dw) > 0.5 || Math.abs(dh) > 0.5) {
                cur.x += dx * ZOOM_LERP;
                cur.y += dy * ZOOM_LERP;
                cur.w += dw * ZOOM_LERP;
                cur.h += dh * ZOOM_LERP;
                setAnimatedVB({ minX: cur.x, minY: cur.y, w: cur.w, h: cur.h });
            }
            requestAnimationFrame(animate);
        };
        const raf = requestAnimationFrame(animate);
        return () => { running = false; cancelAnimationFrame(raf); };
    }, [selectedDriver, activeRadioDriver, compareDriver, targetCars, initialVB]);

    if (!bounds) {
        return <div className="minimal-map-empty">Waiting for telemetry…</div>;
    }

    const span = Math.max(bounds.w, bounds.h) || 1;
    const roadWidth = clamp(span * 0.006, 70, 160);
    const roadEdgeWidth = roadWidth + clamp(roadWidth * 0.18, 10, 26);
    const centerLineStroke = clamp(roadWidth * 0.11, 4, 10);
    const dotRadius = clamp(roadWidth * 0.78, 44, 84);
    const dotStroke = clamp(dotRadius * 0.18, 4, 11);
    const labelFontSize = clamp(dotRadius * 0.62, 14, 28);
    const centerPath = toPath(trackPoints);

    const computeLabel = (driverNum) => {
        if (!driverNum || !targetCars[String(driverNum)] || !bounds) return null;
        const car = targetCars[String(driverNum)];
        const offset = dotRadius * 11.0;
        const textSize = dotRadius * 2.5;
        const boxW = dotRadius * 8;
        const boxH = dotRadius * 4;

        const centerX = bounds.minX + bounds.w / 2;
        const centerY = bounds.minY + bounds.h / 2;
        let vx = car.x - centerX;
        let vy = car.y - centerY;
        const len = Math.hypot(vx, vy) || 1;
        vx /= len;
        vy /= len;

        const lx = car.x + vx * offset;
        const ly = car.y + vy * offset;

        let rectX = lx;
        if (vx < 0) rectX = lx - boxW;

        return { car, lx, ly, rectX, boxW, boxH, vx, textSize };
    };

    const selectedLabel = computeLabel(selectedDriver);
    const compareLabel = computeLabel(compareDriver);
    const hoveredLabel = (hoveredDriver && hoveredDriver !== selectedDriver && hoveredDriver !== compareDriver) ? computeLabel(hoveredDriver) : null;
    const radioLabel = (activeRadioDriver && activeRadioDriver !== selectedDriver && activeRadioDriver !== compareDriver && activeRadioDriver !== hoveredDriver) 
        ? computeLabel(activeRadioDriver) : null;

    const isDimMode = !!selectedDriver || !!compareDriver || !!activeRadioDriver;

    const highlightedKeys = new Set();
    if (selectedDriver) highlightedKeys.add(String(selectedDriver));
    if (compareDriver) highlightedKeys.add(String(compareDriver));
    if (hoveredDriver) highlightedKeys.add(String(hoveredDriver));
    if (activeRadioDriver) highlightedKeys.add(String(activeRadioDriver));

    const renderLabelGroup = (label, type) => {
        if (!label) return null;
        const isRadio = String(label.car.driverNumber) === String(activeRadioDriver);
        
        return (
            <g key={`label-${type}`}>
                <line
                    x1={label.car.x} y1={label.car.y}
                    x2={label.lx} y2={label.ly}
                    stroke={label.car.color}
                    strokeWidth={dotStroke * 1.5} opacity="0.9"
                />
                <rect
                    x={label.rectX}
                    y={label.ly - label.boxH / 2}
                    width={label.boxW} height={label.boxH}
                    fill="#111111" stroke={label.car.color}
                    strokeWidth={dotStroke} rx={dotRadius * 0.5}
                />
                <text
                    x={label.rectX + label.boxW / 2}
                    y={label.ly} dy=".35em" textAnchor="middle"
                    fill="#ffffff" fontSize={label.textSize}
                    fontWeight="900" fontFamily="Arial, Helvetica, sans-serif"
                >
                    {label.car.label}
                </text>
                {isRadio && (
                    <g transform={`translate(${label.rectX + label.boxW + label.textSize * 0.5}, ${label.ly - label.textSize * 0.5}) scale(${label.textSize / 20})`}>
                         <path d="M11 5L6 9H2v6h4l5 4V5z" fill="white" />
                         <path d="M15 8.5a4 4 0 0 1 0 7" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
                    </g>
                )}
            </g>
        );
    };

    return (
        <svg
            ref={svgRef}
            className="minimal-track-svg"
            width="100%"
            height="100%"
            viewBox={`${animatedVB.minX} ${animatedVB.minY} ${animatedVB.w} ${animatedVB.h}`}
            preserveAspectRatio="xMidYMid meet"
        >
            <style>
                {`
                    @keyframes radio-pulse {
                        0% { r: ${dotRadius}; opacity: 0.8; stroke-width: ${dotStroke}; }
                        100% { r: ${dotRadius * 2.2}; opacity: 0; stroke-width: ${dotStroke * 0.5}; }
                    }
                    .radio-highlight {
                        animation: radio-pulse 1.5s infinite;
                    }
                `}
            </style>

            {centerPath && (
                <>
                    <path
                        d={centerPath}
                        fill="none"
                        stroke="#d9d9d9"
                        strokeWidth={roadEdgeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="0.96"
                    />
                    <path
                        d={centerPath}
                        fill="none"
                        stroke="#181818"
                        strokeWidth={roadWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="1"
                    />
                    <path
                        d={centerPath}
                        fill="none"
                        stroke="#f2f2f2"
                        strokeWidth={centerLineStroke}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="0.9"
                    />
                </>
            )}

            {sectorPaths.map((sp, i) => sp && (
                <path
                    key={`sector-${i}`}
                    d={sp}
                    fill="none"
                    stroke={SECTOR_COLORS[i]}
                    strokeWidth={roadWidth * 0.7}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="1"
                />
            ))}

            {/* Render cars */}
            {cars.map((car) => {
                const isDimmed = isDimMode && !highlightedKeys.has(car.driverKey);
                const isRadio = String(car.driverNumber) === String(activeRadioDriver);
                
                return (
                    <g key={car.driverKey} opacity={isDimmed ? 0.6 : 1}>
                        {isRadio && (
                            <circle
                                cx={car.x}
                                cy={car.y}
                                r={dotRadius}
                                fill="none"
                                stroke="#ef4444"
                                className="radio-highlight"
                            />
                        )}
                        <circle
                            cx={car.x}
                            cy={car.y}
                            r={dotRadius}
                            fill={isDimmed ? '#777' : car.color}
                            stroke={isDimmed ? '#aaa' : '#f8f8f8'}
                            strokeWidth={isRadio ? dotStroke * 1.5 : dotStroke}
                            shapeRendering="optimizeSpeed"
                        />
                    </g>
                );
            })}

            {renderLabelGroup(selectedLabel, 'selected')}
            {renderLabelGroup(compareLabel, 'compare')}
            {renderLabelGroup(hoveredLabel, 'hovered')}
            {renderLabelGroup(radioLabel, 'radio')}
        </svg>
    );
}
