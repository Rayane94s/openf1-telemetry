const STATIC_API_BASES = [
    'http://localhost:8000',
    'http://127.0.0.1:8000',
    'http://localhost:8100',
    'http://127.0.0.1:8100',
];

let resolvedApiBase = null;

function unique(values) {
    return [...new Set(values.filter(Boolean))];
}

function toWebSocketBase(httpBase) {
    if (httpBase.startsWith('https://')) {
        return `wss://${httpBase.slice('https://'.length)}`;
    }
    if (httpBase.startsWith('http://')) {
        return `ws://${httpBase.slice('http://'.length)}`;
    }
    return httpBase;
}

export function getConfiguredApiBase() {
    const raw = import.meta.env.VITE_API_BASE;
    return raw ? raw.trim().replace(/\/$/, '') : '';
}

export function getApiCandidates() {
    return unique([resolvedApiBase, getConfiguredApiBase(), ...STATIC_API_BASES]);
}

export function getApiBase() {
    return resolvedApiBase || getConfiguredApiBase() || STATIC_API_BASES[0];
}

export function getTelemetryWsUrl() {
    return `${toWebSocketBase(getApiBase())}/ws/telemetry`;
}

export async function fetchApiJson(path, options) {
    let lastError = null;

    for (const base of getApiCandidates()) {
        try {
            const response = await fetch(`${base}${path}`, options);
            if (!response.ok) {
                lastError = new Error(`Request failed (${response.status}) at ${base}${path}`);
                continue;
            }
            resolvedApiBase = base;
            return await response.json();
        } catch (error) {
            lastError = error;
        }
    }

    throw lastError || new Error(`Unable to reach API for path: ${path}`);
}
