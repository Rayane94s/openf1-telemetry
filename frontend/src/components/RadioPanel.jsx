import React, { useState, useEffect, useRef } from 'react';
import { Radio, Play, Pause, X, ChevronDown, ChevronUp } from 'lucide-react';

export default function RadioPanel({ 
    radioMessages, replayCursor, driverMeta, 
    onSelectContext, onActiveRadioDriver, gmtOffset 
}) {
    const [recentMessages, setRecentMessages] = useState([]);
    const [activeMessage, setActiveMessage] = useState(null);
    const [isCollapsed, setIsCollapsed] = useState(true);
    const [unreadCount, setUnreadCount] = useState(0);
    const [position, setPosition] = useState({ x: window.innerWidth - 280, y: 80 });
    const [isDragging, setIsDragging] = useState(false);
    
    const audioRef = useRef(null);
    const dragStartRef = useRef({ x: 0, y: 0 });
    const panelRef = useRef(null);
    const lastMessageBatchRef = useRef("");
    const playedMessagesRef = useRef(new Set());

    // Helper for formatting time with GMT offset
    const formatWithOffset = (isoString) => {
        if (!isoString || !gmtOffset) {
            return new Date(isoString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        }
        try {
            const date = new Date(isoString);
            const parts = String(gmtOffset).split(':').map(Number);
            const offsetMs = (parts[0] * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0)) * 1000;
            const shifted = new Date(date.getTime() + offsetMs);
            return shifted.toISOString().substr(11, 8);
        } catch (e) {
            return "—";
        }
    };

    // Notify parent about who is speaking
    useEffect(() => {
        onActiveRadioDriver?.(activeMessage ? activeMessage.driver_number : null);
    }, [activeMessage, onActiveRadioDriver]);

    // Sync messages with replay time
    useEffect(() => {
        if (!replayCursor || !radioMessages.length) return;
        const cursorPos = Date.parse(replayCursor);
        
        const pastMessages = radioMessages.filter(msg => {
            const msgTime = Date.parse(msg.date);
            return msgTime <= cursorPos + 500;
        });

        if (pastMessages.length === 0) {
            setRecentMessages([]);
            return;
        }

        const sorted = [...pastMessages].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
        const latest5 = sorted.slice(0, 5);
        const batchId = latest5.map(m => `${m.driver_number}-${m.date}`).join(',');

        // Check for new messages since last update
        if (batchId !== lastMessageBatchRef.current) {
            if (isCollapsed && lastMessageBatchRef.current !== "") {
                const prevIds = new Set(lastMessageBatchRef.current.split(','));
                const newCount = latest5.filter(m => !prevIds.has(`${m.driver_number}-${m.date}`)).length;
                if (newCount > 0) setUnreadCount(prev => prev + newCount);
            }

            // AUTO-PLAY LOGIC:
            if (latest5.length > 0) {
                const newest = latest5[0];
                const newestId = `${newest.driver_number}-${newest.date}`;
                const newestTime = Date.parse(newest.date);
                
                if (!playedMessagesRef.current.has(newestId) && Math.abs(cursorPos - newestTime) < 2000) {
                    playedMessagesRef.current.add(newestId);
                    handlePlay(newest);
                }
            }

            lastMessageBatchRef.current = batchId;
            setRecentMessages(latest5);
        }
    }, [replayCursor, radioMessages, isCollapsed]);

    // Handle Draggability
    const handleMouseDown = (e) => {
        if (e.target.closest('.radio-play-btn') || e.target.closest('.radio-clear')) return;
        setIsDragging(true);
        dragStartRef.current = {
            x: e.clientX - position.x,
            y: e.clientY - position.y
        };
    };

    useEffect(() => {
        const handleMouseMove = (e) => {
            if (!isDragging) return;
            setPosition({
                x: e.clientX - dragStartRef.current.x,
                y: e.clientY - dragStartRef.current.y
            });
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

    const handlePlay = (msg) => {
        if (activeMessage === msg) {
            audioRef.current?.pause();
            setActiveMessage(null);
            onSelectContext?.(null);
        } else {
            setActiveMessage(msg);
            onSelectContext?.(msg);
            if (audioRef.current) {
                audioRef.current.src = msg.recording_url;
                audioRef.current.play().catch(console.error);
            }
        }
    };

    const toggleCollapse = () => {
        if (isCollapsed) setUnreadCount(0);
        setIsCollapsed(!isCollapsed);
    };

    if (!radioMessages || radioMessages.length === 0) return null;

    return (
        <div 
            className={`radio-panel-v2 ${isCollapsed ? 'collapsed' : ''} ${isDragging ? 'dragging' : ''}`}
            ref={panelRef}
            style={{ left: `${position.x}px`, top: `${position.y}px` }}
        >
            <audio ref={audioRef} onEnded={() => setActiveMessage(null)} />
            <div className="radio-header-v2" onMouseDown={handleMouseDown}>
                <Radio size={14} className="radio-icon" />
                <span className="radio-title">TEAM RADIO</span>
                {unreadCount > 0 && isCollapsed && <span className="radio-badge">{unreadCount}</span>}
                <div className="radio-controls-mini">
                    <button className="radio-toggle" onClick={toggleCollapse}>
                        {isCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                    {!isCollapsed && (
                        <button className="radio-clear" onClick={() => {
                            setRecentMessages([]);
                            playedMessagesRef.current = new Set();
                        }}>
                            <X size={12} />
                        </button>
                    )}
                </div>
            </div>
            
            {!isCollapsed && (
                <div className="radio-content-v2">
                    {recentMessages.length === 0 ? (
                        <div className="radio-empty">
                            <div className="radio-pulse-circle" />
                            <span>Listening...</span>
                        </div>
                    ) : (
                        <div className="radio-list">
                            {recentMessages.map((msg, i) => {
                                const meta = driverMeta[String(msg.driver_number)];
                                const isPlaying = activeMessage === msg;
                                return (
                                    <div key={`${msg.driver_number}-${msg.date}`} className={`radio-item ${i === 0 ? 'new' : ''}`}>
                                        <div className="radio-driver-info">
                                            <span className="radio-color" style={{ background: meta?.color || '#fff' }} />
                                            <span className="radio-abbr">{meta?.abbr || msg.driver_number}</span>
                                        </div>
                                        <button 
                                            className={`radio-play-btn ${isPlaying ? 'playing' : ''}`}
                                            onClick={() => handlePlay(msg)}
                                        >
                                            {isPlaying ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
                                        </button>
                                        <span className="radio-time">
                                            {formatWithOffset(msg.date)}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
