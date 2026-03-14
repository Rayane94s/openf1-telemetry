import React, { useRef, useEffect } from 'react';

/**
 * Canvas-based circular speed gauge with RPM arc and gear display.
 * Inspired by F1 Live Timing speed dial.
 */
export default function SpeedGauge({ speed = 0, rpm = 0, gear = 0, teamColor = '#38bdf8' }) {
    const canvasRef = useRef(null);
    const size = 220;
    const center = size / 2;

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        canvas.width = size * dpr;
        canvas.height = size * dpr;
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, size, size);

        const maxSpeed = 370;
        const maxRPM = 15000;
        const startAngle = 0.75 * Math.PI;
        const endAngle = 2.25 * Math.PI;
        const totalArc = endAngle - startAngle;

        // ── Background track (speed) ──
        ctx.beginPath();
        ctx.arc(center, center, 85, startAngle, endAngle, false);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.lineWidth = 14;
        ctx.lineCap = 'round';
        ctx.stroke();

        // ── Speed arc ──
        const speedFrac = Math.min(speed / maxSpeed, 1);
        const speedEnd = startAngle + speedFrac * totalArc;
        if (speedFrac > 0) {
            const grad = ctx.createLinearGradient(0, size, size, 0);
            grad.addColorStop(0, teamColor);
            grad.addColorStop(1, lightenColor(teamColor, 40));
            ctx.beginPath();
            ctx.arc(center, center, 85, startAngle, speedEnd, false);
            ctx.strokeStyle = grad;
            ctx.lineWidth = 14;
            ctx.lineCap = 'round';
            ctx.stroke();

            // Glow
            ctx.beginPath();
            ctx.arc(center, center, 85, startAngle, speedEnd, false);
            ctx.strokeStyle = teamColor + '40';
            ctx.lineWidth = 22;
            ctx.lineCap = 'round';
            ctx.stroke();
        }

        // ── RPM track (inner ring) ──
        ctx.beginPath();
        ctx.arc(center, center, 65, startAngle, endAngle, false);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.stroke();

        // ── RPM arc ──
        const rpmFrac = Math.min(rpm / maxRPM, 1);
        const rpmEnd = startAngle + rpmFrac * totalArc;
        if (rpmFrac > 0) {
            const rpmColor = rpmFrac > 0.85 ? '#ef4444' : rpmFrac > 0.7 ? '#f59e0b' : '#6b7280';
            ctx.beginPath();
            ctx.arc(center, center, 65, startAngle, rpmEnd, false);
            ctx.strokeStyle = rpmColor;
            ctx.lineWidth = 6;
            ctx.lineCap = 'round';
            ctx.stroke();
        }

        // ── Tick marks ──
        for (let i = 0; i <= 10; i++) {
            const angle = startAngle + (i / 10) * totalArc;
            const major = i % 5 === 0;
            const innerR = major ? 94 : 96;
            const outerR = major ? 102 : 99;
            const x1 = center + Math.cos(angle) * innerR;
            const y1 = center + Math.sin(angle) * innerR;
            const x2 = center + Math.cos(angle) * outerR;
            const y2 = center + Math.sin(angle) * outerR;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.strokeStyle = major ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.1)';
            ctx.lineWidth = major ? 2 : 1;
            ctx.stroke();
        }

        // ── Center: Gear ──
        ctx.font = '700 52px "JetBrains Mono", monospace';
        ctx.fillStyle = '#f0f0f5';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(gear === 0 ? 'N' : String(gear), center, center - 4);

        // ── Speed text ──
        ctx.font = '600 13px "JetBrains Mono", monospace';
        ctx.fillStyle = '#9ca3af';
        ctx.fillText(`${speed}`, center, center + 30);
        ctx.font = '500 8px "Outfit", sans-serif';
        ctx.fillStyle = '#4b5563';
        ctx.fillText('KM/H', center, center + 43);

        // ── RPM text ──
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.fillStyle = '#6b7280';
        ctx.fillText(`${rpm} RPM`, center, center + 56);

    }, [speed, rpm, gear, teamColor]);

    return (
        <div className="gauge-container">
            <canvas
                ref={canvasRef}
                style={{ width: size, height: size }}
            />
        </div>
    );
}

function lightenColor(hex, percent) {
    const num = parseInt(hex.replace('#', ''), 16);
    const r = Math.min(255, (num >> 16) + percent);
    const g = Math.min(255, ((num >> 8) & 0x00FF) + percent);
    const b = Math.min(255, (num & 0x0000FF) + percent);
    return `rgb(${r}, ${g}, ${b})`;
}
