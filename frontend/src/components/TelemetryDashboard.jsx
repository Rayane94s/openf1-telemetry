import React from 'react';
import { AlertTriangle, ChevronsDown } from 'lucide-react';

export default function TelemetryDashboard({ metadata, telemetry, incidents }) {

    // Helper to map driver_number to their team color and name
    const getDriverMeta = (number) => {
        const driver = metadata?.drivers?.find(d => d.driver_number === number);
        return {
            name: driver?.full_name || `Driver ${number}`,
            color: driver?.team_colour ? `#${driver.team_colour}` : '#ffffff',
            team: driver?.team_name || 'Unknown'
        };
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', flex: 1, overflowY: 'auto' }}>

            {/* Live Driver Metrics */}
            <div>
                <h2 style={{ fontSize: '1rem', color: 'var(--text-muted)', marginBottom: '0.75rem', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '0.5rem' }}>
                    Live Field Telemetry
                </h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    {Object.entries(telemetry).map(([driverNum, data]) => {
                        const num = parseInt(driverNum);
                        const meta = getDriverMeta(num);
                        const { rpm, speed, n_gear, throttle } = data.latest;

                        return (
                            <div key={num} style={{
                                background: 'rgba(255,255,255,0.03)',
                                padding: '0.75rem',
                                borderRadius: 'var(--radius-sm)',
                                borderLeft: `3px solid ${meta.color}`,
                                display: 'grid',
                                gridTemplateColumns: 'minmax(80px, 1fr) auto',
                                gap: '0.5rem',
                                alignItems: 'center'
                            }}>
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{meta.name}</div>
                                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{meta.team}</div>
                                </div>

                                <div style={{ display: 'flex', gap: '1rem', textAlign: 'right', fontSize: '0.85rem' }}>
                                    <div>
                                        <div style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>SPEED</div>
                                        <div style={{ fontWeight: 600, color: 'var(--text-accent)' }}>{speed} km/h</div>
                                    </div>
                                    <div>
                                        <div style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>GEAR</div>
                                        <div style={{ fontWeight: 600 }}>{n_gear}</div>
                                    </div>
                                    <div>
                                        <div style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>RPM</div>
                                        <div style={{ fontWeight: 600 }}>{rpm}</div>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                    {Object.keys(telemetry).length === 0 && (
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                            No active cars tracked.
                        </div>
                    )}
                </div>
            </div>

            {/* Incident Log */}
            <div>
                <h2 style={{ fontSize: '1rem', color: 'var(--text-muted)', marginBottom: '0.75rem', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <AlertTriangle size={16} /> Incident Agent
                </h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    {incidents.slice(0, 10).map((alert, i) => {
                        const isCritical = alert.severity === 'CRITICAL';

                        return (
                            <div key={i} style={{
                                background: isCritical ? 'rgba(239, 68, 68, 0.1)' : 'rgba(245, 158, 11, 0.1)',
                                border: `1px solid ${isCritical ? 'var(--alert-critical)' : 'var(--alert-warning)'}`,
                                padding: '0.5rem',
                                borderRadius: 'var(--radius-sm)',
                                fontSize: '0.85rem'
                            }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                                    <span style={{ fontWeight: 600, color: isCritical ? 'var(--alert-critical)' : 'var(--alert-warning)' }}>
                                        {alert.incident_type.replace(/_/g, ' ')}
                                    </span>
                                    <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>
                                        {new Date(alert.timestamp).toLocaleTimeString()}
                                    </span>
                                </div>
                                <div>{alert.description}</div>
                                <div style={{ marginTop: '4px', fontSize: '0.75rem', opacity: 0.8, display: 'flex', alignItems: 'center', gap: '4px' }}>
                                    <ChevronsDown size={14} /> Delta: {alert.metric_value.toFixed(1)}
                                </div>
                            </div>
                        )
                    })}
                    {incidents.length === 0 && (
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                            No anomalies detected.
                        </div>
                    )}
                </div>
            </div>

        </div>
    )
}
