from datetime import datetime
from pydantic import BaseModel, Field
from typing import Optional

class TelemetryPacket(BaseModel):
    """
    Standardized payload for inbound OpenF1 car telemetry.
    Can be instantiated from WebSocket JSON or REST API JSON.
    """
    session_key: int
    meeting_key: int
    date: datetime
    driver_number: int
    rpm: int = Field(default=0, ge=0, description="Engine RPM")
    speed: int = Field(default=0, ge=0, description="Car speed in km/h")
    n_gear: int = Field(default=0, description="Current gear")
    throttle: int = Field(default=0, ge=0, le=100, description="Throttle percentage (0-100)")
    brake: int = Field(default=0, ge=0, le=100, description="Brake pressure percentage (0-100)")
    drs: int = Field(default=0, description="DRS status indicator")
    
    # Coordinates for mapping / 3D visualization
    x: Optional[int] = Field(default=None, description="X coordinate on track map")
    y: Optional[int] = Field(default=None, description="Y coordinate on track map")
    z: Optional[int] = Field(default=None, description="Z coordinate (elevation)")

class IncidentAlert(BaseModel):
    """
    Standardized payload for outbound Incident Agent alerts.
    """
    timestamp: datetime = Field(default_factory=datetime.utcnow)
    driver_number: int
    incident_type: str = Field(..., description="e.g., 'G_FORCE_SPIKE', 'SUDDEN_RPM_DROP'")
    severity: str = Field(default="WARNING", description="'INFO', 'WARNING', 'CRITICAL'")
    description: str = Field(..., description="Human-readable summary of the anomaly")
    
    # Snapshot of the metric that breached rules
    metric_value: float
    threshold_breached: float
