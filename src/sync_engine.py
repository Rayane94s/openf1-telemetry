import asyncio
from collections import deque
from datetime import datetime, timedelta
from typing import AsyncGenerator, Deque
from models import TelemetryPacket
import logging

logger = logging.getLogger(__name__)

class SyncEngine:
    """
    Manages a time-delayed sliding window buffer for live telemetry streams.
    Ensures telemetry perfectly aligns with a delayed TV broadcast.
    
    For Historical playback, a delay_seconds of 0 allows immediate pass-through
    while still ensuring chronological ordering.
    """
    def __init__(self, delay_seconds: float = 0.0):
        self.delay_seconds = delay_seconds
        # Deque for O(1) appends and pops on either end
        self.buffer: Deque[TelemetryPacket] = deque()
        self.is_running = True

    async def ingest_stream(self, packet_stream: AsyncGenerator[TelemetryPacket, None]):
        """Runs in background: continually reads from stream and adds to buffer."""
        self.is_running = True
        try:
            async for packet in packet_stream:
                self.buffer.append(packet)
        except Exception as e:
            logger.error(f"SyncEngine ingestion error: {e}")
        finally:
            self.is_running = False

    async def sync_generator(self) -> AsyncGenerator[TelemetryPacket, None]:
        """
        Yields packets only when they have 'matured' past the configured delay.
        """
        while self.is_running or self.buffer:
            if not self.buffer:
                await asyncio.sleep(0.01) # Avoid busy waiting
                continue
            
            # Look at oldest packet
            oldest_packet = self.buffer[0]
            
            if self.delay_seconds == 0:
                # Fast path for historical replays (no delay needed)
                yield self.buffer.popleft()
                continue
            
            # For live streams, use current system time compared to oldest_packet.timestamp
            # In a true deployment, we might compare against a TV broadcast synchronization timestamp
            # Handle timezone awareness safely
            if oldest_packet.date.tzinfo:
                now = datetime.now(oldest_packet.date.tzinfo)
            else:
                now = datetime.utcnow()
                
            time_since_creation = (now - oldest_packet.date).total_seconds()
            
            if time_since_creation >= self.delay_seconds:
                # Packet has 'matured', emit it
                yield self.buffer.popleft()
            else:
                # Wait for the next packet to mature
                sleep_time = max(0.01, self.delay_seconds - time_since_creation)
                await asyncio.sleep(min(0.1, sleep_time))
