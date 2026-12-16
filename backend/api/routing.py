import hashlib
import logging
import math

import requests
from django.core.cache import cache

from .coordinates import validate_geojson_coordinate


logger = logging.getLogger(__name__)
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
OSRM_URL = "https://router.project-osrm.org/route/v1/driving"


def _geocode_cache_key(value):
    digest = hashlib.sha256(value.strip().casefold().encode("utf-8")).hexdigest()
    return f"spotter:geocode:{digest}"


def geocode(value):
    cache_key = _geocode_cache_key(value)
    cached = cache.get(cache_key)
    if cached:
        return list(cached)
    response = requests.get(
        NOMINATIM_URL,
        params={"q": value, "format": "json", "limit": 1},
        headers={"User-Agent": "SpotterWeatherRouting/1.0 (route planning application)"},
        timeout=(4, 12),
    )
    response.raise_for_status()
    items = response.json()
    if not items:
        raise ValueError(f"Could not locate “{value}”. Check the place name and try again.")
    try:
        coordinates = validate_geojson_coordinate(
            [float(items[0]["lon"]), float(items[0]["lat"])]
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("The geocoding service returned invalid coordinates.") from exc
    cache.set(cache_key, coordinates, 3600)
    return list(coordinates)


def _route_fingerprint(route):
    coordinates = route.get("geometry", {}).get("coordinates", [])
    if not isinstance(coordinates, list) or len(coordinates) < 2:
        return ()
    try:
        coordinates = [validate_geojson_coordinate(point) for point in coordinates]
    except ValueError:
        logger.warning("OSRM returned a route with invalid GeoJSON coordinates")
        return ()
    indexes = {0, len(coordinates) // 4, len(coordinates) // 2, 3 * len(coordinates) // 4, len(coordinates) - 1}
    return tuple(
        (round(coordinates[index][0], 3), round(coordinates[index][1], 3))
        for index in sorted(indexes)
    )


def _clamp_waypoint(longitude, latitude):
    wrapped_lon = ((longitude + 180.0) % 360.0) - 180.0
    clamped_lat = max(-85.0, min(85.0, latitude))
    return [round(wrapped_lon, 5), round(clamped_lat, 5)]


def route_geometry(origin, destination):
    midpoint_lon = (origin[0] + destination[0]) / 2
    midpoint_lat = (origin[1] + destination[1]) / 2
    dlon = destination[0] - origin[0]
    dlat = destination[1] - origin[1]
    span = math.hypot(dlon, dlat)
    perp_lon, perp_lat = (-dlat / span, dlon / span) if span > 0 else (0.0, 1.0)
    offset = min(0.9, max(0.2, span * 0.2))
    waypoint_sets = [
        [origin, destination],
        [origin, _clamp_waypoint(midpoint_lon + perp_lon * offset, midpoint_lat + perp_lat * offset), destination],
        [origin, _clamp_waypoint(midpoint_lon - perp_lon * offset, midpoint_lat - perp_lat * offset), destination],
        [origin, _clamp_waypoint(midpoint_lon + perp_lon * offset * 2.0, midpoint_lat + perp_lat * offset * 2.0), destination],
        [origin, _clamp_waypoint(midpoint_lon - perp_lon * offset * 2.0, midpoint_lat - perp_lat * offset * 2.0), destination],
    ]
    routes = []
    seen = set()
    last_request_error = None

    for index, waypoints in enumerate(waypoint_sets):
        coordinates = ";".join(f"{point[0]},{point[1]}" for point in waypoints)
        try:
            response = requests.get(
                f"{OSRM_URL}/{coordinates}",
                params={
                    "alternatives": "3",
                    "steps": "false",
                    "geometries": "geojson",
                    "overview": "full",
                },
                timeout=(4, 20),
            )
            response.raise_for_status()
            payload = response.json()
        except (requests.RequestException, ValueError) as exc:
            last_request_error = exc
            if index == 0 and not routes:
                logger.warning("Primary OSRM route request failed: %s", exc)
            else:
                logger.warning("Alternative OSRM waypoint request %s failed: %s", index, exc)
            continue
        for route in payload.get("routes", []):
            fingerprint = _route_fingerprint(route)
            if fingerprint and fingerprint not in seen:
                routes.append(route)
                seen.add(fingerprint)
            if len(routes) == 3:
                return routes

    if not routes:
        if last_request_error is not None:
            raise last_request_error
        logger.error("OSRM returned no driving routes")
        raise ValueError("The routing service did not return a drivable route.")
    if len(routes) < 3:
        logger.warning("OSRM returned only %s distinct route alternatives", len(routes))
    return routes
