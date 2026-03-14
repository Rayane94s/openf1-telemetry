import asyncio
import logging
import time
from datetime import datetime, timedelta, timezone
from typing import AsyncGenerator, List
from urllib.parse import quote

import requests

from models import TelemetryPacket

logger = logging.getLogger(__name__)


class HistoricalFetcher:
    """
    Streams historical location data in time windows to avoid long startup stalls.
    """

    BASE_API_URL = "https://api.openf1.org/v1"
    WINDOW_SECONDS = 30
    MAX_POINTS_PER_WINDOW = 3000
    MAX_EMPTY_WINDOWS = 120

    def __init__(
        self,
        session_key: int,
        driver_number: int | None = None,
        session_start: str | None = None,
        resume_from: str | None = None,
    ):
        self.session_key = session_key
        self.driver_number = driver_number
        self.session_start = session_start
        self.resume_from = resume_from

    def _fetch_json_with_retries(
        self,
        url: str,
        params: dict | None = None,
        retries: int = 4,
        timeout: int = 20,
    ) -> List[dict]:
        headers = {"User-Agent": "Mozilla/5.0"}
        for attempt in range(retries):
            try:
                resp = requests.get(url, headers=headers, timeout=timeout, params=params)
                if resp.status_code == 200:
                    payload = resp.json()
                    return payload if isinstance(payload, list) else []

                if resp.status_code == 429 and attempt < retries - 1:
                    retry_after = resp.headers.get("Retry-After")
                    wait_seconds = float(retry_after) if retry_after else (attempt + 1) * 1.2
                    time.sleep(wait_seconds)
                    continue

                logger.error(f"Failed to fetch {url}: HTTP {resp.status_code}")
                return []
            except Exception as e:
                if attempt < retries - 1:
                    time.sleep((attempt + 1) * 1.2)
                    continue
                logger.error(f"Failed to fetch {url}: {e}")
                return []
        return []

    @staticmethod
    def _to_api_datetime(dt: datetime) -> str:
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    @staticmethod
    def _parse_client_datetime(value: str | None) -> datetime | None:
        if not value:
            return None
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None

    @staticmethod
    def _downsample(records: List[dict], max_points: int) -> List[dict]:
        if max_points <= 0 or len(records) <= max_points:
            return records
        step = max(1, len(records) // max_points)
        sampled = records[::step]
        if sampled and sampled[-1] != records[-1]:
            sampled.append(records[-1])
        return sampled

    def _fetch_session_bounds(self) -> tuple[datetime | None, datetime | None]:
        sessions = self._fetch_json_with_retries(
            f"{self.BASE_API_URL}/sessions",
            params={"session_key": self.session_key},
            retries=3,
            timeout=12,
        )
        if not sessions:
            return None, None

        s = sessions[0]
        start_raw = s.get("date_start")
        end_raw = s.get("date_end")

        start_dt = None
        end_dt = None
        try:
            if start_raw:
                start_dt = datetime.fromisoformat(str(start_raw).replace("Z", "+00:00"))
            if end_raw:
                end_dt = datetime.fromisoformat(str(end_raw).replace("Z", "+00:00"))
        except ValueError:
            return None, None

        return start_dt, end_dt

    def _fetch_location_window(self, start_dt: datetime, end_dt: datetime) -> List[dict]:
        start_q = quote(self._to_api_datetime(start_dt), safe="")
        end_q = quote(self._to_api_datetime(end_dt), safe="")
        url = (
            f"{self.BASE_API_URL}/location?session_key={self.session_key}"
            f"&date%3E={start_q}&date%3C={end_q}"
        )
        return self._fetch_json_with_retries(url, retries=4, timeout=18)

    async def _stream_sorted_records(
        self,
        records: List[dict],
        playback_speed: float,
        last_packet_time: datetime | None,
    ) -> AsyncGenerator[TelemetryPacket, None]:
        records.sort(key=lambda x: x.get("date", ""))
        for record in records:
            try:
                packet = TelemetryPacket(**record)
                if last_packet_time:
                    time_diff = (packet.date - last_packet_time).total_seconds()
                    if time_diff > 0:
                        await asyncio.sleep(time_diff / playback_speed)
                last_packet_time = packet.date
                yield packet
            except Exception:
                continue

    async def get_stream(self, playback_speed: float = 1.0) -> AsyncGenerator[TelemetryPacket, None]:
        session_start, session_end = await asyncio.to_thread(self._fetch_session_bounds)

        configured_start = self._parse_client_datetime(self.session_start)
        resume_from = self._parse_client_datetime(self.resume_from)

        cursor = resume_from or configured_start or session_start
        if not cursor:
            logger.warning("No valid session start for historical stream.")
            return

        if session_end and cursor >= session_end:
            logger.warning("Replay cursor is already at/after session end.")
            return

        last_packet_time = None
        empty_windows = 0
        has_emitted_data = False

        while True:
            if session_end and cursor >= session_end:
                break

            window_end = cursor + timedelta(seconds=self.WINDOW_SECONDS)
            if session_end and window_end > session_end:
                window_end = session_end

            raw_window = await asyncio.to_thread(self._fetch_location_window, cursor, window_end)
            if not raw_window:
                empty_windows += 1
                if not session_end and empty_windows >= self.MAX_EMPTY_WINDOWS:
                    break
                if has_emitted_data and empty_windows >= self.MAX_EMPTY_WINDOWS:
                    break
                cursor = window_end + timedelta(milliseconds=10)
                continue

            empty_windows = 0
            window = self._downsample(raw_window, self.MAX_POINTS_PER_WINDOW)

            async for packet in self._stream_sorted_records(window, playback_speed, last_packet_time):
                last_packet_time = packet.date
                has_emitted_data = True
                yield packet

            if last_packet_time is not None:
                cursor = last_packet_time + timedelta(milliseconds=10)
            else:
                cursor = window_end + timedelta(milliseconds=10)
