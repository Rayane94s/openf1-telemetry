import React from 'react';

/**
 * Left panel: Ranked driver position tower.
 * Click a row to select that driver for the detail panel.
 */
export default function DriverTower({ positions, metadata, intervals, selectedDriver, onSelectDriver }) {
    const drivers = metadata?.drivers || [];

    const getDriverMeta = (driverNumber) => {
        const d = drivers.find(d => d.driver_number === driverNumber);
        return {
            name: d?.full_name || `Driver ${driverNumber}`,
            abbr: d?.name_acronym || d?.full_name?.split(' ').pop()?.substring(0, 3).toUpperCase() || String(driverNumber),
            color: d?.team_colour ? `#${d.team_colour}` : '#555',
            team: d?.team_name || ''
        };
    };

    const getInterval = (driverNumber) => {
        if (!intervals?.length) return null;
        const entry = intervals.find(i => i.driver_number === driverNumber);
        return entry?.interval;
    };

    const positionsList = positions || [];

    return (
        <div className="driver-tower">
            <div className="tower-header">
                <span className="tower-title">Position</span>
                <span className="tower-title">Interval</span>
            </div>
            <div className="tower-list">
                {positionsList.length === 0 && (
                    <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.8rem', fontStyle: 'italic' }}>
                        Awaiting position data…
                    </div>
                )}
                {positionsList.map((pos, idx) => {
                    const dn = pos.driver_number;
                    const meta = getDriverMeta(dn);
                    const interval = getInterval(dn);
                    const isSelected = selectedDriver === dn;
                    const position = pos.position || idx + 1;

                    return (
                        <div
                            key={dn}
                            className={`tower-row ${isSelected ? 'selected' : ''}`}
                            onClick={() => onSelectDriver(isSelected ? null : dn)}
                        >
                            <div className="tower-pos">{position}</div>
                            <div className="tower-color-bar" style={{ background: meta.color }} />
                            <div className="tower-driver-info">
                                <div className="tower-driver-name">{meta.abbr}</div>
                                <div className="tower-team-name">{meta.team}</div>
                            </div>
                            <div className={`tower-interval ${position === 1 ? 'leader' : ''}`}>
                                {position === 1
                                    ? 'LEADER'
                                    : interval != null
                                        ? `+${typeof interval === 'number' ? interval.toFixed(3) : interval}`
                                        : '—'
                                }
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
