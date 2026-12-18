import math
import warnings
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import requests

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.cache.backends.base import CacheKeyWarning
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIRequestFactory, force_authenticate

from api.risk import recommend_route, risk_for_weather, summarize_route
from api.routing import MappingProviderError, _geocode_cache_key, geocode, route_geometry
from api.views import (
    HealthCheckView,
    PlanRouteView,
    cumulative_distances,
    estimate_arrival,
    haversine_miles,
    sample_route,
)
from api.weather import checkpoint_forecast, fetch_weather_series, parse_hourly_weather, parse_met_no_weather


class CheckpointTests(SimpleTestCase):
    def test_sampling_intervals_include_origin_and_destination(self):
        coordinates = [[0, 0], [2, 0]]
        for interval in (10, 25, 50):
            with self.subTest(interval=interval):
                points = sample_route(coordinates, interval)
                self.assertEqual(points[0][2], 0)
                self.assertEqual(points[-1][:2], coordinates[-1])
                self.assertTrue(all(
                    0 < later[2] - earlier[2] <= interval
                    for earlier, later in zip(points, points[1:])
                ))
                self.assertTrue(all(
                    abs((later[2] - earlier[2]) - interval) < 1e-6
                    for earlier, later in zip(points, points[1:-1])
                ))

    def test_arrival_estimate_uses_progress_along_route(self):
        departure = datetime(2026, 12, 15, 12, tzinfo=timezone.utc)
        arrival = estimate_arrival(departure, 3600, 25, 100)
        self.assertEqual(arrival, departure + timedelta(minutes=15))


class DistanceCalculationTests(SimpleTestCase):
    def test_identical_coordinates_have_zero_distance(self):
        self.assertEqual(haversine_miles([-87.6, 41.8], [-87.6, 41.8]), 0.0)

    def test_geojson_longitude_latitude_route_has_expected_distance(self):
        distance = haversine_miles([-87.6298, 41.8781], [-83.0458, 42.3314])
        self.assertAlmostEqual(distance, 237.8, delta=1.0)

    def test_very_close_coordinates_remain_positive_and_finite(self):
        distance = haversine_miles([0.0, 0.0], [1e-9, 0.0])
        self.assertGreater(distance, 0)
        self.assertLess(distance, 0.00001)
        self.assertTrue(math.isfinite(distance))

    def test_invalid_coordinate_values_raise_instead_of_becoming_zero(self):
        invalid_coordinates = (
            [181, 0],
            [0, -90.0001],
            [float("nan"), 0],
            [0, float("inf")],
            ["-87.6", 41.8],
            [True, 0],
            [-87.6],
            None,
        )
        for coordinate in invalid_coordinates:
            with self.subTest(coordinate=coordinate):
                with self.assertRaises(ValueError):
                    haversine_miles(coordinate, [0, 0])

    def test_antipodal_and_geographic_boundary_values_are_stable(self):
        antipodal = haversine_miles([-180, -90], [180, 90])
        self.assertAlmostEqual(antipodal, math.pi * 3958.7613, places=6)
        dateline_crossing = haversine_miles([179.9, 0], [-179.9, 0])
        self.assertGreater(dateline_crossing, 0)
        self.assertLess(dateline_crossing, 20)
        self.assertEqual(haversine_miles([0, 90], [120, 90]), 0.0)

    def test_cumulative_distances_are_finite_nonnegative_and_include_duplicates(self):
        coordinates = [[0, 0], [1, 0], [1, 0], [2, 0]]
        distances = cumulative_distances(coordinates)
        expected_one_degree = 3958.7613 * math.radians(1)
        self.assertEqual(len(distances), len(coordinates))
        self.assertEqual(distances[0], 0.0)
        self.assertEqual(distances[2], distances[1])
        self.assertAlmostEqual(distances[-1], 2 * expected_one_degree, places=8)
        self.assertTrue(all(math.isfinite(value) and value >= 0 for value in distances))

    def test_cumulative_distances_reject_invalid_geometry(self):
        for coordinates in ([], [[0, 0], [0, 91]], [[0, 0], [float("inf"), 0]]):
            with self.subTest(coordinates=coordinates):
                with self.assertRaises(ValueError):
                    cumulative_distances(coordinates)


class WeatherParsingTests(SimpleTestCase):
    def test_parser_normalizes_units_and_timezone(self):
        payload = {
            "hourly_units": {
                "temperature_2m": "°F",
                "rain": "mm",
                "snowfall": "cm",
                "wind_speed_10m": "km/h",
            },
            "hourly": {
                "time": ["2026-12-15T13:00+01:00"],
                "temperature_2m": [32],
                "rain": [25.4],
                "snowfall": [2.54],
                "wind_speed_10m": [16.09344],
            },
        }
        parsed = parse_hourly_weather(payload)
        self.assertEqual(parsed["2026-12-15T12:00:00Z"], {
            "temperature": 32.0,
            "rain": 1.0,
            "snow": 1.0,
            "wind": 10.0,
        })

    def test_incomplete_api_record_is_unavailable_not_zero_weather(self):
        parsed = parse_hourly_weather({
            "hourly_units": {},
            "hourly": {
                "time": ["2026-12-15T12:00"],
                "temperature_2m": [None],
                "rain": [0],
                "snowfall": [0],
                "wind_speed_10m": [0],
            },
        })
        self.assertEqual(parsed, {})

    def test_fetch_batches_duplicate_coordinate_day_and_forecast_is_timestamped(self):
        cache.clear()
        response_data = {
            "hourly_units": {
                "temperature_2m": "°F",
                "rain": "inch",
                "snowfall": "inch",
                "wind_speed_10m": "mph",
            },
            "hourly": {
                "time": [
                    (datetime(2026, 12, 15, tzinfo=timezone.utc) + timedelta(hours=hour))
                    .strftime("%Y-%m-%dT%H:%M")
                    for hour in range(72)
                ],
                "temperature_2m": [40] * 72,
                "rain": [0.1] * 72,
                "snowfall": [0] * 72,
                "wind_speed_10m": [25] * 72,
            },
        }
        mocked_response = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: response_data,
        })()
        arrival = datetime(2026, 12, 15, 12, 30, tzinfo=timezone.utc)
        with patch("api.weather.requests.get", return_value=mocked_response) as get:
            series = fetch_weather_series([
                (-87.6, 41.8, arrival),
                (-87.60001, 41.80001, arrival + timedelta(hours=1)),
            ])
        self.assertEqual(get.call_count, 1)
        request_params = get.call_args.kwargs["params"]
        self.assertEqual(request_params["latitude"], "41.8000")
        self.assertEqual(request_params["longitude"], "-87.6000")
        first = series[(round(-87.6, 4), round(41.8, 4), arrival.isoformat())]
        forecast = checkpoint_forecast(first, arrival, 30000)
        self.assertEqual(len(forecast), 49)
        self.assertEqual(forecast[0]["timestamp"], "2026-12-15T12:00:00Z")
        self.assertEqual(forecast[0]["weather"]["rain"], 0.1)
        self.assertEqual(forecast[0]["risk"], "Moderate")
        self.assertEqual(forecast[48]["timestamp"], "2026-12-17T12:00:00Z")

    def test_missing_forecast_timestamps_remain_unavailable(self):
        arrival = datetime(2026, 12, 15, 12, tzinfo=timezone.utc)
        forecast = checkpoint_forecast({}, arrival, 30000)
        self.assertIsNone(forecast[0]["weather"])
        self.assertEqual(forecast[0]["risk"], "Unavailable")
        self.assertIsNone(forecast[0]["riskScore"])

    def test_met_no_parser_converts_units_and_skips_incomplete_entries(self):
        parsed = parse_met_no_weather({
            "properties": {
                "timeseries": [
                    {
                        "time": "2026-12-17T12:00:00Z",
                        "data": {
                            "instant": {"details": {"air_temperature": 0.0, "wind_speed": 10.0}},
                            "next_1_hours": {
                                "summary": {"symbol_code": "heavyrain"},
                                "details": {"precipitation_amount": 25.4},
                            },
                        },
                    },
                    {
                        "time": "2026-12-17T13:00:00Z",
                        "data": {
                            "instant": {"details": {"air_temperature": -5.0, "wind_speed": 5.0}},
                            "next_1_hours": {
                                "summary": {"symbol_code": "heavysnow"},
                                "details": {"precipitation_amount": 2.54},
                            },
                        },
                    },
                    {
                        "time": "2026-12-17T14:00:00Z",
                        "data": {
                            "instant": {"details": {"air_temperature": 10.0, "wind_speed": 2.0}},
                        },
                    },
                ],
            },
        })
        self.assertAlmostEqual(parsed["2026-12-17T12:00:00Z"]["temperature"], 32.0)
        self.assertAlmostEqual(parsed["2026-12-17T12:00:00Z"]["rain"], 1.0)
        self.assertEqual(parsed["2026-12-17T12:00:00Z"]["snow"], 0.0)
        self.assertAlmostEqual(parsed["2026-12-17T12:00:00Z"]["wind"], 22.36936, places=4)
        self.assertEqual(parsed["2026-12-17T13:00:00Z"]["rain"], 0.0)
        self.assertAlmostEqual(parsed["2026-12-17T13:00:00Z"]["snow"], 1.0)
        self.assertNotIn("2026-12-17T14:00:00Z", parsed)

    def test_fetch_falls_back_to_met_no_when_open_meteo_fails(self):
        cache.clear()
        rate_limited = type("Response", (), {
            "raise_for_status": lambda self: (_ for _ in ()).throw(requests.HTTPError("429 Too Many Requests")),
        })()
        met_ok = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: {
                "properties": {
                    "timeseries": [
                        {
                            "time": "2026-12-17T12:00:00Z",
                            "data": {
                                "instant": {"details": {"air_temperature": 5.0, "wind_speed": 4.4704}},
                                "next_1_hours": {
                                    "summary": {"symbol_code": "cloudy"},
                                    "details": {"precipitation_amount": 0.0},
                                },
                            },
                        },
                    ],
                },
            },
        })()
        arrival = datetime(2026, 12, 17, 12, 15, tzinfo=timezone.utc)
        with patch("api.weather.requests.get", side_effect=[rate_limited, met_ok]):
            series = fetch_weather_series([(-87.6, 41.8, arrival)])
        key = (round(-87.6, 4), round(41.8, 4), arrival.isoformat())
        forecast = checkpoint_forecast(series[key], arrival, 30000)
        self.assertIsNotNone(forecast[0]["weather"])
        self.assertAlmostEqual(forecast[0]["weather"]["wind"], 10.0, places=4)
        self.assertEqual(forecast[0]["risk"], "Low")

    def test_fetch_returns_empty_when_both_weather_providers_fail(self):
        cache.clear()
        fail_resp = type("Response", (), {
            "raise_for_status": lambda self: (_ for _ in ()).throw(requests.HTTPError("503 Service Unavailable")),
        })()
        arrival = datetime(2026, 12, 17, 12, 15, tzinfo=timezone.utc)
        with patch("api.weather.requests.get", side_effect=[fail_resp, fail_resp]):
            series = fetch_weather_series([(-87.6, 41.8, arrival)])
        key = (round(-87.6, 4), round(41.8, 4), arrival.isoformat())
        self.assertEqual(series[key], {})


class RiskBoundaryTests(SimpleTestCase):
    def test_every_wind_boundary(self):
        cases = [
            (0, "Low"),
            (24.99, "Low"),
            (25, "Moderate"),
            (25.01, "Moderate"),
            (34.99, "Moderate"),
            (35, "High"),
            (35.01, "High"),
            (44.99, "High"),
            (45, "Severe"),
            (45.01, "Severe"),
            (54.99, "Severe"),
            (55, "No Travel"),
            (55.01, "No Travel"),
        ]
        for wind, expected in cases:
            with self.subTest(wind=wind):
                self.assertEqual(risk_for_weather(wind, 0, 0, 30000), expected)

    def test_every_rain_boundary(self):
        cases = [
            (0, "Low"),
            (0.0999, "Low"),
            (0.10, "Moderate"),
            (0.1001, "Moderate"),
            (0.2499, "Moderate"),
            (0.25, "High"),
            (0.2501, "High"),
            (0.4999, "High"),
            (0.50, "Severe"),
            (0.5001, "Severe"),
            (0.9999, "Severe"),
            (1.0, "Severe"),
            (1.0001, "No Travel"),
        ]
        for rain, expected in cases:
            with self.subTest(rain=rain):
                self.assertEqual(risk_for_weather(0, rain, 0, 30000), expected)

    def test_every_snow_boundary(self):
        cases = [
            (0, "Low"),
            (0.4999, "Low"),
            (0.5, "Moderate"),
            (0.5001, "Moderate"),
            (0.9999, "Moderate"),
            (1.0, "High"),
            (1.0001, "High"),
            (1.9999, "High"),
            (2.0, "Severe"),
            (2.0001, "Severe"),
            (2.9999, "Severe"),
            (3.0, "Severe"),
            (3.0001, "No Travel"),
        ]
        for snow, expected in cases:
            with self.subTest(snow=snow):
                self.assertEqual(risk_for_weather(0, 0, snow, 30000), expected)

    def test_load_weight_edges_and_wind_rules(self):
        cases = [
            (54.99, 30000, "Severe"),
            (55, 1, "No Travel"),
            (55, 0.01, "No Travel"),
            (44.99, 30000.01, "High"),
            (45, 29999.99, "Severe"),
            (45, 30000, "Severe"),
            (45, 30000.01, "No Travel"),
            (54.99, 30000.01, "No Travel"),
            (54.99, 40000, "No Travel"),
            (34.99, 40000.01, "Moderate"),
            (35, 39999.99, "High"),
            (35, 40000, "High"),
            (35, 40000.01, "Severe"),
            (44.99, 40000, "High"),
            (44.99, 40000.01, "Severe"),
            (44.99, 50000, "Severe"),
        ]
        for wind, load, expected in cases:
            with self.subTest(wind=wind, load=load):
                self.assertEqual(risk_for_weather(wind, 0, 0, load), expected)

    def test_simultaneous_hazards_use_the_highest_risk(self):
        self.assertEqual(risk_for_weather(25, 0.5, 0.5, 30000), "Severe")
        self.assertEqual(risk_for_weather(25, 1.01, 2, 30000), "No Travel")
        self.assertEqual(risk_for_weather(35, 0.25, 1.0, 40000.01), "Severe")
        self.assertEqual(risk_for_weather(35, 0.25, 3.01, 40000.01), "No Travel")
        self.assertEqual(risk_for_weather(24.99, 0.0999, 0.4999, 50000), "Low")
        self.assertEqual(risk_for_weather(24.99, 0.25, 0.5, 30000), "High")

    def test_missing_or_invalid_values_are_not_classified_as_low(self):
        invalid_cases = (
            (None, 0, 0, 30000),
            (0, None, 0, 30000),
            (0, 0, None, 30000),
            (0, 0, 0, None),
            (float("nan"), 0, 0, 30000),
            (float("inf"), 0, 0, 30000),
            (-0.01, 0, 0, 30000),
            (0, -0.01, 0, 30000),
            (0, 0, -0.01, 30000),
            (0, 0, 0, 0),
            (0, 0, 0, -1),
            (True, 0, 0, 30000),
            (0, 0, 0, True),
        )
        for values in invalid_cases:
            with self.subTest(values=values):
                self.assertIsNone(risk_for_weather(*values))


class RouteRiskTests(SimpleTestCase):
    def test_route_risk_miles_are_distance_weighted_without_double_counting(self):
        checkpoints = [
            {"distanceFromOriginMiles": 0, "risk": "Severe"},
            {"distanceFromOriginMiles": 10, "risk": "High"},
            {"distanceFromOriginMiles": 25, "risk": "Low"},
        ]
        summary = summarize_route(checkpoints, 30)
        self.assertEqual(summary["severeMiles"], 10)
        self.assertEqual(summary["highMiles"], 15)
        self.assertEqual(summary["lowMiles"], 5)
        self.assertEqual(summary["unavailableMiles"], 0)
        self.assertTrue(summary["safe"])
        self.assertEqual(summary["averageRisk"], 3.0)

    def test_missing_weather_marks_route_incomplete_and_unsafe(self):
        summary = summarize_route([
            {"distanceFromOriginMiles": 0, "risk": None},
            {"distanceFromOriginMiles": 10, "risk": "Low"},
        ], 20)
        self.assertEqual(summary["unavailableMiles"], 10)
        self.assertFalse(summary["weatherComplete"])
        self.assertFalse(summary["safe"])
        self.assertIsNone(summary["averageRisk"])

    def test_missing_or_no_travel_weather_at_destination_still_makes_route_unsafe(self):
        incomplete = summarize_route([
            {"distanceFromOriginMiles": 0, "risk": "Low"},
            {"distanceFromOriginMiles": 10, "risk": None},
        ], 10)
        no_travel = summarize_route([
            {"distanceFromOriginMiles": 0, "risk": "Low"},
            {"distanceFromOriginMiles": 10, "risk": "No Travel"},
        ], 10)
        self.assertFalse(incomplete["weatherComplete"])
        self.assertFalse(incomplete["safe"])
        self.assertTrue(no_travel["hasNoTravel"])
        self.assertFalse(no_travel["safe"])

    def test_recommendation_priority_and_safety_filter(self):
        routes = [
            {"id": "fastest", "safe": True, "severeMiles": 2, "highMiles": 0, "averageRisk": 2, "durationMinutes": 60},
            {"id": "safer", "safe": True, "severeMiles": 0, "highMiles": 2, "averageRisk": 3, "durationMinutes": 120},
            {"id": "no-travel", "safe": False, "severeMiles": 0, "highMiles": 0, "averageRisk": 1, "durationMinutes": 10},
        ]
        self.assertEqual(recommend_route(routes), "safer")
        self.assertIsNone(recommend_route([routes[2]]))

    def test_unavailable_string_risk_is_treated_as_incomplete_not_crashed(self):
        summary = summarize_route([
            {"distanceFromOriginMiles": 0, "risk": "Unavailable"},
            {"distanceFromOriginMiles": 10, "risk": "Low"},
        ], 20)
        self.assertEqual(summary["unavailableMiles"], 10)
        self.assertFalse(summary["weatherComplete"])
        self.assertFalse(summary["safe"])
        self.assertIsNone(summary["averageRisk"])

    def test_recommendation_uses_tiebreakers_after_excluding_no_travel(self):
        routes = [
            {"id": "no-travel", "safe": False, "severeMiles": 0, "highMiles": 0, "averageRisk": 1.0, "durationMinutes": 5},
            {"id": "more-high", "safe": True, "severeMiles": 0, "highMiles": 10, "averageRisk": 1.5, "durationMinutes": 30},
            {"id": "higher-avg", "safe": True, "severeMiles": 0, "highMiles": 5, "averageRisk": 2.0, "durationMinutes": 30},
            {"id": "slower", "safe": True, "severeMiles": 0, "highMiles": 5, "averageRisk": 1.5, "durationMinutes": 90},
            {"id": "best", "safe": True, "severeMiles": 0, "highMiles": 5, "averageRisk": 1.5, "durationMinutes": 60},
        ]
        self.assertEqual(recommend_route(routes), "best")


class RouteApiTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(username="driver1", password="password123")

    def test_api_contract_includes_three_routes_checkpoint_forecasts_and_summary(self):
        route = lambda middle_lat: {
            "geometry": {"coordinates": [[-87.6, 41.8], [-87.1, middle_lat], [-86.6, 41.8]]},
            "duration": 3600,
        }
        factory = APIRequestFactory()
        request = factory.post("/api/routes/", {
            "origin": "Chicago, IL",
            "destination": "Detroit, MI",
            "departure": "2026-12-15T12:00:00Z",
            "loadWeight": 30000,
            "intervalMiles": 25,
        }, format="json")
        force_authenticate(request, user=self.user)
        with (
            patch("api.views.geocode", side_effect=[[-87.6, 41.8], [-83.0, 42.3]]),
            patch("api.views.route_geometry", return_value=[route(41.9), route(42.0), route(42.1)]),
            patch("api.views.fetch_weather_series", return_value={}),
        ):
            response = PlanRouteView.as_view()(request)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data["routes"]), 3)
        self.assertIn("recommendedRouteId", response.data)
        self.assertIsNone(response.data["recommendedRouteId"])
        first_checkpoint = response.data["routes"][0]["checkpoints"][0]
        self.assertIn("latitude", first_checkpoint)
        self.assertIn("longitude", first_checkpoint)
        self.assertIn("distanceFromOriginMiles", first_checkpoint)
        self.assertIn("eta", first_checkpoint)
        self.assertEqual(len(first_checkpoint["forecast"]), 49)
        self.assertFalse(response.data["routes"][0]["weatherComplete"])

    def test_api_applies_load_rules_excludes_no_travel_and_populates_hourly_forecast(self):
        route = lambda lat, duration: {
            "geometry": {"coordinates": [[-87.6, lat], [-86.6, lat]]},
            "duration": duration,
        }
        r1 = route(41.8, 1800)  # fastest, but hits 45 mph wind with 35000 lb -> No Travel
        r2 = route(42.0, 3600)  # hits 35 mph wind with 35000 lb -> High
        r3 = route(42.2, 3600)  # calm at departure, escalates at +1h/+2h

        def fake_weather(locations):
            result = {}
            for lon, lat, arrival in locations:
                key = (round(lon, 4), round(lat, 4), arrival.isoformat())
                if round(lat, 4) == 41.8:
                    result[key] = {
                        "2026-12-15T12:00:00Z": {"temperature": 40.0, "rain": 0.0, "snow": 0.0, "wind": 45.0},
                        "2026-12-15T13:00:00Z": {"temperature": 40.0, "rain": 0.0, "snow": 0.0, "wind": 45.0},
                    }
                elif round(lat, 4) == 42.0:
                    result[key] = {
                        "2026-12-15T12:00:00Z": {"temperature": 40.0, "rain": 0.0, "snow": 0.0, "wind": 35.0},
                        "2026-12-15T13:00:00Z": {"temperature": 40.0, "rain": 0.0, "snow": 0.0, "wind": 35.0},
                    }
                else:
                    result[key] = {
                        "2026-12-15T12:00:00Z": {"temperature": 40.0, "rain": 0.0, "snow": 0.0, "wind": 10.0},
                        "2026-12-15T13:00:00Z": {"temperature": 38.0, "rain": 0.25, "snow": 0.0, "wind": 20.0},
                        "2026-12-15T14:00:00Z": {"temperature": 32.0, "rain": 0.0, "snow": 2.5, "wind": 20.0},
                    }
            return result

        request = APIRequestFactory().post("/api/routes/", {
            "origin": "Chicago, IL",
            "destination": "Detroit, MI",
            "departure": "2026-12-15T12:00:00Z",
            "loadWeight": 35000,
            "intervalMiles": 50,
        }, format="json")
        force_authenticate(request, user=self.user)
        with (
            patch("api.views.geocode", side_effect=[[-87.6, 41.8], [-83.0, 42.3]]),
            patch("api.views.route_geometry", return_value=[r1, r2, r3]),
            patch("api.views.fetch_weather_series", side_effect=fake_weather),
        ):
            response = PlanRouteView.as_view()(request)

        self.assertEqual(response.status_code, 200)
        routes = response.data["routes"]
        self.assertTrue(routes[0]["hasNoTravel"])
        self.assertFalse(routes[0]["safe"])
        self.assertTrue(routes[1]["safe"])
        self.assertGreater(routes[1]["highMiles"], 0)
        self.assertEqual(routes[1]["severeMiles"], 0)
        self.assertEqual(response.data["recommendedRouteId"], "route-3")
        cp_r3 = routes[2]["checkpoints"][0]
        self.assertEqual(cp_r3["forecast"][0]["risk"], "Low")
        self.assertEqual(cp_r3["forecast"][1]["risk"], "High")
        self.assertEqual(cp_r3["forecast"][2]["risk"], "Severe")

    def test_api_rejects_bad_interval_before_provider_calls(self):
        request = APIRequestFactory().post("/api/routes/", {
            "origin": "Chicago",
            "destination": "Detroit",
            "departure": "2026-12-15T12:00:00Z",
            "loadWeight": 30000,
            "intervalMiles": 15,
        }, format="json")
        force_authenticate(request, user=self.user)
        with patch("api.views.geocode") as geocode_mock:
            response = PlanRouteView.as_view()(request)
        self.assertEqual(response.status_code, 400)
        geocode_mock.assert_not_called()

    def test_api_returns_gateway_error_for_invalid_route_coordinates(self):
        route = {
            "geometry": {"coordinates": [[-87.6, 41.8], [-86.6, 91]]},
            "duration": 3600,
        }
        request = APIRequestFactory().post("/api/routes/", {
            "origin": "Chicago, IL",
            "destination": "Detroit, MI",
            "departure": "2026-12-15T12:00:00Z",
            "loadWeight": 30000,
            "intervalMiles": 25,
        }, format="json")
        force_authenticate(request, user=self.user)
        with (
            patch("api.views.geocode", side_effect=[[-87.6, 41.8], [-83.0, 42.3]]),
            patch("api.views.route_geometry", return_value=[route, route, route]),
        ):
            response = PlanRouteView.as_view()(request)
        self.assertEqual(response.status_code, 502)
        self.assertIn("invalid route coordinates", response.data["error"])

    def test_health_check_endpoint_returns_ok(self):
        response = self.client.get("/api/health/", HTTP_HOST="localhost")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})
        root_response = self.client.get("/", HTTP_HOST="localhost")
        self.assertEqual(root_response.status_code, 200)
        self.assertEqual(root_response.json(), {"status": "ok"})

    def test_api_returns_clean_502_when_geocoding_providers_return_non_json(self):
        cache.clear()
        html_response = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: (_ for _ in ()).throw(
                requests.exceptions.JSONDecodeError("Expecting value", "\n<html>blocked</html>", 1)
            ),
        })()
        request = APIRequestFactory().post("/api/routes/", {
            "origin": "Chicago, IL",
            "destination": "Detroit, MI",
            "departure": "2026-12-15T12:00:00Z",
            "loadWeight": 30000,
            "intervalMiles": 25,
        }, format="json")
        force_authenticate(request, user=self.user)
        with patch("api.routing.requests.get", return_value=html_response):
            response = PlanRouteView.as_view()(request)
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("Expecting value", response.data["error"])
        self.assertIn("temporarily unavailable", response.data["error"].lower())

    def test_api_returns_clean_502_when_routing_provider_returns_non_json(self):
        html_response = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: (_ for _ in ()).throw(
                requests.exceptions.JSONDecodeError("Expecting value", "\n<html>error</html>", 1)
            ),
        })()
        request = APIRequestFactory().post("/api/routes/", {
            "origin": "Chicago, IL",
            "destination": "Detroit, MI",
            "departure": "2026-12-15T12:00:00Z",
            "loadWeight": 30000,
            "intervalMiles": 25,
        }, format="json")
        force_authenticate(request, user=self.user)
        with (
            patch("api.views.geocode", side_effect=[[-87.6, 41.8], [-83.0, 42.3]]),
            patch("api.routing.requests.get", return_value=html_response),
        ):
            response = PlanRouteView.as_view()(request)
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("Expecting value", response.data["error"])
        self.assertIn("temporarily unavailable", response.data["error"].lower())


class RoutingCacheTests(SimpleTestCase):
    def test_geocode_cache_key_is_backend_compatible_for_long_queries(self):
        query = "Chicago, Illinois " * 20
        key = _geocode_cache_key(query)
        self.assertLessEqual(len(key), 250)
        self.assertNotIn(" ", key)
        self.assertTrue(key.startswith("spotter:geocode:"))

        response = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: [{"lon": "-87.6", "lat": "41.8"}],
        })()
        cache.clear()
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always", CacheKeyWarning)
            with patch("api.routing.requests.get", return_value=response):
                self.assertEqual(geocode(query), [-87.6, 41.8])
        self.assertFalse(any(issubclass(item.category, CacheKeyWarning) for item in caught))

    def test_route_geometry_continues_past_failed_detour_waypoint(self):
        route = lambda lat: {
            "geometry": {"coordinates": [[-87.6, 41.8], [-85.3, lat], [-83.0, 42.3]]},
            "duration": 3600,
        }
        good_one = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: {"routes": [route(41.9), route(42.2)]},
        })()
        bad_detour = type("Response", (), {
            "raise_for_status": lambda self: (_ for _ in ()).throw(requests.HTTPError("400 Bad Request")),
        })()
        good_two = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: {"routes": [route(41.6)]},
        })()
        with patch("api.routing.requests.get", side_effect=[good_one, bad_detour, good_two]):
            routes = route_geometry([-87.6, 41.8], [-83.0, 42.3])
        self.assertEqual(len(routes), 3)

    def test_geocode_falls_back_to_photon_when_nominatim_returns_html(self):
        cache.clear()
        nominatim_html = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: (_ for _ in ()).throw(
                requests.exceptions.JSONDecodeError("Expecting value", "\n<html>blocked</html>", 1)
            ),
        })()
        photon_ok = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: {
                "features": [{"geometry": {"coordinates": [-87.6244, 41.8756]}}]
            },
        })()
        with patch("api.routing.requests.get", side_effect=[nominatim_html, photon_ok]) as get_mock:
            coords = geocode("Chicago, IL")
        self.assertEqual(coords, [-87.6244, 41.8756])
        self.assertEqual(get_mock.call_count, 2)

    def test_geocode_raises_value_error_when_all_providers_return_empty_results(self):
        cache.clear()
        empty_nominatim = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: [],
        })()
        empty_photon = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: {"features": []},
        })()
        empty_open_meteo = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: {"results": []},
        })()
        with patch(
            "api.routing.requests.get",
            side_effect=[empty_nominatim, empty_photon, empty_open_meteo],
        ):
            with self.assertRaisesRegex(ValueError, "Could not locate"):
                geocode("NonexistentPlaceXYZ123")

    def test_geocode_raises_provider_error_when_all_providers_return_non_json(self):
        cache.clear()
        html_response = type("Response", (), {
            "raise_for_status": lambda self: None,
            "json": lambda self: (_ for _ in ()).throw(
                requests.exceptions.JSONDecodeError("Expecting value", "\n<html>blocked</html>", 1)
            ),
        })()
        with patch("api.routing.requests.get", return_value=html_response):
            with self.assertRaises(MappingProviderError):
                geocode("Chicago, IL")


class DangerousWeatherScenarioTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(username="driver2", password="password123")

    def _mock_route(self, lat, duration):
        return {
            "geometry": {"coordinates": [[-87.6, lat], [-86.6, lat]]},
            "duration": duration,
        }

    def _post_route_request(self, load_weight=35000):
        request = APIRequestFactory().post("/api/routes/", {
            "origin": "Chicago, IL",
            "destination": "Detroit, MI",
            "departure": "2026-12-15T12:00:00Z",
            "loadWeight": load_weight,
            "intervalMiles": 50,
        }, format="json")
        force_authenticate(request, user=self.user)
        return request

    def test_wind_dangerous_scenarios(self):
        cases = [
            (20, "Low"),
            (30, "Moderate"),
            (40, "High"),
            (48, "Severe"),
            (56, "No Travel"),
        ]
        for wind, expected in cases:
            with self.subTest(wind=wind):
                self.assertEqual(risk_for_weather(wind, 0, 0, 30000), expected)

    def test_rainfall_dangerous_scenarios(self):
        cases = [
            (0.05, "Low"),
            (0.15, "Moderate"),
            (0.30, "High"),
            (0.75, "Severe"),
            (1.10, "No Travel"),
        ]
        for rain, expected in cases:
            with self.subTest(rain=rain):
                self.assertEqual(risk_for_weather(0, rain, 0, 30000), expected)

    def test_snowfall_dangerous_scenarios(self):
        cases = [
            (0.2, "Low"),
            (0.7, "Moderate"),
            (1.5, "High"),
            (2.5, "Severe"),
            (3.5, "No Travel"),
        ]
        for snow, expected in cases:
            with self.subTest(snow=snow):
                self.assertEqual(risk_for_weather(0, 0, snow, 30000), expected)

    def test_truck_load_restriction_scenarios(self):
        self.assertEqual(risk_for_weather(48, 0, 0, 35000), "No Travel")
        self.assertEqual(risk_for_weather(40, 0, 0, 45000), "Severe")
        self.assertEqual(risk_for_weather(40, 0, 0, 30000), "High")
        for load in (1, 1000, 30000, 45000, 80000):
            with self.subTest(load=load):
                self.assertEqual(risk_for_weather(56, 0, 0, load), "No Travel")

    def test_missing_and_incomplete_weather_never_classified_as_low_or_safe_in_api(self):
        r1 = self._mock_route(41.8, 1800)  # all missing
        r2 = self._mock_route(42.0, 3600)  # missing at destination (13:00Z)
        r3 = self._mock_route(42.2, 3600)  # complete Low weather

        def fake_weather(locations):
            series = {}
            for lon, lat, arrival in locations:
                key = (round(lon, 4), round(lat, 4), arrival.isoformat())
                if round(lat, 4) == 41.8:
                    series[key] = {}
                elif round(lat, 4) == 42.0:
                    series[key] = {
                        "2026-12-15T12:00:00Z": {"temperature": 35.0, "rain": 0.0, "snow": 0.0, "wind": 10.0},
                    }
                else:
                    series[key] = {
                        "2026-12-15T12:00:00Z": {"temperature": 35.0, "rain": 0.05, "snow": 0.0, "wind": 20.0},
                        "2026-12-15T13:00:00Z": {"temperature": 35.0, "rain": 0.05, "snow": 0.0, "wind": 20.0},
                    }
            return series

        with (
            patch("api.views.geocode", side_effect=[[-87.6, 41.8], [-83.0, 42.3]]),
            patch("api.views.route_geometry", return_value=[r1, r2, r3]),
            patch("api.views.fetch_weather_series", side_effect=fake_weather),
        ):
            response = PlanRouteView.as_view()(self._post_route_request(load_weight=30000))

        self.assertEqual(response.status_code, 200)
        routes = response.data["routes"]
        self.assertIsNone(routes[0]["checkpoints"][0]["risk"])
        self.assertEqual(routes[0]["checkpoints"][0]["forecast"][0]["risk"], "Unavailable")
        self.assertFalse(routes[0]["weatherComplete"])
        self.assertFalse(routes[0]["safe"])
        self.assertIsNone(routes[1]["checkpoints"][-1]["risk"])
        self.assertFalse(routes[1]["weatherComplete"])
        self.assertFalse(routes[1]["safe"])
        self.assertTrue(routes[2]["weatherComplete"])
        self.assertTrue(routes[2]["safe"])
        self.assertEqual(response.data["recommendedRouteId"], "route-3")

    def test_no_travel_route_excluded_and_safest_route_selected_via_api(self):
        r1 = self._mock_route(41.8, 1200)  # fastest, wind=48 with 35000 lb -> No Travel
        r2 = self._mock_route(42.0, 2400)  # snow=2.5 -> Severe
        r3 = self._mock_route(42.2, 3600)  # rain=0.30 -> High (safest)

        def fake_weather(locations):
            series = {}
            for lon, lat, arrival in locations:
                key = (round(lon, 4), round(lat, 4), arrival.isoformat())
                if round(lat, 4) == 41.8:
                    hourly = {"temperature": 30.0, "rain": 0.0, "snow": 0.0, "wind": 48.0}
                elif round(lat, 4) == 42.0:
                    hourly = {"temperature": 28.0, "rain": 0.0, "snow": 2.5, "wind": 15.0}
                else:
                    hourly = {"temperature": 42.0, "rain": 0.30, "snow": 0.0, "wind": 15.0}
                series[key] = {
                    "2026-12-15T12:00:00Z": hourly,
                    "2026-12-15T13:00:00Z": hourly,
                }
            return series

        with (
            patch("api.views.geocode", side_effect=[[-87.6, 41.8], [-83.0, 42.3]]),
            patch("api.views.route_geometry", return_value=[r1, r2, r3]),
            patch("api.views.fetch_weather_series", side_effect=fake_weather),
        ):
            response = PlanRouteView.as_view()(self._post_route_request(load_weight=35000))

        self.assertEqual(response.status_code, 200)
        routes = response.data["routes"]
        self.assertTrue(routes[0]["hasNoTravel"])
        self.assertFalse(routes[0]["safe"])
        self.assertGreater(routes[1]["severeMiles"], 0)
        self.assertEqual(routes[2]["severeMiles"], 0)
        self.assertGreater(routes[2]["highMiles"], 0)
        self.assertEqual(response.data["recommendedRouteId"], "route-3")

    def test_all_no_travel_routes_yield_no_recommendation_via_api(self):
        r1 = self._mock_route(41.8, 1800)  # rain=1.10 -> No Travel
        r2 = self._mock_route(42.0, 2400)  # snow=3.5 -> No Travel
        r3 = self._mock_route(42.2, 3000)  # wind=56 -> No Travel

        def fake_weather(locations):
            series = {}
            for lon, lat, arrival in locations:
                key = (round(lon, 4), round(lat, 4), arrival.isoformat())
                if round(lat, 4) == 41.8:
                    hourly = {"temperature": 45.0, "rain": 1.10, "snow": 0.0, "wind": 10.0}
                elif round(lat, 4) == 42.0:
                    hourly = {"temperature": 25.0, "rain": 0.0, "snow": 3.5, "wind": 10.0}
                else:
                    hourly = {"temperature": 35.0, "rain": 0.0, "snow": 0.0, "wind": 56.0}
                series[key] = {
                    "2026-12-15T12:00:00Z": hourly,
                    "2026-12-15T13:00:00Z": hourly,
                }
            return series

        with (
            patch("api.views.geocode", side_effect=[[-87.6, 41.8], [-83.0, 42.3]]),
            patch("api.views.route_geometry", return_value=[r1, r2, r3]),
            patch("api.views.fetch_weather_series", side_effect=fake_weather),
        ):
            response = PlanRouteView.as_view()(self._post_route_request(load_weight=30000))

        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.data["recommendedRouteId"])
        for route in response.data["routes"]:
            self.assertTrue(route["hasNoTravel"])
            self.assertFalse(route["safe"])


class AuthAndTripsTests(TestCase):
    def test_route_and_trip_endpoints_require_authentication(self):
        route_resp = self.client.post("/api/routes/", {}, content_type="application/json", HTTP_HOST="localhost")
        trips_resp = self.client.get("/api/trips/", HTTP_HOST="localhost")
        me_resp = self.client.get("/api/auth/me/", HTTP_HOST="localhost")
        self.assertEqual(route_resp.status_code, 401)
        self.assertEqual(trips_resp.status_code, 401)
        self.assertEqual(me_resp.status_code, 401)

    def test_register_login_me_and_logout_flow(self):
        reg = self.client.post(
            "/api/auth/register/",
            {"username": "trucker01", "email": "trucker01@example.com", "password": "secret123", "name": "Sam"},
            content_type="application/json",
            HTTP_HOST="localhost",
        )
        self.assertEqual(reg.status_code, 201)
        token = reg.json()["token"]
        self.assertEqual(reg.json()["user"]["username"], "trucker01")
        self.assertEqual(reg.json()["user"]["name"], "Sam")

        me = self.client.get("/api/auth/me/", HTTP_AUTHORIZATION=f"Token {token}", HTTP_HOST="localhost")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()["user"]["username"], "trucker01")

        bad_login = self.client.post(
            "/api/auth/login/",
            {"username": "trucker01", "password": "wrong"},
            content_type="application/json",
            HTTP_HOST="localhost",
        )
        self.assertEqual(bad_login.status_code, 401)

        logout = self.client.post("/api/auth/logout/", HTTP_AUTHORIZATION=f"Token {token}", HTTP_HOST="localhost")
        self.assertEqual(logout.status_code, 200)

        after_logout = self.client.get("/api/auth/me/", HTTP_AUTHORIZATION=f"Token {token}", HTTP_HOST="localhost")
        self.assertEqual(after_logout.status_code, 401)

        email_login = self.client.post(
            "/api/auth/login/",
            {"username": "trucker01@example.com", "password": "secret123"},
            content_type="application/json",
            HTTP_HOST="localhost",
        )
        self.assertEqual(email_login.status_code, 200)
        self.assertIn("token", email_login.json())

    def test_saved_trips_are_scoped_to_authenticated_user(self):
        u1 = get_user_model().objects.create_user(username="u1", password="password123")
        u2 = get_user_model().objects.create_user(username="u2", password="password123")
        t1 = self.client.post(
            "/api/auth/login/",
            {"username": "u1", "password": "password123"},
            content_type="application/json",
            HTTP_HOST="localhost",
        ).json()["token"]
        t2 = self.client.post(
            "/api/auth/login/",
            {"username": "u2", "password": "password123"},
            content_type="application/json",
            HTTP_HOST="localhost",
        ).json()["token"]

        created = self.client.post(
            "/api/trips/",
            {
                "origin": "Chicago, IL",
                "destination": "Detroit, MI",
                "departure": "2026-12-18T12:00:00Z",
                "loadWeight": 35000,
                "intervalMiles": 25,
                "recommendedRouteId": "route-1",
                "recommendedRouteName": "Route Option 1",
                "distanceMiles": 281.0,
                "durationMinutes": 265.0,
                "safe": True,
            },
            content_type="application/json",
            HTTP_AUTHORIZATION=f"Token {t1}",
            HTTP_HOST="localhost",
        )
        self.assertEqual(created.status_code, 201)
        trip_id = created.json()["trip"]["id"]

        u2_list = self.client.get("/api/trips/", HTTP_AUTHORIZATION=f"Token {t2}", HTTP_HOST="localhost")
        self.assertEqual(u2_list.json()["trips"], [])
        u2_del = self.client.delete(f"/api/trips/{trip_id}/", HTTP_AUTHORIZATION=f"Token {t2}", HTTP_HOST="localhost")
        self.assertEqual(u2_del.status_code, 404)

        u1_list = self.client.get("/api/trips/", HTTP_AUTHORIZATION=f"Token {t1}", HTTP_HOST="localhost")
        self.assertEqual(len(u1_list.json()["trips"]), 1)
        u1_del = self.client.delete(f"/api/trips/{trip_id}/", HTTP_AUTHORIZATION=f"Token {t1}", HTTP_HOST="localhost")
        self.assertEqual(u1_del.status_code, 200)
