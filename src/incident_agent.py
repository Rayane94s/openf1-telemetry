import logging
from collections import deque
from models import TelemetryPacket, IncidentAlert

logger = logging.getLogger(__name__)

class IncidentAgent:
    """
    Monitors a synchronized stream of TelemetryPackets for out-of-bounds anomalies.
    """
    def __init__(self, history_size: int = 20):
        # We keep a rolling history of the last N packets to calculate deltas
        # In a multi-car system, this would be a dictionary keyed by driver_number
        self.history: deque[TelemetryPacket] = deque(maxlen=history_size)
        
        # Heuristic Thresholds (To be tuned with historical data)
        self.MAX_RPM_DROP_PER_TICK = 3000
        # Simplistic distance delta to represent sudden deceleration/G-force
        # Assumes x,y coordinates are in realistic unit measurements
        self.MAX_SPEED_DELTA = -50 

    def evaluate(self, packet: TelemetryPacket) -> list[IncidentAlert]:
        """
        Evaluates a single packet against rolling history and returns any triggered alerts.
        """
        alerts = []
        # Add to rolling memory
        self.history.append(packet)
        
        # We need at least 2 packets to evaluate a delta
        if len(self.history) < 2:
            return alerts
            
        previous = self.history[-2]
        current = self.history[-1]
            
        # Rule 1: Sudden RPM Drop Evaluation
        rpm_delta = current.rpm - previous.rpm
        if rpm_delta <= -self.MAX_RPM_DROP_PER_TICK:
            alert = IncidentAlert(
                driver_number=current.driver_number,
                incident_type="SUDDEN_RPM_DROP",
                severity="WARNING",
                description=f"Car {current.driver_number} experienced a severe RPM drop.",
                metric_value=float(rpm_delta),
                threshold_breached=float(-self.MAX_RPM_DROP_PER_TICK)
            )
            logger.warning(f"INCIDENT DETECTED: {alert.description}")
            alerts.append(alert)
                
        # Rule 2: Sudden Deceleration (G-force indicator)
        # Using typical 'speed' values provided by OpenF1 if available
        if hasattr(current, 'speed') and hasattr(previous, 'speed'):
            speed_delta = current.speed - previous.speed
            if speed_delta <= self.MAX_SPEED_DELTA:
                alert = IncidentAlert(
                    driver_number=current.driver_number,
                    incident_type="SEVERE_DECELERATION",
                    severity="CRITICAL",
                    description=f"Car {current.driver_number} experienced sudden severe deceleration.",
                    metric_value=float(speed_delta),
                    threshold_breached=float(self.MAX_SPEED_DELTA)
                )
                logger.warning(f"INCIDENT DETECTED: {alert.description}")
                alerts.append(alert)
                
        return alerts
