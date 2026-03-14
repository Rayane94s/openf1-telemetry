import React from 'react';
import { User, Activity, Gauge, MapPin } from 'lucide-react';

export default function DriverInsightCard({ driver, telemetry, meta, currentTires, stintData, currentLap }) {
  if (!driver || !meta) return null;

  const tel = telemetry?.latest || {};
  const currentCompound = currentTires?.[String(driver)] || '—';
  
  // Calculate tyre age
  const stints = stintData?.[String(driver)] || [];
  const currentStint = stints.find(s => currentLap >= s.lap_start && (s.lap_end == null || currentLap <= s.lap_end));
  const tyreAge = currentStint ? (currentLap - currentStint.lap_start + currentStint.tyre_age_at_start) : 0;

  const COMPOUND_COLORS = { 
    SOFT: '#ef4444', 
    MEDIUM: '#eab308', 
    HARD: '#f0f0f5', 
    WET: '#3b82f6', 
    INTERMEDIATE: '#22c55e',
    '—': '#888'
  };

  return (
    <div className="driver-insight-card">
      <div className="dic-accent" style={{ background: meta.color }} />
      <div className="dic-content">
        <div className="dic-header">
          {meta.headshot ? (
            <img src={meta.headshot} alt={meta.fullName} className="dic-avatar" />
          ) : (
            <div className="dic-placeholder"><User size={24} /></div>
          )}
          <div className="dic-name-wrap">
            <div className="dic-abbr" style={{ color: meta.color }}>{meta.abbr} <small>#{meta.number}</small></div>
            <div className="dic-fullname">{meta.fullName}</div>
            <div className="dic-team">{meta.teamName}</div>
          </div>
          {meta.countryCode && (
            <img 
               src={`https://purecatamphetamine.github.io/country-flag-icons/3x2/${meta.countryCode}.svg`} 
               alt={meta.countryCode} 
               className="dic-flag"
            />
          )}
        </div>

        <div className="dic-stats-grid">
          <div className="dic-stat">
            <div className="dic-label"><Gauge size={12} /> SPEED</div>
            <div className="dic-value">{Math.round(tel.speed || 0)} <small>KM/H</small></div>
          </div>
          <div className="dic-stat">
            <div className="dic-label"><Activity size={12} /> GEAR</div>
            <div className="dic-value">{tel.gear || 'N'}</div>
          </div>
          <div className="dic-stat">
            <div className="dic-label">TYRE</div>
            <div className="dic-value dic-tyre">
              <span className="dic-tyre-dot" style={{ background: COMPOUND_COLORS[currentCompound.toUpperCase()] || '#888' }} />
              {currentCompound} <span className="dic-tyre-age">({tyreAge}L)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
