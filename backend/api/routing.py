import hashlib
import logging
import math

import requests
from django.core.cache import cache

from .coordinates import validate_geojson_coordinate


logger = logging.getLogger(__name__)
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
PHOTON_URL = "https://photon.komoot.io/api/"
OPEN_METEO_GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
OSRM_URL = "https://router.project-osrm.org/route/v1/driving"
_REQUEST_HEADERS = {
    "User-Agent": "SpotterWeatherRouting/1.0 (route planning application)",
    "Accept": "application/json",
}


class MappingProviderError(requests.RequestException):
    """Raised when an external mapping provider fails or returns non-JSON content."""


def _parse_json_response(response, provider_name):
    """Parse a JSON response body or raise a provider error instead of raw JSONDecodeError."""
    try:
        return response.json()
    except (ValueError, requests.exceptions.JSONDecodeError) as exc:
        raise MappingProviderError(
            f"{provider_name} returned an unexpected non-JSON response."
        ) from exc


def _geocode_cache_key(value):
    digest = hashlib.sha256(value.strip().casefold().encode("utf-8")).hexdigest()
    return f"spotter:geocode:{digest}"


def _geocode_nominatim(value):
    response = requests.get(
        NOMINATIM_URL,
        params={"q": value, "format": "json", "limit": 1},
        headers=_REQUEST_HEADERS,
        timeout=(4, 12),
    )
    response.raise_for_status()
    items = _parse_json_response(response, "Nominatim")
    if not isinstance(items, list):
        raise MappingProviderError("Nominatim returned an unexpected response format.")
    if not items:
        return None
    try:
        return validate_geojson_coordinate([float(items[0]["lon"]), float(items[0]["lat"])])
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise MappingProviderError("Nominatim returned invalid coordinates.") from exc


def _geocode_photon(value):
    response = requests.get(
        PHOTON_URL,
        params={"q": value, "limit": 1},
        headers=_REQUEST_HEADERS,
        timeout=(4, 12),
    )
    response.raise_for_status()
    payload = _parse_json_response(response, "Photon")
    if not isinstance(payload, dict):
        raise MappingProviderError("Photon returned an unexpected response format.")
    features = payload.get("features") or []
    if not isinstance(features, list):
        raise MappingProviderError("Photon returned an unexpected features payload.")
    if not features:
        return None
    try:
        coords = features[0]["geometry"]["coordinates"]
        return validate_geojson_coordinate([float(coords[0]), float(coords[1])])
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise MappingProviderError("Photon returned invalid coordinates.") from exc


def _geocode_open_meteo(value):
    response = requests.get(
        OPEN_METEO_GEOCODE_URL,
        params={"name": value, "count": 1, "language": "en", "format": "json"},
        headers=_REQUEST_HEADERS,
        timeout=(4, 12),
    )
    response.raise_for_status()
    payload = _parse_json_response(response, "Open-Meteo Geocoding")
    if not isinstance(payload, dict):
        raise MappingProviderError("Open-Meteo Geocoding returned an unexpected response format.")
    results = payload.get("results") or []
    if not isinstance(results, list):
        raise MappingProviderError("Open-Meteo Geocoding returned an unexpected results payload.")
    if not results:
        return None
    try:
        return validate_geojson_coordinate(
            [float(results[0]["longitude"]), float(results[0]["latitude"])]
        )
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise MappingProviderError("Open-Meteo Geocoding returned invalid coordinates.") from exc


_GEOCODERS = (
    ("Nominatim", _geocode_nominatim),
    ("Photon", _geocode_photon),
    ("Open-Meteo Geocoding", _geocode_open_meteo),
)


def geocode(value):
    """Resolve a place string to validated [longitude, latitude] coordinates with fallbacks."""
    cache_key = _geocode_cache_key(value)
    cached = cache.get(cache_key)
    if cached:
        return list(cached)

    any_valid_empty = False
    last_provider_error = None
    for provider_name, provider_fn in _GEOCODERS:
        try:
            coordinates = provider_fn(value)
        except (requests.RequestException, MappingProviderError) as exc:
            logger.warning("%s geocoding failed for %r: %s", provider_name, value, exc)
            last_provider_error = exc
            continue
        if coordinates is not None:
            cache.set(cache_key, coordinates, 3600)
            return list(coordinates)
        any_valid_empty = True

    if any_valid_empty:
        raise ValueError(f"Could not locate “{value}”. Check the place name and try again.")
    raise MappingProviderError(
        "A mapping provider is temporarily unavailable. Please try again."
    ) from last_provider_error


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
                headers=_REQUEST_HEADERS,
                timeout=(4, 20),
            )
            response.raise_for_status()
            payload = _parse_json_response(response, "OSRM")
            if not isinstance(payload, dict):
                raise MappingProviderError("OSRM returned an unexpected response format.")
        except (requests.RequestException, ValueError) as exc:
            last_request_error = (
                exc
                if isinstance(exc, requests.RequestException)
                else MappingProviderError("The routing service returned an invalid response.")
            )
            if index == 0 and not routes:
                logger.warning("Primary OSRM route request failed: %s", exc)
            else:
                logger.warning("Alternative OSRM waypoint request %s failed: %s", index, exc)
            continue
        for route in payload.get("routes") or []:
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
