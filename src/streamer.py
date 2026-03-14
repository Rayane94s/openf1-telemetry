import asyncio
import json
import websockets
from datetime import datetime
from typing import AsyncGenerator
from models import TelemetryPacket
import logging

logger = logging.getLogger(__name__)

class TelemetryStreamer:
    """
    Connects to the OpenF1 WebSocket API and yields normalized TelemetryPackets.
    """
    # OpenF1 typically streams over Livetiming websockets or REST polling depending on the endpoint.
    # For this architecture, we assume a WebSocket endpoint providing JSON lines of telemetry.
    DEFAULT_URI = "wss://livetiming.formula1.com/signalr" # Example URI
    
    def __init__(self, uri: str = DEFAULT_URI):
        self.uri = uri
        
    async def get_stream(self) -> AsyncGenerator[TelemetryPacket, None]:
        """
        Connects to the websocket and continuously yields validated packets.
        """
        while True:
            try:
                # We use ping_interval=None if the API sends its own keepalives,
                # but adding generic retry logic is standard for real-world streams.
                async with websockets.connect(self.uri, ping_interval=20, ping_timeout=20) as websocket:
                    logger.info(f"Connected to live stream at {self.uri}")
                    
                    async for message in websocket:
                        try:
                            # In reality, OpenF1 payload parsing is more complex because it comes in bulk chunks.
                            # We simulate the extraction of a single car's telemetry point here.
                            raw_data = json.loads(message)
                            
                            # Assuming the raw_data maps directly to our Pydantic model for this project's scope
                            # A real mapper would translate OpenF1's specific 'M' array structure into this packet.
                            packet = TelemetryPacket(**raw_data)
                            yield packet
                        except Exception as parse_err:
                            # We log parsing errors but don't crash the whole stream
                            logger.debug(f"Failed to parse packet: {parse_err}")
                            continue

            except websockets.exceptions.ConnectionClosed:
                logger.warning("Stream connection closed. Reconnecting in 5 seconds...")
                await asyncio.sleep(5)
            except Exception as e:
                logger.error(f"Stream error: {e}. Reconnecting in 5 seconds...")
                await asyncio.sleep(5)
