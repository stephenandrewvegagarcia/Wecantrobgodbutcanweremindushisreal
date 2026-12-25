import json
import logging
import math
import os
import time
from datetime import datetime, timezone
from typing import Any, Dict, List

import httpx
from flask import Flask, jsonify, request
from flask_sock import Sock
from pydantic import BaseModel, Field, ValidationError
from skyfield.api import Loader, Star, wgs84

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("skyfield-flask-bridge")

SATNOGS_API_BASE = os.getenv("SATNOGS_API_BASE", "https://network.satnogs.org/api")
EPHEMERIS_DIR = os.getenv("SKYFIELD_DATA_DIR", "./skyfield_data")
DEFAULT_OBSERVER_LAT = float(os.getenv("OBSERVER_LAT", "33.4484"))
DEFAULT_OBSERVER_LON = float(os.getenv("OBSERVER_LON", "-112.0740"))
DEFAULT_OBSERVER_ELEV_M = float(os.getenv("OBSERVER_ELEV_M", "331.0"))
DEFAULT_LOCK = "1/**2 00+21 0,1-1,0 0,1--1,0"
STREAM_INTERVAL_SEC = float(os.getenv("STREAM_INTERVAL_SEC", "3.0"))

app = Flask(__name__)
sock = Sock(app)
_loader = Loader(EPHEMERIS_DIR)
_timescale = None
_ephemeris = None


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_skyfield_context():
    global _timescale, _ephemeris
    if _timescale is None or _ephemeris is None:
        logger.info("Loading Skyfield timescale and de421.bsp from %s...", EPHEMERIS_DIR)
        _timescale = _loader.timescale()
        _ephemeris = _loader("de421.bsp")
    return _timescale, _ephemeris


class TargetRequest(BaseModel):
    target_id: str = Field("m42", description="Catalog or UI target identifier")
    ra_deg: float = Field(..., ge=0.0, lt=360.0, description="J2000 RA in degrees")
    dec_deg: float = Field(..., ge=-90.0, le=90.0, description="J2000 Dec in degrees")
    observer_lat: float = Field(DEFAULT_OBSERVER_LAT, ge=-90.0, le=90.0)
    observer_lon: float = Field(DEFAULT_OBSERVER_LON, ge=-180.0, le=180.0)
    observer_elev_m: float = Field(DEFAULT_OBSERVER_ELEV_M)
    band: str = Field("L-BAND-OBSERVE")
    stabilizer_lock: str = Field(DEFAULT_LOCK)


def compute_skyfield_pointing(req: TargetRequest) -> Dict[str, Any]:
    ts, eph = get_skyfield_context()
    observer = eph["earth"] + wgs84.latlon(
        req.observer_lat,
        req.observer_lon,
        elevation_m=req.observer_elev_m,
    )
    target = Star(ra_hours=req.ra_deg / 15.0, dec_degrees=req.dec_deg)
    apparent = observer.at(ts.now()).observe(target).apparent()

    alt, az, distance = apparent.altaz()
    app_ra, app_dec, _ = apparent.radec()
    distance_au = float(distance.au)

    return {
        "timestamp_utc": utc_now_iso(),
        "target_id": req.target_id,
        "observer": {
            "lat": req.observer_lat,
            "lon": req.observer_lon,
            "elev_m": req.observer_elev_m,
        },
        "j2000": {
            "ra_deg": round(req.ra_deg, 5),
            "dec_deg": round(req.dec_deg, 5),
        },
        "apparent": {
            "ra_hours": round(app_ra.hours, 6),
            "dec_deg": round(app_dec.degrees, 5),
            "altitude_deg": round(alt.degrees, 4),
            "azimuth_deg": round(az.degrees, 4),
            "above_horizon": bool(alt.degrees > 0.0),
        },
        "distance_au": round(distance_au, 2) if math.isfinite(distance_au) else None,
        "band": req.band,
        "stabilizer_lock": req.stabilizer_lock,
    }


def fetch_satnogs_recent_observations(limit: int = 5) -> List[Dict[str, Any]]:
    url = f"{SATNOGS_API_BASE.rstrip('/')}/observations/"
    try:
        with httpx.Client(timeout=6.0) as client:
            response = client.get(url, params={"status": "good", "page_size": limit})
            response.raise_for_status()
            rows = response.json()
            if not isinstance(rows, list):
                return []
            return [
                {
                    "id": observation.get("id"),
                    "start": observation.get("start"),
                    "end": observation.get("end"),
                    "station_name": observation.get("station_name"),
                    "norad_cat_id": observation.get("norad_cat_id"),
                    "waterfall_url": observation.get("waterfall"),
                    "demoddata_count": len(observation.get("demoddata", [])),
                }
                for observation in rows[:limit]
            ]
    except (httpx.HTTPError, ValueError, TypeError) as exc:
        logger.warning("SatNOGS lookup failed: %s", exc)
        return []


def build_telemetry_packet(req: TargetRequest, mono_now: float) -> Dict[str, Any]:
    pointing = compute_skyfield_pointing(req)
    snr_db = round(10.5 + ((int(mono_now) * 3) % 9) * 0.7, 1)
    return {
        "type": "telemetry_packet",
        "packetId": f"PKT-{int(time.time() * 1000)}",
        "transport": "flask-ws",
        "timestamp": utc_now_iso(),
        "snrDb": snr_db,
        "pointing": pointing,
    }


@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return response


@app.get("/health")
def health():
    return jsonify(
        {
            "status": "online",
            "transport": "flask-http+sock",
            "time_utc": utc_now_iso(),
        }
    )


@app.post("/api/target")
def api_target():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Invalid request payload", "details": []}), 400
    try:
        target = TargetRequest(**payload)
    except ValidationError as exc:
        return jsonify({"error": "Invalid request payload", "details": exc.errors()}), 400

    pointing = compute_skyfield_pointing(target)
    observations = fetch_satnogs_recent_observations(limit=3)
    return jsonify({"pointing": pointing, "satnogs_recent_observations": observations})


@app.get("/api/live")
def api_live():
    try:
        ra_deg = float(request.args.get("ra", "83.8221")) % 360.0
        dec_deg = max(-90.0, min(90.0, float(request.args.get("dec", "-5.3911"))))
        target_id = request.args.get("target_id", "m42")
        band = request.args.get("band", "L-BAND-OBSERVE")
        stabilizer_lock = request.args.get("stabilizer_lock", DEFAULT_LOCK)
        limit = max(1, min(10, int(request.args.get("limit", "5"))))
    except ValueError:
        return jsonify({"error": "Invalid query parameters"}), 400

    target = TargetRequest(
        target_id=target_id,
        ra_deg=ra_deg,
        dec_deg=dec_deg,
        band=band,
        stabilizer_lock=stabilizer_lock,
    )
    pointing = compute_skyfield_pointing(target)
    observations = fetch_satnogs_recent_observations(limit=limit)
    return jsonify(
        {
            "status": "live",
            "source": "skyfield+satnogs",
            "timestamp_utc": utc_now_iso(),
            "pointing": pointing,
            "satnogs_recent_observations": observations,
            "observation_count": len(observations),
        }
    )


@sock.route("/ws/radio")
def ws_radio(ws):
    logger.info("WebSocket client connected.")
    streaming_enabled = True
    current_target = TargetRequest(target_id="m42", ra_deg=83.8221, dec_deg=-5.3911)
    last_packet_ts = 0.0

    try:
        ws.send(
            json.dumps(
                {
                    "type": "ack",
                    "message": "Connected to Flask Skyfield Radio Bridge",
                    "timestamp": utc_now_iso(),
                }
            )
        )

        while True:
            try:
                raw = ws.receive(timeout=1.5)
            except TimeoutError:
                raw = ""
            if raw is None:
                break
            if raw:
                try:
                    message = json.loads(raw)
                except json.JSONDecodeError:
                    ws.send(json.dumps({"type": "error", "message": "Invalid JSON payload"}))
                    continue
                if not isinstance(message, dict):
                    ws.send(json.dumps({"type": "error", "message": "Invalid JSON payload"}))
                    continue

                message_type = message.get("type")
                if message_type == "stream_control":
                    streaming_enabled = bool(message.get("enabled", True))
                elif message_type == "ping":
                    ws.send(json.dumps({"type": "pong", "timestamp": utc_now_iso()}))
                elif message_type == "sigma_beacon_request":
                    target_data = message.get("target")
                    if not isinstance(target_data, dict):
                        target_data = {}
                    tx_id = message.get("txId", f"SIG-{int(time.time())}")
                    try:
                        current_target = TargetRequest(
                            target_id=str(target_data.get("id", "custom")),
                            ra_deg=float(target_data.get("ra", 0.0)) % 360.0,
                            dec_deg=max(-90.0, min(90.0, float(target_data.get("dec", 0.0)))),
                            band=str(message.get("band", "L-BAND-OBSERVE")),
                            stabilizer_lock=str(message.get("stabilizerLock", DEFAULT_LOCK)),
                        )
                    except (TypeError, ValueError, ValidationError) as exc:
                        ws.send(json.dumps({"type": "error", "message": f"Bad target: {exc}"}))
                        continue

                    pointing = compute_skyfield_pointing(current_target)
                    observations = fetch_satnogs_recent_observations(limit=3)
                    ws.send(
                        json.dumps(
                            {
                                "type": "ack",
                                "txId": tx_id,
                                "timestamp": pointing["timestamp_utc"],
                                "pointing": pointing,
                                "satnogs_observations": observations,
                            }
                        )
                    )
                elif message_type == "telemetry_packet":
                    ws.send(json.dumps(message))

            now_mono = time.monotonic()
            if streaming_enabled and now_mono - last_packet_ts >= STREAM_INTERVAL_SEC:
                last_packet_ts = now_mono
                ws.send(json.dumps(build_telemetry_packet(current_target, now_mono)))
    except Exception as exc:
        logger.info("WebSocket client disconnected (%s).", exc)


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=False)
