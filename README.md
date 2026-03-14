# OpenF1 Telemetry Engine

A professional-grade real-time data ingestion engine designed to connect to the OpenF1 API. This engine handles high-frequency car telemetry (coordinates, RPM, throttle) via WebSockets and REST API, perfectly synchronizing the data stream for real-time analysis, incident detection, and eventual 3D visualization.

## Core Architecture

The system is designed with a modular architecture to support both real-time broadcasting and historical race analysis.

1. **Telemetry Streamer (`streamer.py`) & Historical Fetcher (`historical_fetcher.py`)**
   - Ingests telemetry via WebSockets for live sessions or REST API for past sessions.
   - Normalizes raw JSON into strict Pydantic models for safe downstream processing.

2. **Sync Engine (`sync_engine.py`)**
   - **Live Mode:** Implements a configurable sliding window buffer (0-40 seconds). This ensures the high-speed data stream remains perfectly synchronized with delayed live TV broadcasts.
   - **Historical Mode:** Acts as a playback controller. It reads historical timestamps and streams the data at a precise 1x real-time speed, tricking the rest of the application into treating past races as live events.

3. **Incident Agent (`incident_agent.py`)**
   - An anomaly detection agent monitoring the synchronized stream.
   - Evaluates rolling telemetry data against heuristic rules (e.g., severe XYZ coordinate deltas for G-force spikes or sudden RPM drops).
   - Yields `IncidentAlert` JSON payloads for real-time dashboarding or alerting.

## Tech Stack
- **Python 3.10+**: Core backend logic.
- **Pydantic**: Strict data validation for incoming API payloads.
- **Asyncio & WebSockets**: For handling high-throughput asynchronous network connections.

## Future Iterations
- `visualizer.py`: A placeholder for building out Matplotlib animations or exporting the synchronized stream to a web-based 3D renderer (e.g., Three.js) to recreate race scenarios dynamically.
