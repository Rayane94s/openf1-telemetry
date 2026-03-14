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

function buildFallbackOverviewBounds(cars) {
    const carBounds = boundsFrom(cars);
    if (!carBounds) return null;

    const centerX = (carBounds.minX + carBounds.maxX) / 2;
    const centerY = (carBounds.minY + carBounds.maxY) / 2;
    const overviewSpan = Math.max(Math.max(carBounds.w, carBounds.h) * 4.5, 9000);
    const halfSpan = overviewSpan / 2;

    return {
        minX: centerX - halfSpan,
        maxX: centerX + halfSpan,
        minY: centerY - halfSpan,
        maxY: centerY + halfSpan,
        w: overviewSpan,
        h: overviewSpan,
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

function inferPitBadgePosition(points, hotspot, roadWidth) {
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

    const offset = Math.max(roadWidth * 5.4, 360);
    return {
        x: hotspot.x + dx * offset,
        y: hotspot.y + dy * offset,
    };
}

function inferStartFlagPosition(points, roadWidth) {
    const trackPoints = Array.isArray(points) ? points : [];
    if (trackPoints.length < 2) return null;

    const startPoint = trackPoints[0];
    const nextPoint = trackPoints[1] || startPoint;
    const tangentX = nextPoint.x - startPoint.x;
    const tangentY = nextPoint.y - startPoint.y;
    const angle = Math.atan2(tangentY, tangentX) * 180 / Math.PI;

    return {
        x: startPoint.x,
        y: startPoint.y,
        angle,
        width: clamp(roadWidth * 1.18, 90, 180),
        height: clamp(roadWidth * 2.4, 180, 320),
    };
}

function getSpeedZoomFactor(speed) {
    const normalizedSpeed = clamp(((speed ?? 0) - 70) / 290, 0, 1);
    const easedSpeed = normalizedSpeed * normalizedSpeed * (3 - 2 * normalizedSpeed);
    return 0.62 + easedSpeed * 0.26;
}

function getSingleFocusWidthRatio(speed, dynamicZoomEnabled = true) {
    if (!dynamicZoomEnabled) {
        return 0.34;
    }

    const normalizedSpeed = clamp(((speed ?? 0) - 70) / 290, 0, 1);
    const easedSpeed = normalizedSpeed * normalizedSpeed * (3 - 2 * normalizedSpeed);
    return 0.24 + easedSpeed * 0.28;
}

function getAverageSpeed(cars) {
    const speeds = cars.map((car) => car.speed).filter(Number.isFinite);
    if (!speeds.length) return 0;
    return speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length;
}

function clampViewBox(target, initialVB) {
    const width = Math.min(target.w, initialVB.w);
    const height = Math.min(target.h, initialVB.h);
    const maxX = initialVB.minX + initialVB.w - width;
    const maxY = initialVB.minY + initialVB.h - height;

    return {
        x: clamp(target.x, initialVB.minX, maxX),
        y: clamp(target.y, initialVB.minY, maxY),
        w: width,
        h: height,
    };
}

function hasManualViewportOffset(panOffset) {
    return Math.abs(panOffset?.x ?? 0) >= 0.5 || Math.abs(panOffset?.y ?? 0) >= 0.5;
}

function isManualViewportActive(wheelZoom, panOffset) {
    return wheelZoom > MIN_WHEEL_ZOOM + 0.01 || hasManualViewportOffset(panOffset);
}

function reframeAroundCenter(cameraTarget, dimensions) {
    if (!dimensions) return cameraTarget;

    const width = dimensions.w ?? cameraTarget.w;
    const height = dimensions.h ?? cameraTarget.h;
    const centerX = cameraTarget.x + cameraTarget.w / 2;
    const centerY = cameraTarget.y + cameraTarget.h / 2;

    return {
        x: centerX - width / 2,
        y: centerY - height / 2,
        w: width,
        h: height,
    };
}

function applyWheelZoom(cameraTarget, initialVB, wheelZoom, zoomAnchor, zoomBase = null) {
    if (wheelZoom === MIN_WHEEL_ZOOM) {
        return cameraTarget;
    }

    const baseTarget = reframeAroundCenter(cameraTarget, zoomBase);
    const nextWidth = Math.max(baseTarget.w / wheelZoom, initialVB.w / (MAX_WHEEL_ZOOM * 1.2));
    const nextHeight = Math.max(baseTarget.h / wheelZoom, initialVB.h / (MAX_WHEEL_ZOOM * 1.2));
    const anchorX = baseTarget.x + baseTarget.w * zoomAnchor.x;
    const anchorY = baseTarget.y + baseTarget.h * zoomAnchor.y;

    return clampViewBox({
        x: anchorX - nextWidth * zoomAnchor.x,
        y: anchorY - nextHeight * zoomAnchor.y,
        w: nextWidth,
        h: nextHeight,
    }, initialVB);
}

function applyPanOffset(cameraTarget, initialVB, panOffset) {
    return clampViewBox({
        x: cameraTarget.x + panOffset.x,
        y: cameraTarget.y + panOffset.y,
        w: cameraTarget.w,
        h: cameraTarget.h,
    }, initialVB);
}

function dampValue(current, target, rate, dt, snapThreshold = 0.15) {
    const delta = target - current;
    if (Math.abs(delta) <= snapThreshold) return target;
    return current + delta * (1 - Math.exp(-rate * dt));
}

function toCameraBox(viewBox) {
    return {
        x: viewBox?.x ?? viewBox?.minX ?? 0,
        y: viewBox?.y ?? viewBox?.minY ?? 0,
        w: viewBox?.w ?? 1,
        h: viewBox?.h ?? 1,
    };
}

function buildCameraTarget({ focusCars, initialVB, roadWidth, speedOverride = null, dynamicZoomEnabled = true }) {
    if (!focusCars.length) {
        return { x: initialVB.minX, y: initialVB.minY, w: initialVB.w, h: initialVB.h };
    }

    const aspect = initialVB.w / initialVB.h || 1;
    const frameSpan = Math.max(initialVB.w, initialVB.h);
    const avgSpeed = Number.isFinite(speedOverride) ? speedOverride : getAverageSpeed(focusCars);
    const speedFactor = getSpeedZoomFactor(avgSpeed);

    if (focusCars.length === 1) {
        const [car] = focusCars;
        const widthRatio = getSingleFocusWidthRatio(avgSpeed, dynamicZoomEnabled);
        const width = clamp(initialVB.w * widthRatio, initialVB.w * 0.24, initialVB.w * 0.52);
        const height = width / aspect;
        return clampViewBox({
            x: car.x - width / 2,
            y: car.y - height / 2,
            w: width,
            h: height,
        }, initialVB);
    }

    const xs = focusCars.map((car) => car.x);
    const ys = focusCars.map((car) => car.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spreadX = maxX - minX;
    const spreadY = maxY - minY;
    const separation = Math.hypot(spreadX, spreadY);
    const battleBoost = 1 - clamp(separation / (frameSpan * 0.22 || 1), 0, 1);
    const padding = clamp(
        roadWidth * 7.5 + frameSpan * (0.032 + (speedFactor - 0.62) * 0.22 - battleBoost * 0.012),
        roadWidth * 4.5,
        frameSpan * 0.12,
    );

    const widthNeeded = spreadX + padding * 2;
    const heightNeeded = spreadY + padding * 2;
    const width = Math.min(Math.max(widthNeeded, heightNeeded * aspect), initialVB.w * 0.97);
    const height = width / aspect;
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;

    return clampViewBox({
        x: centerX - width / 2,
        y: centerY - height / 2,
        w: width,
        h: height,
    }, initialVB);
}

const SECTOR_COLORS = [
    'rgba(168, 85, 247, 0.35)',  // S1 purple
    'rgba(34, 197, 94, 0.35)',   // S2 green
    'rgba(234, 179, 8, 0.35)',   // S3 yellow
];

const MIN_WHEEL_ZOOM = 1;
const MAX_WHEEL_ZOOM = 6;
const WHEEL_ZOOM_SENSITIVITY = 0.0026;
const PAN_DRAG_GAIN = 1.18;
const PAN_CAMERA_LERP = 0.32;
const TELEPORT_SETTLE_MS = 120;
const TELEPORT_CONFIRM_RADIUS = 180;

function getTeleportJumpThreshold(viewBox) {
    const frameSpan = Math.max(viewBox?.w ?? 0, viewBox?.h ?? 0) || 1;
    return clamp(frameSpan * 0.045, 700, 3200);
}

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

function speedToTrailColor(speed) {
    const normalized = clamp((speed ?? 0) / 330, 0, 1);
    const hue = 8 + normalized * 112;
    const lightness = 46 + normalized * 8;
    return `hsl(${hue}, 92%, ${lightness}%)`;
}

export default function TrackMap({ 
    telemetry, metadata, trackOutline, pitHotspot = null, confirmedOutDriverNumbers = null,
    showLabels = false,
    selectedDriver = null, compareDriver = null, hoveredDriver = null,
    activeRadioDriver = null,
    trackStyle = 'sector',
    showFps = false,
}) {
    const svgRef = useRef(null);
    const panStateRef = useRef(null);
    const animationFrameRef = useRef(null);
    const latestCarsRef = useRef([]);
    const latestFocusCountRef = useRef(0);
    const latestTargetCarsRef = useRef({});
    const lastKnownFocusCarsRef = useRef({});
    const latestFocusDriverKeysRef = useRef([]);
    const latestViewportControlsRef = useRef({
        wheelZoom: MIN_WHEEL_ZOOM,
        zoomAnchor: { x: 0.5, y: 0.5 },
        panOffset: { x: 0, y: 0 },
    });
    const latestAutoViewportRef = useRef(null);
    const manualZoomBaseRef = useRef(null);
    const zoomDynamicsRef = useRef({
        rawSpeed: NaN,
        smoothSpeed: NaN,
        acceleration: 0,
    });
    const lastFrameTimeRef = useRef(null);
    const fpsCounterRef = useRef({ frames: 0, lastSampleTs: 0 });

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

            const isOut = confirmedOutDriverNumbers?.has?.(String(driverKey)) || false;

            map[driverKey] = {
                driverKey,
                driverNumber: Number(driverKey),
                x: latest.x,
                y: latest.y,
                speed: Number.isFinite(latest.speed) ? latest.speed : null,
                isOut,
                color: driverMetaByNumber[driverKey]?.color || '#ffffff',
                label: driverMetaByNumber[driverKey]?.label || String(driverKey),
            };
        }
        return map;
    }, [telemetry, driverMetaByNumber, confirmedOutDriverNumbers]);

    const cars = useMemo(() => Object.values(targetCars).filter(c => !c.isOut), [targetCars]);

    const trackBounds = useMemo(() => {
        if (trackPoints.length > 0) return boundsFrom(trackPoints);
        return null;
    }, [trackPoints]);

    const bounds = useMemo(() => {
        if (trackBounds) return trackBounds;
        return buildFallbackOverviewBounds(cars);
    }, [trackBounds, cars]);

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

    const cameraRoadWidth = useMemo(() => {
        const span = Math.max(bounds?.w ?? 0, bounds?.h ?? 0) || 1;
        return clamp(span * 0.006, 70, 160);
    }, [bounds]);

    const focusDriverKeys = useMemo(() => {
        const keys = [];
        const seen = new Set();
        const add = (driverNumber) => {
            if (driverNumber == null) return;
            const key = String(driverNumber);
            if (seen.has(key)) return;
            seen.add(key);
            keys.push(key);
        };

        add(selectedDriver);
        add(compareDriver);

        return keys;
    }, [selectedDriver, compareDriver]);
    const focusSignature = useMemo(() => focusDriverKeys.join('|'), [focusDriverKeys]);

    const initialCameraBox = useMemo(() => toCameraBox(initialVB), [initialVB]);

    const zoomRef = useRef(initialCameraBox);
    const [zoomAnchor, setZoomAnchor] = useState({ x: 0.5, y: 0.5 });
    const [wheelZoom, setWheelZoom] = useState(MIN_WHEEL_ZOOM);
    const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
    const [isPanning, setIsPanning] = useState(false);
    const smoothRef = useRef({});
    const teleportStateRef = useRef({});
    const [frameState, setFrameState] = useState(() => ({
        cars,
        viewBox: initialVB,
    }));
    const [fps, setFps] = useState(0);

    const renderCars = frameState.cars.length > 0 ? frameState.cars : cars;
    const animatedVB = frameState.viewBox;

    const renderCarsByKey = useMemo(() => {
        const map = {};
        for (const car of renderCars) {
            map[car.driverKey] = car;
        }
        return map;
    }, [renderCars]);

    useEffect(() => {
        latestCarsRef.current = cars;
    }, [cars]);

    useEffect(() => {
        latestTargetCarsRef.current = targetCars;

        const knownCars = lastKnownFocusCarsRef.current;
        for (const [driverKey, car] of Object.entries(targetCars)) {
            knownCars[driverKey] = car;
        }
    }, [targetCars]);

    useEffect(() => {
        latestFocusCountRef.current = focusDriverKeys.length;
    }, [focusDriverKeys.length]);

    useEffect(() => {
        latestFocusDriverKeysRef.current = focusDriverKeys;
    }, [focusDriverKeys]);

    useEffect(() => {
        const liveCarsByKey = latestTargetCarsRef.current;
        const knownCarsByKey = lastKnownFocusCarsRef.current;
        const focusCars = focusDriverKeys
            .map((key) => liveCarsByKey[key] || knownCarsByKey[key])
            .filter(Boolean);

        latestAutoViewportRef.current = focusCars.length
            ? buildCameraTarget({
                focusCars,
                initialVB,
                roadWidth: cameraRoadWidth,
                speedOverride: getAverageSpeed(focusCars),
                dynamicZoomEnabled: true,
            })
            : { ...initialCameraBox };
        zoomDynamicsRef.current = {
            rawSpeed: NaN,
            smoothSpeed: NaN,
            acceleration: 0,
        };
        manualZoomBaseRef.current = null;
        setPanOffset({ x: 0, y: 0 });
    }, [cameraRoadWidth, focusDriverKeys, focusSignature, initialCameraBox, initialVB]);

    useEffect(() => {
        latestViewportControlsRef.current = { wheelZoom, zoomAnchor, panOffset };
    }, [wheelZoom, zoomAnchor, panOffset]);

    useEffect(() => {
        const manualActive = isManualViewportActive(wheelZoom, panOffset);

        if (!manualActive) {
            manualZoomBaseRef.current = null;
            return;
        }

        if (!manualZoomBaseRef.current) {
            const baseViewport = toCameraBox(latestAutoViewportRef.current || zoomRef.current);
            manualZoomBaseRef.current = {
                w: baseViewport.w,
                h: baseViewport.h,
            };
        }
    }, [wheelZoom, panOffset]);

    useEffect(() => {
        const handlePointerMove = (event) => {
            const panState = panStateRef.current;
            const svg = svgRef.current;
            if (!panState || !svg) return;

            const rect = svg.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            const deltaX = (event.clientX - panState.startClientX) * PAN_DRAG_GAIN;
            const deltaY = (event.clientY - panState.startClientY) * PAN_DRAG_GAIN;
            const nextTarget = clampViewBox({
                x: panState.baseTarget.x - (deltaX / rect.width) * panState.baseTarget.w,
                y: panState.baseTarget.y - (deltaY / rect.height) * panState.baseTarget.h,
                w: panState.baseTarget.w,
                h: panState.baseTarget.h,
            }, initialVB);

            setPanOffset({
                x: nextTarget.x - panState.referenceAutoTarget.x,
                y: nextTarget.y - panState.referenceAutoTarget.y,
            });
        };

        const handlePointerUp = () => {
            if (!panStateRef.current) return;
            panStateRef.current = null;
            setIsPanning(false);
            document.body.style.cursor = 'default';
            document.body.style.userSelect = '';
        };

        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp);
        window.addEventListener('pointercancel', handlePointerUp);

        return () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', handlePointerUp);
            window.removeEventListener('pointercancel', handlePointerUp);
        };
    }, [initialCameraBox, initialVB]);

    useEffect(() => {
        zoomRef.current = { ...initialCameraBox };
        smoothRef.current = Object.fromEntries(cars.map((car) => [car.driverKey, { x: car.x, y: car.y, angle: null }]));
        teleportStateRef.current = {};
        zoomDynamicsRef.current = {
            rawSpeed: NaN,
            smoothSpeed: NaN,
            acceleration: 0,
        };
        latestAutoViewportRef.current = { ...initialCameraBox };
        manualZoomBaseRef.current = null;
        lastFrameTimeRef.current = null;
        fpsCounterRef.current = { frames: 0, lastSampleTs: 0 };
        setFrameState({
            cars,
            viewBox: initialVB,
        });
        setFps(0);
        setZoomAnchor({ x: 0.5, y: 0.5 });
        setWheelZoom(MIN_WHEEL_ZOOM);
        setPanOffset({ x: 0, y: 0 });
    }, [initialCameraBox, initialVB]);

    useEffect(() => {
        const animate = (timestamp) => {
            const lastTs = lastFrameTimeRef.current;
            const dt = lastTs == null ? (1 / 60) : clamp((timestamp - lastTs) / 1000, 1 / 240, 0.05);
            lastFrameTimeRef.current = timestamp;

            const carAlpha = 1 - Math.exp(-dt * 14);
            const cameraAlpha = isPanning
                ? PAN_CAMERA_LERP
                : (1 - Math.exp(-dt * (latestFocusCountRef.current > 1 ? 7 : 9)));
            const currentCars = latestCarsRef.current;
            const smoothCars = smoothRef.current;
            const teleportState = teleportStateRef.current;
            const activeKeys = new Set();
            const jumpThreshold = getTeleportJumpThreshold(initialVB);

            const nextCars = currentCars.map((car) => {
                activeKeys.add(car.driverKey);
                const prev = smoothCars[car.driverKey];
                const jumpDist = prev ? Math.hypot(car.x - prev.x, car.y - prev.y) : 0;
                const pendingTeleport = teleportState[car.driverKey];

                if (!prev) {
                    smoothCars[car.driverKey] = { x: car.x, y: car.y, angle: null };
                    delete teleportState[car.driverKey];
                } else if (jumpDist > jumpThreshold) {
                    const candidateDelta = pendingTeleport
                        ? Math.hypot(car.x - pendingTeleport.x, car.y - pendingTeleport.y)
                        : Infinity;

                    if (!pendingTeleport || candidateDelta > TELEPORT_CONFIRM_RADIUS) {
                        teleportState[car.driverKey] = {
                            x: car.x,
                            y: car.y,
                            settleMs: 0,
                        };
                    } else {
                        pendingTeleport.x = car.x;
                        pendingTeleport.y = car.y;
                        pendingTeleport.settleMs += dt * 1000;
                        if (pendingTeleport.settleMs >= TELEPORT_SETTLE_MS) {
                            smoothCars[car.driverKey] = {
                                x: car.x,
                                y: car.y,
                                angle: smoothCars[car.driverKey]?.angle ?? null,
                            };
                            delete teleportState[car.driverKey];
                        }
                    }
                } else {
                    delete teleportState[car.driverKey];
                    const baseX = prev.x;
                    const baseY = prev.y;
                    prev.x = Math.abs(car.x - prev.x) < 0.05 ? car.x : prev.x + (car.x - prev.x) * carAlpha;
                    prev.y = Math.abs(car.y - prev.y) < 0.05 ? car.y : prev.y + (car.y - prev.y) * carAlpha;
                    const deltaX = prev.x - baseX;
                    const deltaY = prev.y - baseY;
                    if (Math.hypot(deltaX, deltaY) > 0.5) {
                        prev.angle = Math.atan2(deltaY, deltaX);
                    }
                }

                return {
                    ...car,
                    x: smoothCars[car.driverKey]?.x ?? car.x,
                    y: smoothCars[car.driverKey]?.y ?? car.y,
                    angle: smoothCars[car.driverKey]?.angle ?? null,
                };
            });
            const nextCarsByKey = Object.fromEntries(nextCars.map((car) => [car.driverKey, car]));
            const knownCarsByKey = lastKnownFocusCarsRef.current;
            for (const car of nextCars) {
                knownCarsByKey[car.driverKey] = {
                    ...car,
                    speed: Number.isFinite(car.speed) ? car.speed : null,
                };
            }

            for (const driverKey of Object.keys(smoothCars)) {
                if (!activeKeys.has(driverKey)) delete smoothCars[driverKey];
            }
            for (const driverKey of Object.keys(teleportState)) {
                if (!activeKeys.has(driverKey)) delete teleportState[driverKey];
            }

            const liveCarsByKey = latestTargetCarsRef.current;
            const focusKeys = latestFocusDriverKeysRef.current;
            const hasFocusSelection = focusKeys.length > 0;
            const focusCars = focusKeys
                .map((key) => {
                    const liveCar = liveCarsByKey[key] || knownCarsByKey[key];
                    if (!liveCar) return null;
                    const smoothedCar = nextCarsByKey[key];
                    return smoothedCar ? { ...liveCar, x: smoothedCar.x, y: smoothedCar.y } : liveCar;
                })
                .filter(Boolean);
            const zoomDynamics = zoomDynamicsRef.current;

            if (focusCars.length > 0) {
                const avgSpeed = getAverageSpeed(focusCars);
                if (!Number.isFinite(zoomDynamics.rawSpeed)) {
                    zoomDynamics.rawSpeed = avgSpeed;
                    zoomDynamics.smoothSpeed = avgSpeed;
                    zoomDynamics.acceleration = 0;
                } else {
                    const acceleration = clamp((avgSpeed - zoomDynamics.rawSpeed) / dt, -120, 120);
                    zoomDynamics.rawSpeed = avgSpeed;
                    zoomDynamics.acceleration = acceleration;
                    const projectedSpeed = clamp(avgSpeed + acceleration * 0.22, 0, 380);
                    const followRate = 2.6 + Math.min(Math.abs(acceleration) / 22, 4.6);
                    const zoomAlpha = 1 - Math.exp(-dt * followRate);
                    zoomDynamics.smoothSpeed += (projectedSpeed - zoomDynamics.smoothSpeed) * zoomAlpha;
                }
            } else if (!hasFocusSelection) {
                zoomDynamics.rawSpeed = NaN;
                zoomDynamics.smoothSpeed = NaN;
                zoomDynamics.acceleration = 0;
            }

            const viewportControls = latestViewportControlsRef.current;
            const baseTarget = hasFocusSelection && focusCars.length === 0
                ? toCameraBox(latestAutoViewportRef.current || zoomRef.current)
                : buildCameraTarget({
                    focusCars,
                    initialVB,
                    roadWidth: cameraRoadWidth,
                    speedOverride: zoomDynamics.smoothSpeed,
                    dynamicZoomEnabled: true,
                });
            const autoViewport = latestAutoViewportRef.current
                ? toCameraBox(latestAutoViewportRef.current)
                : { ...baseTarget };
            autoViewport.x = dampValue(autoViewport.x, baseTarget.x, 4.2, dt, 0.1);
            autoViewport.y = dampValue(autoViewport.y, baseTarget.y, 4.2, dt, 0.1);
            autoViewport.w = dampValue(autoViewport.w, baseTarget.w, 2.1, dt, 0.2);
            autoViewport.h = dampValue(autoViewport.h, baseTarget.h, 2.1, dt, 0.2);
            latestAutoViewportRef.current = autoViewport;

            const autoView = isPanning && panStateRef.current?.referenceAutoTarget
                ? panStateRef.current.referenceAutoTarget
                : applyWheelZoom(
                    autoViewport,
                    initialVB,
                    viewportControls.wheelZoom,
                    viewportControls.zoomAnchor,
                    manualZoomBaseRef.current,
                );
            const targetView = applyPanOffset(autoView, initialVB, viewportControls.panOffset);
            const cur = zoomRef.current;
            const dx = targetView.x - cur.x;
            const dy = targetView.y - cur.y;
            const dw = targetView.w - cur.w;
            const dh = targetView.h - cur.h;

            cur.x = Math.abs(dx) < 0.15 ? targetView.x : cur.x + dx * cameraAlpha;
            cur.y = Math.abs(dy) < 0.15 ? targetView.y : cur.y + dy * cameraAlpha;
            cur.w = Math.abs(dw) < 0.15 ? targetView.w : cur.w + dw * cameraAlpha;
            cur.h = Math.abs(dh) < 0.15 ? targetView.h : cur.h + dh * cameraAlpha;

            setFrameState({
                cars: nextCars,
                viewBox: {
                    minX: cur.x,
                    minY: cur.y,
                    w: cur.w,
                    h: cur.h,
                },
            });

            if (showFps) {
                const fpsCounter = fpsCounterRef.current;
                fpsCounter.frames += 1;
                if (!fpsCounter.lastSampleTs) fpsCounter.lastSampleTs = timestamp;
                if (timestamp - fpsCounter.lastSampleTs >= 250) {
                    setFps(Math.round((fpsCounter.frames * 1000) / (timestamp - fpsCounter.lastSampleTs)));
                    fpsCounter.frames = 0;
                    fpsCounter.lastSampleTs = timestamp;
                }
            }

            animationFrameRef.current = requestAnimationFrame(animate);
        };

        animationFrameRef.current = requestAnimationFrame(animate);
        return () => {
            if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
        };
    }, [initialVB, cameraRoadWidth, isPanning, showFps]);

    useEffect(() => {
        if (!showFps && fps !== 0) setFps(0);
    }, [showFps, fps]);

    const handlePointerDown = (event) => {
        if (event.button !== 0) return;

        const svg = svgRef.current;
        if (!svg) return;

        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        panStateRef.current = {
            startClientX: event.clientX,
            startClientY: event.clientY,
            baseTarget: { ...zoomRef.current },
            referenceAutoTarget: applyWheelZoom(
                toCameraBox(latestAutoViewportRef.current || zoomRef.current),
                initialVB,
                latestViewportControlsRef.current.wheelZoom,
                latestViewportControlsRef.current.zoomAnchor,
            ),
        };
        setIsPanning(true);
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
    };

    const handleWheel = (event) => {
        event.preventDefault();

        const svg = svgRef.current;
        if (svg) {
            const rect = svg.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                setZoomAnchor({
                    x: clamp((event.clientX - rect.left) / rect.width, 0.05, 0.95),
                    y: clamp((event.clientY - rect.top) / rect.height, 0.05, 0.95),
                });
            }
        }

        setWheelZoom((currentZoom) => {
            const nextZoom = clamp(
                currentZoom * Math.exp(-event.deltaY * WHEEL_ZOOM_SENSITIVITY),
                MIN_WHEEL_ZOOM,
                MAX_WHEEL_ZOOM,
            );

            return Math.abs(nextZoom - currentZoom) < 0.001 ? currentZoom : nextZoom;
        });
    };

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
    const startFlag = inferStartFlagPosition(trackPoints, roadWidth);
    const startFlagCell = clamp((startFlag?.width || roadWidth) / 2, 22, 40);
    const miniMapSize = clamp(Math.min(initialVB.w, initialVB.h) * 0.19, 160, 240);
    const trailDriverKeys = [selectedDriver, compareDriver]
        .filter((driverNumber) => driverNumber != null)
        .map((driverNumber) => String(driverNumber));
    const isPlainTrack = trackStyle === 'plain';
    const isSectorTrack = trackStyle === 'sector';
    const isHeatTrack = trackStyle === 'heat';

    const computeLabel = (driverNum) => {
        if (!driverNum || !bounds) return null;
        const car = renderCarsByKey[String(driverNum)] || targetCars[String(driverNum)];
        if (!car) return null;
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
    const persistentLabelKeys = new Set([
        selectedLabel?.car?.driverKey,
        compareLabel?.car?.driverKey,
        hoveredLabel?.car?.driverKey,
        radioLabel?.car?.driverKey,
    ].filter(Boolean));
    const persistentLabels = showLabels
        ? renderCars
            .filter((car) => !persistentLabelKeys.has(car.driverKey))
            .map((car) => computeLabel(car.driverNumber))
            .filter(Boolean)
        : [];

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
        <div className="minimal-track-stage">
        <svg
            ref={svgRef}
            className={`minimal-track-svg${isPanning ? ' is-panning' : ''}`}
            width="100%"
            height="100%"
            viewBox={`${animatedVB.minX} ${animatedVB.minY} ${animatedVB.w} ${animatedVB.h}`}
            preserveAspectRatio="xMidYMid meet"
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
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

            <defs>
                <pattern
                    id="track-start-flag-pattern"
                    width={startFlagCell * 2}
                    height={startFlagCell * 2}
                    patternUnits="userSpaceOnUse"
                >
                    <rect width={startFlagCell * 2} height={startFlagCell * 2} fill="#f7f7f7" />
                    <rect width={startFlagCell} height={startFlagCell} fill="#111" />
                    <rect x={startFlagCell} y={startFlagCell} width={startFlagCell} height={startFlagCell} fill="#111" />
                </pattern>
            </defs>

            {centerPath && (
                <>
                    <path
                        d={centerPath}
                        fill="none"
                        stroke={isPlainTrack ? '#c7ced6' : '#d9d9d9'}
                        strokeWidth={roadEdgeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="0.96"
                    />
                    <path
                        d={centerPath}
                        fill="none"
                        stroke={isPlainTrack ? '#10151c' : '#181818'}
                        strokeWidth={roadWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="1"
                    />
                    {!isPlainTrack && (
                        <path
                            d={centerPath}
                            fill="none"
                            stroke="#f2f2f2"
                            strokeWidth={centerLineStroke}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            opacity="0.9"
                        />
                    )}
                </>
            )}

            {isSectorTrack && sectorPaths.map((sp, i) => sp && (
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

            {startFlag && (
                <g className="start-flag-layer" transform={`rotate(${startFlag.angle} ${startFlag.x} ${startFlag.y})`}>
                    <rect
                        x={startFlag.x - startFlag.width / 2}
                        y={startFlag.y - startFlag.height / 2}
                        width={startFlag.width}
                        height={startFlag.height}
                        rx={clamp(dotRadius * 0.12, 6, 12)}
                        fill="url(#track-start-flag-pattern)"
                        stroke="rgba(255, 255, 255, 0.96)"
                        strokeWidth={clamp(dotStroke * 0.72, 6, 10)}
                    />
                    <rect
                        x={startFlag.x - startFlag.width / 2}
                        y={startFlag.y - startFlag.height / 2}
                        width={startFlag.width}
                        height={startFlag.height}
                        rx={clamp(dotRadius * 0.12, 6, 12)}
                        fill="none"
                        stroke="rgba(17, 17, 17, 0.88)"
                        strokeWidth={clamp(dotStroke * 0.22, 2, 3)}
                    />
                </g>
            )}

            {pitHotspot?.hotspot?.x != null && pitHotspot?.hotspot?.y != null && (() => {
                const badge = inferPitBadgePosition(trackPoints, pitHotspot.hotspot, roadWidth);
                if (!badge) return null;
                return (
                    <g className="pit-hotspot-layer">
                        <path
                            d={`M ${pitHotspot.hotspot.x} ${pitHotspot.hotspot.y} L ${badge.x} ${badge.y}`}
                            fill="none"
                            stroke="rgba(251, 146, 60, 0.24)"
                            strokeWidth={clamp(dotStroke * 0.38, 4, 7)}
                            strokeLinecap="round"
                            strokeDasharray="18 14"
                        />
                        <circle
                            cx={badge.x}
                            cy={badge.y}
                            r={clamp(dotRadius * 1.95, 110, 180)}
                            fill="rgba(249, 115, 22, 0.07)"
                            stroke="rgba(251, 146, 60, 0.52)"
                            strokeWidth={clamp(dotStroke * 0.7, 6, 12)}
                            strokeDasharray="20 15"
                        />
                        <text
                            x={badge.x}
                            y={badge.y}
                            dy=".36em"
                            textAnchor="middle"
                            fill="#fff"
                            fontSize={clamp(labelFontSize * 8.5, 120, 210)}
                            fontWeight="900"
                            fontFamily="Arial, Helvetica, sans-serif"
                        >
                            P
                        </text>
                    </g>
                );
            })()}

            {isHeatTrack && trailDriverKeys.map((driverKey) => {
                const history = telemetry?.[driverKey]?.history;
                if (!Array.isArray(history) || history.length < 2) return null;

                return (
                    <g key={`trail-${driverKey}`} className="speed-trail-layer">
                        {history.map((point, index) => {
                            if (index === 0) return null;
                            const prevPoint = history[index - 1];
                            if (!isFiniteCoord(prevPoint?.x) || !isFiniteCoord(prevPoint?.y) || !isFiniteCoord(point?.x) || !isFiniteCoord(point?.y)) {
                                return null;
                            }

                            const jump = Math.hypot(point.x - prevPoint.x, point.y - prevPoint.y);
                            if (jump > roadWidth * 18) return null;

                            return (
                                <line
                                    key={`${driverKey}-${index}`}
                                    x1={prevPoint.x}
                                    y1={prevPoint.y}
                                    x2={point.x}
                                    y2={point.y}
                                    stroke={speedToTrailColor(prevPoint.speed)}
                                    strokeWidth={clamp(roadWidth * 0.34, 10, 26)}
                                    strokeLinecap="round"
                                    opacity={0.18 + 0.72 * (index / history.length)}
                                />
                            );
                        })}
                    </g>
                );
            })}

            {/* Render cars */}
            {renderCars.map((car) => {
                const isDimmed = isDimMode && !highlightedKeys.has(car.driverKey);
                const isRadio = String(car.driverNumber) === String(activeRadioDriver);
                const arrowAngle = car.angle != null ? (car.angle * 180 / Math.PI) + 90 : 0;
                const aH = dotRadius * 2.4;
                const aW = dotRadius * 0.58;
                const arrowPts = `0,${-aH * 0.62} ${aW},${aH * 0.38} 0,${aH * 0.07} ${-aW},${aH * 0.38}`;

                return (
                    <g key={car.driverKey} opacity={isDimmed ? 0.55 : 1}>
                        {isRadio && (
                            <circle
                                cx={car.x}
                                cy={car.y}
                                r={dotRadius * 1.15}
                                fill="none"
                                stroke="#ef4444"
                                className="radio-highlight"
                            />
                        )}
                        <polygon
                            points={arrowPts}
                            fill={isDimmed ? '#888' : car.color}
                            stroke={isDimmed ? '#bbb' : '#f0f0f0'}
                            strokeWidth={dotStroke * 0.55}
                            strokeLinejoin="round"
                            transform={`translate(${car.x}, ${car.y}) rotate(${arrowAngle})`}
                        />
                    </g>
                );
            })}

            {persistentLabels.map((label) => renderLabelGroup(label, `persistent-${label.car.driverKey}`))}
            {renderLabelGroup(selectedLabel, 'selected')}
            {renderLabelGroup(compareLabel, 'compare')}
            {renderLabelGroup(hoveredLabel, 'hovered')}
            {renderLabelGroup(radioLabel, 'radio')}
        </svg>

        {(centerPath && (focusDriverKeys.length > 0 || wheelZoom > 1.05)) && (
            <div
                style={{
                    position: 'absolute',
                    right: 14,
                    bottom: showFps ? 52 : 14,
                    width: miniMapSize,
                    height: miniMapSize,
                    background: 'rgba(8, 10, 14, 0.82)',
                    border: '1px solid rgba(255, 255, 255, 0.16)',
                    borderRadius: 10,
                    overflow: 'hidden',
                    pointerEvents: 'none',
                    backdropFilter: 'blur(6px)',
                }}
            >
                <svg
                    width="100%"
                    height="100%"
                    viewBox={`${initialVB.minX} ${initialVB.minY} ${initialVB.w} ${initialVB.h}`}
                    preserveAspectRatio="xMidYMid meet"
                >
                    <path
                        d={centerPath}
                        fill="none"
                        stroke="#4b5563"
                        strokeWidth={roadEdgeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="0.95"
                    />
                    <path
                        d={centerPath}
                        fill="none"
                        stroke="#161b22"
                        strokeWidth={roadWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="1"
                    />
                    {renderCars.map((car) => (
                        <circle
                            key={`mini-${car.driverKey}`}
                            cx={car.x}
                            cy={car.y}
                            r={clamp(dotRadius * 0.5, 18, 30)}
                            fill={car.color}
                            stroke="rgba(255, 255, 255, 0.72)"
                            strokeWidth={clamp(dotStroke * 0.45, 2, 4)}
                        />
                    ))}
                    <rect
                        x={animatedVB.minX}
                        y={animatedVB.minY}
                        width={animatedVB.w}
                        height={animatedVB.h}
                        fill="rgba(255, 255, 255, 0.05)"
                        stroke="rgba(255, 255, 255, 0.58)"
                        strokeWidth={clamp(roadWidth * 0.18, 4, 10)}
                        rx={clamp(roadWidth * 0.2, 10, 22)}
                    />
                </svg>
            </div>
        )}

        {showFps && (
            <div className="track-fps-overlay">FPS {fps || '...'}</div>
        )}
        </div>
    );
}
