import React, { useState, useEffect, useRef } from 'react';
import { Flag, ChevronDown, ChevronUp, Info, AlertTriangle, CheckCircle, Shield } from 'lucide-react';

export default function RaceControlFeed({ messages, replayCursor }) {
  const [activeMessages, setActiveMessages] = useState([]);
  const [isCollapsed, setIsCollapsed] = useState(true);
  const [position, setPosition] = useState({ x: 20, y: 70 });
  const [isDragging, setIsDragging] = useState(false);
  const [latestAlert, setLatestAlert] = useState(null);
  
  const dragStartRef = useRef({ x: 0, y: 0 });
  const seenIdsRef = useRef(new Set());
  const timersRef = useRef({});
  const alertTimerRef = useRef(null);

  // Stream new messages
  useEffect(() => {
    if (!messages || !replayCursor) return;
    
    const cursorPos = new Date(replayCursor).getTime();
    
    // Only show messages if they "just happened" (within last 30s) or happened right now
    const newArrivals = messages.filter(m => {
        const msgTime = new Date(m.date).getTime();
        const id = `${m.date}-${m.message}`;
        // Prevent backlog storm on launch: only process messages within 10s of cursor
        const isRecent = (cursorPos - msgTime) < 10000 && (cursorPos - msgTime) >= 0;
        return isRecent && !seenIdsRef.current.has(id);
    });

    if (newArrivals.length > 0) {
        newArrivals.forEach(m => {
            const id = `${m.date}-${m.message}`;
            seenIdsRef.current.add(id);
            
            // Add to active list
            setActiveMessages(prev => {
                const next = [m, ...prev].slice(0, 15); // keep last 15
                return next;
            });

            // Set as floating alert if collapsed
            setLatestAlert(m);
            if (alertTimerRef.current) clearTimeout(alertTimerRef.current);
            alertTimerRef.current = setTimeout(() => setLatestAlert(null), 8000);

            // Auto-remove from active list after 20s
            if (timersRef.current[id]) clearTimeout(timersRef.current[id]);
            timersRef.current[id] = setTimeout(() => {
                setActiveMessages(prev => prev.filter(msg => `${msg.date}-${msg.message}` !== id));
                delete timersRef.current[id];
            }, 20000);
        });
    }
  }, [messages, replayCursor]);

  const handleMouseDown = (e) => {
    if (e.target.closest('.rc-toggle-btn')) return;
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX - position.x, y: e.clientY - position.y };
  };

  useEffect(() => {
    const handleMouseMove = (e) => {
        if (!isDragging) return;
        setPosition({ x: e.clientX - dragStartRef.current.x, y: e.clientY - dragStartRef.current.y });
    };
    const handleMouseUp = () => setIsDragging(false);
    if (isDragging) {
        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging]);

  const getMessageCategory = (txt) => {
    const upper = txt.toUpperCase();
    if (upper.includes('RED FLAG')) return { type: 'danger', icon: <AlertTriangle size={14} /> };
    if (upper.includes('SAFETY CAR') || upper.includes('VSC')) return { type: 'warning', icon: <Shield size={14} /> };
    if (upper.includes('GREEN FLAG') || upper.includes('CLEAR')) return { type: 'success', icon: <CheckCircle size={14} /> };
    return { type: 'info', icon: <Info size={14} /> };
  };

  return (
    <div 
        className={`rc-feed-container ${isCollapsed ? 'is-collapsed' : ''} ${isDragging ? 'is-dragging' : ''}`}
        style={{ left: `${position.x}px`, top: `${position.y}px` }}
    >
      <div className="rc-glass-header" onMouseDown={handleMouseDown}>
        <div className="rc-header-left">
            <Flag size={14} className="rc-main-icon" />
            <span className="rc-header-title">RACE CONTROL</span>
        </div>
        <button className="rc-toggle-btn" onClick={() => setIsCollapsed(!isCollapsed)}>
            {isCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
      </div>

      {isCollapsed && latestAlert && (
        <div className={`rc-mini-alert ${getMessageCategory(latestAlert.message).type}`}>
            <span className="rc-alert-icon">{getMessageCategory(latestAlert.message).icon}</span>
            <span className="rc-alert-text">{latestAlert.message}</span>
        </div>
      )}

      {!isCollapsed && (
        <div className="rc-scroll-area">
            {activeMessages.length === 0 ? (
                <div className="rc-empty-state">No active notices</div>
            ) : (
                activeMessages.map((msg, idx) => {
                    const cat = getMessageCategory(msg.message);
                    return (
                        <div key={idx} className={`rc-card ${cat.type} ${idx === 0 ? 'is-new' : ''}`}>
                            <div className="rc-card-icon">{cat.icon}</div>
                            <div className="rc-card-body">
                                <div className="rc-card-text">{msg.message}</div>
                                <div className="rc-card-time">{new Date(msg.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</div>
                            </div>
                        </div>
                    );
                })
            )}
        </div>
      )}
    </div>
  );
}
