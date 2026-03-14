import React, { useState, useEffect, useMemo, useRef } from 'react';
import { fetchApiJson } from '../lib/api';
import { X, Play, RotateCcw } from 'lucide-react';

export default function RadioContextReplay({ message, sessionKey, trackOutline, driverMeta, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [frameIdx, setFrameIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const timerRef = useRef(null);

  // Fetch window telemetry
  useEffect(() => {
    if (!message) return;
    setLoading(true);
    
    const msgTime = new Date(message.date);
    const start = new Date(msgTime.getTime() - 12000).toISOString();
    const end = new Date(msgTime.getTime() + 8000).toISOString();

    fetchApiJson(`/telemetry-window?session_key=${sessionKey}&start=${start}&end=${end}`)
      .then(res => {
        if (res?.packets) {
          // Process packets into a timeline-friendly format
          const drivers = {};
          const timestamps = new Set();
          
          res.packets.forEach(p => {
              const t = p.date;
              timestamps.add(t);
              if (!drivers[p.driver_number]) drivers[p.driver_number] = [];
              drivers[p.driver_number].push({ x: p.x, y: p.y, t });
          });

          const sortedT = Array.from(timestamps).sort();
          setData({ drivers, timeline: sortedT });
          setFrameIdx(0);
        }
        setLoading(false);
      })
      .catch(err => {
        console.error('Failed to load context replay', err);
        setLoading(false);
      });
  }, [message, sessionKey]);

  // Animation loop
  useEffect(() => {
    if (!isPlaying || !data || loading) return;

    timerRef.current = setInterval(() => {
      setFrameIdx(prev => {
        const next = prev + 1;
        if (next >= data.timeline.length) return 0;
        return next;
      });
    }, 100); // 10fps for context replay is fine

    return () => clearInterval(timerRef.current);
  }, [isPlaying, data, loading]);

  // Compute current car positions
  const currentCars = useMemo(() => {
    if (!data || loading) return [];
    const currentTime = data.timeline[frameIdx];
    const cars = [];

    Object.entries(data.drivers).forEach(([dn, pks]) => {
      // Find the closest packet for this time
      const pk = pks.find(p => p.t === currentTime);
      if (pk) {
        cars.push({
          driverNumber: Number(dn),
          x: pk.x,
          y: pk.y,
          isPrimary: Number(dn) === message.driver_number
        });
      }
    });
    return cars;
  }, [data, frameIdx, loading, message.driver_number]);

  // Zoom onto primary driver
  const primaryCar = useMemo(() => currentCars.find(c => c.isPrimary), [currentCars]);

  if (!message) return null;

  return (
    <div className="radio-context-overlay">
      <div className="rco-header">
        <div className="rco-title">
          <span className="rco-tag">CONTEXT REPLAY</span>
          <span className="rco-driver" style={{ color: driverMeta[message.driver_number]?.color }}>
            {driverMeta[message.driver_number]?.abbr}
          </span>
        </div>
        <button className="rco-close" onClick={onClose}><X size={16} /></button>
      </div>

      <div className="rco-map-container">
        {loading ? (
          <div className="rco-loading">Analysing telemetry...</div>
        ) : (
          <svg viewBox={primaryCar ? `${primaryCar.x - 2000} ${primaryCar.y - 2000} 4000 4000` : "0 0 1 1"} className="rco-svg">
            {/* Track Background */}
            <path 
                d={trackOutline?.points?.length > 1 ? trackOutline.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ') : ''} 
                fill="none" 
                stroke="rgba(255,255,255,0.1)" 
                strokeWidth="200"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            {/* Cars */}
            {currentCars.map(car => {
              const meta = driverMeta[car.driverNumber];
              return (
                <g key={car.driverNumber}>
                  <circle 
                    cx={car.x} 
                    cy={car.y} 
                    r={car.isPrimary ? 250 : 180} 
                    fill={meta?.color || '#fff'} 
                    stroke="#fff"
                    strokeWidth={car.isPrimary ? 60 : 20}
                    opacity={car.isPrimary ? 1 : 0.6}
                  />
                  {car.isPrimary && (
                    <text 
                        x={car.x} 
                        y={car.y - 400} 
                        textAnchor="middle" 
                        fill="#fff" 
                        fontSize="350" 
                        fontWeight="900"
                        style={{ textShadow: '0 2px 4px rgba(0,0,0,0.8)' }}
                    >
                        {meta?.abbr}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>

      <div className="rco-footer">
        <button className="rco-btn" onClick={() => setIsPlaying(!isPlaying)}>
          {isPlaying ? "Pause" : <Play size={14} fill="currentColor" />}
        </button>
        <button className="rco-btn" onClick={() => setFrameIdx(0)}>
          <RotateCcw size={14} />
        </button>
        <div className="rco-progress">
            <div className="rco-bar" style={{ width: `${(frameIdx / (data?.timeline?.length || 1)) * 100}%` }} />
        </div>
      </div>
    </div>
  );
}
