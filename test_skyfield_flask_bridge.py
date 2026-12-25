import unittest
from unittest.mock import patch

import skyfield_flask_bridge as bridge


class SkyfieldBridgeTests(unittest.TestCase):
    def setUp(self):
        self.client = bridge.app.test_client()

    def test_health_is_online_with_cors_enabled(self):
        response = self.client.get("/health")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["status"], "online")
        self.assertEqual(response.headers["Access-Control-Allow-Origin"], "*")

    def test_live_endpoint_returns_pointing_and_observation_count(self):
        pointing = {
            "target_id": "m42",
            "apparent": {
                "ra_hours": 5.588,
                "dec_deg": -5.39,
                "altitude_deg": 30.0,
                "azimuth_deg": 180.0,
                "above_horizon": True,
            },
        }
        with (
            patch.object(bridge, "compute_skyfield_pointing", return_value=pointing),
            patch.object(
                bridge,
                "fetch_satnogs_recent_observations",
                return_value=[{"id": 1}],
            ),
        ):
            response = self.client.get("/api/live?ra=83.8221&dec=-5.3911&limit=3")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["pointing"], pointing)
        self.assertEqual(response.json["observation_count"], 1)

    def test_live_endpoint_rejects_invalid_query_parameters(self):
        response = self.client.get("/api/live?ra=not-a-number")

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json["error"], "Invalid query parameters")

    def test_target_endpoint_rejects_invalid_payload(self):
        response = self.client.post("/api/target", json={"ra_deg": 400, "dec_deg": 0})

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json["error"], "Invalid request payload")


if __name__ == "__main__":
    unittest.main()
