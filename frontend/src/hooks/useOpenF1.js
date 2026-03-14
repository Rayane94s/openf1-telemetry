import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { fetchApiJson, getTelemetryWsUrl } from '../lib/api';

function parseTimestampMs(value) {
    if (!value) return NaN;
    const raw = String(value).trim();
    const normalized = raw
        .replace(/(\.\d{3})\d+(Z)$/i, '$1$2')
        .replace(/(\.\d{3})\d+([+-]\d{2}:\d{2})$/i, '$1$2');
    return Date.parse(normalized);
}

export function useOpenF1() {
    const [isConnected, setIsConnected] = useState(false);
    const [isPreparingReplay, setIsPreparingReplay] = useState(false);
    const [metadata, setMetadata] = useState({ drivers: [] });
    const [raceInfo, setRaceInfo] = useState(null);
    const [trackOutline, setTrackOutline] = useState(null);
    const [telemetry, setTelemetry] = useState({});
    const [radioMessages, setRadioMessages] = useState([]);
    const [replayCursor, setReplayCursor] = useState(null);
    const [replayStartDate, setReplayStartDate] = useState(null);
    const [replayDurationMs, setReplayDurationMs] = useState(null);
    const [config, setConfig] = useState({
        mode: 'historical',
        session_key: null,
        session_start: null,
        resume_from: null,
        delay_seconds: 0.0,
        playback_speed: 1.0,
        target_fps: 24,
        enable_incidents: false,
        compact_mode: true,
        timeline_mode: true,
    });

    const wsRef = useRef(null);
    const flushTimerRef = useRef(null);
    const connectTokenRef = useRef(0);
    const pendingTelemetryRef = useRef({});
    const pendingReplayCursorRef = useRef(null);

    const replayPrepareRef = useRef({});

    const ensureReplayPrepared = useCallback(async (streamConfig, token = null) => {
        if (streamConfig.mode !== 'historical' || !streamConfig.timeline_mode) {
            return null;
        }

        const safeFps = Math.max(10, Math.min(40, Math.round(streamConfig.target_fps || 24)));
        const cacheKey = `${streamConfig.session_key}:${safeFps}`;
        let pending = replayPrepareRef.current[cacheKey];

        if (!pending) {
            const timeoutMs = 30000;
            const fetchPromise = fetchApiJson(
                `/replay-metadata?session_key=${streamConfig.session_key}&fps=${safeFps}`
            );
            const timeoutPromise = new Promise((_, reject) =>
                setTimeout(() => reject(new Error('Replay preparation timed out after 30s')), timeoutMs)
            );
            pending = Promise.race([fetchPromise, timeoutPromise]);
            replayPrepareRef.current[cacheKey] = pending.finally(() => {
                delete replayPrepareRef.current[cacheKey];
            });
        }

        const meta = await pending;
        if (meta?.replay_start_date && (token === null || connectTokenRef.current === token)) {
            setReplayStartDate(meta.replay_start_date);
        }
        return meta;
    }, []);

    const flushTelemetry = useCallback(() => {
        flushTimerRef.current = null;
        const pending = pendingTelemetryRef.current;
        pendingTelemetryRef.current = {};

        const replayDate = pendingReplayCursorRef.current;
        pendingReplayCursorRef.current = null;
        if (replayDate) {
            setReplayCursor(replayDate);
        }

        const entries = Object.entries(pending);
        if (entries.length === 0) return;

        setTelemetry((prev) => {
            const next = { ...prev };
            for (const [driverKey, packet] of entries) {
                const prevHistory = prev[driverKey]?.history || [];
                next[driverKey] = {
                    latest: packet,
                    history: [...prevHistory.slice(-180), packet],
                };
            }
            return next;
        });
    }, []);

    // Driver metadata for color mapping.
    useEffect(() => {
        if (!config.session_key) return;
        fetchApiJson(`/metadata?session_key=${config.session_key}`)
            .then((data) => { if (data) setMetadata(data); })
            .catch((err) => console.error('Failed to fetch metadata', err));
    }, [config.session_key]);

    // Session-specific track in the same coordinate space as telemetry.
    useEffect(() => {
        if (!config.session_key) return;
        fetchApiJson(`/track?session_key=${config.session_key}`)
            .then((data) => {
                if (data?.points?.length > 0) {
                    setTrackOutline(data);
                } else {
                    setTrackOutline(null);
                }
            })
            .catch((err) => {
                console.error('Failed to fetch track data', err);
                setTrackOutline(null);
            });
    }, [config.session_key]);

    // Session title/details.
    useEffect(() => {
        const sk = config.mode === 'live' ? 'latest' : config.session_key;
        if (!sk || (sk === null && config.mode !== 'live')) return;
        fetchApiJson(`/race-info?session_key=${sk}`)
            .then((data) => setRaceInfo(data))
            .catch((err) => console.error('Failed to fetch race info', err));
    }, [config.session_key, config.mode]);
    // Session-specific radio messages.
    useEffect(() => {
        if (!config.session_key) return;
        fetchApiJson(`/radio?session_key=${config.session_key}`)
            .then((data) => {
                if (data?.messages) {
                    setRadioMessages(data.messages);
                } else {
                    setRadioMessages([]);
                }
            })
            .catch((err) => {
                console.error('Failed to fetch radio messages', err);
                setRadioMessages([]);
            });
    }, [config.session_key]);

    useEffect(() => {
        setReplayCursor(null);
        setReplayStartDate(null);
    }, [config.mode, config.session_key]);

    useEffect(() => {
        if (config.mode !== 'historical' || !config.timeline_mode || isConnected) {
            return undefined;
        }

        let cancelled = false;
        setIsPreparingReplay(true);
        ensureReplayPrepared(config)
            .catch((err) => {
                console.error('Failed to prewarm replay timeline', err);
            })
            .finally(() => {
                if (!cancelled && !isConnected) {
                    setIsPreparingReplay(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [config, ensureReplayPrepared, isConnected]);

    const connect = useCallback(async (overrideConfig = null) => {
        const streamConfig = overrideConfig || config;
        const token = connectTokenRef.current + 1;
        connectTokenRef.current = token;

        if (streamConfig.mode === 'historical' && streamConfig.timeline_mode) {
            setIsPreparingReplay(true);
            try {
                await ensureReplayPrepared(streamConfig, token);
            } catch (err) {
                console.error('Failed to prepare replay timeline', err);
                if (connectTokenRef.current === token) {
                    setIsPreparingReplay(false);
                }
                return;
            }
            if (connectTokenRef.current !== token) {
                return;
            }
        } else {
            setReplayDurationMs(null);
        }

        if (wsRef.current) {
            wsRef.current.close();
        }

        const ws = new WebSocket(getTelemetryWsUrl());
        wsRef.current = ws;

        ws.onopen = () => {
            setIsPreparingReplay(false);
            setIsConnected(true);
            ws.send(JSON.stringify(streamConfig));
        };

        ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === 'status') {
                    if (data.state === 'replay_ready') {
                        if (data.replay_start_date) setReplayStartDate(data.replay_start_date);
                        if (data.duration_seconds) setReplayDurationMs(data.duration_seconds * 1000);
                    }
                    return;
                }
                if (data.type === 'telemetry_batch') {
                    for (const packet of data.packets || []) {
                        const driverKey = String(packet.driver_number);
                        pendingTelemetryRef.current[driverKey] = packet;
                    }
                    if (streamConfig.mode === 'historical' && data.date) {
                        pendingReplayCursorRef.current = data.date;
                    }
                } else if (data.type === 'telemetry') {
                    const driverKey = String(data.driver_number);
                    pendingTelemetryRef.current[driverKey] = data;

                    if (streamConfig.mode === 'historical' && data.date) {
                        pendingReplayCursorRef.current = data.date;
                    }
                } else {
                    return;
                }

                if (!flushTimerRef.current) {
                    flushTimerRef.current = setTimeout(flushTelemetry, 16);
                }
            } catch (err) {
                console.error('WebSocket message parsing error', err);
            }
        };

        ws.onclose = () => {
            setIsPreparingReplay(false);
            setIsConnected(false);
            if (flushTimerRef.current) {
                clearTimeout(flushTimerRef.current);
                flushTimerRef.current = null;
            }
            pendingTelemetryRef.current = {};
            pendingReplayCursorRef.current = null;
        };

        ws.onerror = (err) => {
            setIsPreparingReplay(false);
            console.error('WebSocket Error:', err);
        };
    }, [config, ensureReplayPrepared, flushTelemetry]);

    const toggleConnection = useCallback((overrideConfig = null) => {
        if (isConnected) {
            wsRef.current?.close();
        } else {
            void connect(overrideConfig);
        }
    }, [isConnected, connect]);

    const restartConnection = useCallback((overrideConfig = null) => {
        const streamConfig = overrideConfig || config;
        connectTokenRef.current += 1;

        if (flushTimerRef.current) {
            clearTimeout(flushTimerRef.current);
            flushTimerRef.current = null;
        }
        pendingTelemetryRef.current = {};
        pendingReplayCursorRef.current = null;

        if (wsRef.current) {
            const ws = wsRef.current;
            wsRef.current = null;
            try {
                ws.close();
            } catch {
                // no-op
            }
        }

        setIsConnected(false);
        setIsPreparingReplay(false);
        void connect(streamConfig);
    }, [config, connect]);

    const clearData = useCallback(() => {
        connectTokenRef.current += 1;
        setIsPreparingReplay(false);
        setTelemetry({});
        setReplayCursor(null);
        setReplayStartDate(null);
        replayPrepareRef.current = {};
        pendingTelemetryRef.current = {};
        pendingReplayCursorRef.current = null;
        if (flushTimerRef.current) {
            clearTimeout(flushTimerRef.current);
            flushTimerRef.current = null;
        }
        setMetadata({ drivers: [] });
        setRaceInfo(null);
        setTrackOutline(null);
        setRadioMessages([]);
    }, []);

    const replayElapsedMs = useMemo(() => {
        if (config.mode !== 'historical') return null;
        const startMs = parseTimestampMs(replayStartDate || config.session_start);
        const cursorMs = parseTimestampMs(replayCursor || config.resume_from);
        if (Number.isNaN(cursorMs) || Number.isNaN(startMs)) return 0;
        return Math.max(0, cursorMs - startMs);
    }, [config.mode, config.session_start, config.resume_from, replayCursor, replayStartDate]);

    return {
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
    };
}
