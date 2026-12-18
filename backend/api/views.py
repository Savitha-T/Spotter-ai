from collections.abc import Mapping
import logging
import math
from datetime import datetime, timedelta, timezone

import requests
from django.contrib.auth import authenticate, get_user_model
from rest_framework.authtoken.models import Token
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .coordinates import validate_geojson_coordinate
from .models import SavedTrip
from .risk import recommend_route, summarize_route
from .routing import geocode, route_geometry
from .weather import checkpoint_forecast, fetch_weather_series


logger = logging.getLogger(__name__)
User = get_user_model()
VALID_INTERVALS = {10, 25, 50}
EARTH_RADIUS_MILES = 3958.7613


def _serialize_user(user):
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "name": user.get_full_name() or user.username,
    }


def haversine_miles(a, b):
    a = validate_geojson_coordinate(a)
    b = validate_geojson_coordinate(b)
    if a == b or (abs(a[1]) == 90.0 and a[1] == b[1]):
        return 0.0
    lat1, lon1 = math.radians(a[1]), math.radians(a[0])
    lat2, lon2 = math.radians(b[1]), math.radians(b[0])
    dlat, dlon = lat2 - lat1, lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    h = min(1.0, max(0.0, h))
    return EARTH_RADIUS_MILES * 2 * math.atan2(math.sqrt(h), math.sqrt(1.0 - h))


def cumulative_distances(coordinates):
    if not isinstance(coordinates, (list, tuple)) or not coordinates:
        raise ValueError("Route geometry must contain at least one coordinate.")
    coordinates = [validate_geojson_coordinate(point) for point in coordinates]
    total = 0.0
    result = [0.0]
    for start, end in zip(coordinates, coordinates[1:]):
        total += haversine_miles(start, end)
        if not math.isfinite(total) or total < result[-1]:
            raise ValueError("Route geometry produced an invalid cumulative distance.")
        result.append(total)
    return result


def point_at_distance(coordinates, distances, target):
    if target <= 0 or len(coordinates) == 1:
        return [*coordinates[0], 0.0]
    if target >= distances[-1]:
        return [*coordinates[-1], distances[-1]]
    for index in range(1, len(distances)):
        if distances[index] >= target:
            length = distances[index] - distances[index - 1]
            fraction = (target - distances[index - 1]) / length if length else 0
            start, end = coordinates[index - 1], coordinates[index]
            longitude = start[0] + (end[0] - start[0]) * fraction
            latitude = start[1] + (end[1] - start[1]) * fraction
            return [longitude, latitude, target]
    return [*coordinates[-1], distances[-1]]


def sample_route(coordinates, interval_miles):
    """Sample from origin at the chosen spacing and always include the destination."""
    distances = cumulative_distances(coordinates)
    total_miles = distances[-1]
    if total_miles <= 0:
        return [point_at_distance(coordinates, distances, 0)]
    targets = [float(distance) for distance in range(0, math.floor(total_miles) + 1, interval_miles)]
    if not targets or targets[-1] < total_miles:
        targets.append(total_miles)
    return [point_at_distance(coordinates, distances, target) for target in targets]


def estimate_arrival(departure, duration_seconds, distance_miles, total_miles):
    progress = min(1.0, max(0.0, distance_miles / total_miles)) if total_miles else 0.0
    return departure + timedelta(seconds=duration_seconds * progress)


def _read_request(data):
    if not isinstance(data, Mapping):
        raise ValueError("Request body must be a JSON object.")
    origin = data.get("origin")
    destination = data.get("destination")
    if not isinstance(origin, str) or not origin.strip() or len(origin) > 250:
        raise ValueError("Enter a valid origin (maximum 250 characters).")
    if not isinstance(destination, str) or not destination.strip() or len(destination) > 250:
        raise ValueError("Enter a valid destination (maximum 250 characters).")
    if origin.strip().casefold() == destination.strip().casefold():
        raise ValueError("Origin and destination must be different.")

    raw_weight = data.get("loadWeight")
    if isinstance(raw_weight, bool):
        raise ValueError("Load weight must be a positive number of pounds.")
    try:
        load_weight = float(raw_weight)
    except (TypeError, ValueError):
        raise ValueError("Load weight must be a positive number of pounds.") from None
    if not math.isfinite(load_weight) or load_weight <= 0:
        raise ValueError("Load weight must be a positive number of pounds.")

    raw_interval = data.get("intervalMiles", 25)
    if isinstance(raw_interval, bool):
        raise ValueError("Sampling interval must be 10, 25, or 50 miles.")
    try:
        interval = int(raw_interval)
    except (TypeError, ValueError):
        raise ValueError("Sampling interval must be 10, 25, or 50 miles.") from None
    if interval not in VALID_INTERVALS:
        raise ValueError("Sampling interval must be 10, 25, or 50 miles.")

    departure_value = data.get("departure")
    if not isinstance(departure_value, str):
        raise ValueError("Enter a valid departure date and time.")
    try:
        departure = datetime.fromisoformat(departure_value.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("Enter a valid departure date and time.") from None
    if departure.tzinfo is None:
        raise ValueError("Departure must include a timezone.")
    return origin.strip(), destination.strip(), departure.astimezone(timezone.utc), load_weight, interval


class HealthCheckView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        return Response({"status": "ok"})


class RegisterView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        if not isinstance(request.data, Mapping):
            return Response({"error": "Request body must be a JSON object."}, status=400)
        username = str(request.data.get("username") or "").strip()
        password = request.data.get("password")
        email = str(request.data.get("email") or "").strip()
        name = str(request.data.get("name") or "").strip()

        if len(username) < 3 or len(username) > 150 or " " in username:
            return Response(
                {"error": "Username must be 3–150 characters with no spaces."},
                status=400,
            )
        if not isinstance(password, str) or len(password) < 6:
            return Response(
                {"error": "Password must be at least 6 characters long."},
                status=400,
            )
        if User.objects.filter(username__iexact=username).exists():
            return Response({"error": "That username is already registered."}, status=400)
        if email and User.objects.filter(email__iexact=email).exists():
            return Response({"error": "That email is already registered."}, status=400)

        user = User.objects.create_user(
            username=username,
            email=email,
            password=password,
            first_name=name[:150],
        )
        token, _ = Token.objects.get_or_create(user=user)
        return Response({"token": token.key, "user": _serialize_user(user)}, status=201)


class LoginView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        if not isinstance(request.data, Mapping):
            return Response({"error": "Request body must be a JSON object."}, status=400)
        identifier = str(request.data.get("username") or "").strip()
        password = request.data.get("password")
        if not identifier or not isinstance(password, str) or not password:
            return Response({"error": "Enter your username and password."}, status=400)

        username = identifier
        if "@" in identifier:
            matched = User.objects.filter(email__iexact=identifier).first()
            if matched:
                username = matched.username

        user = authenticate(username=username, password=password)
        if user is None:
            return Response({"error": "Invalid username or password."}, status=401)

        token, _ = Token.objects.get_or_create(user=user)
        return Response({"token": token.key, "user": _serialize_user(user)})


class LogoutView(APIView):
    def post(self, request):
        Token.objects.filter(user=request.user).delete()
        return Response({"status": "logged out"})


class CurrentUserView(APIView):
    def get(self, request):
        return Response({"user": _serialize_user(request.user)})


class SavedTripListCreateView(APIView):
    def get(self, request):
        trips = SavedTrip.objects.filter(user=request.user)[:25]
        return Response({"trips": [trip.to_dict() for trip in trips]})

    def post(self, request):
        try:
            origin, destination, departure, load_weight, interval = _read_request(request.data)
        except ValueError as exc:
            return Response({"error": str(exc)}, status=400)

        rec_id = request.data.get("recommendedRouteId")
        rec_name = str(request.data.get("recommendedRouteName") or "")[:64]
        distance = request.data.get("distanceMiles")
        duration = request.data.get("durationMinutes")
        try:
            distance_val = float(distance) if distance is not None else None
            duration_val = float(duration) if duration is not None else None
        except (TypeError, ValueError):
            return Response({"error": "Invalid route summary metrics."}, status=400)

        trip = SavedTrip.objects.create(
            user=request.user,
            origin=origin,
            destination=destination,
            departure=departure,
            load_weight=load_weight,
            interval_miles=interval,
            recommended_route_id=str(rec_id)[:32] if rec_id else None,
            recommended_route_name=rec_name,
            distance_miles=distance_val,
            duration_minutes=duration_val,
            safe=bool(request.data.get("safe", False)),
        )
        return Response({"trip": trip.to_dict()}, status=201)


class SavedTripDetailView(APIView):
    def delete(self, request, trip_id):
        deleted, _ = SavedTrip.objects.filter(id=trip_id, user=request.user).delete()
        if not deleted:
            return Response({"error": "Saved trip not found."}, status=404)
        return Response({"deleted": True})


class PlanRouteView(APIView):
    def post(self, request):
        try:
            origin_text, destination_text, departure, load_weight, interval = _read_request(request.data)
        except ValueError as exc:
            return Response({"error": str(exc)}, status=400)

        try:
            origin = geocode(origin_text)
            destination = geocode(destination_text)
        except ValueError as exc:
            return Response({"error": str(exc)}, status=400)
        except requests.RequestException as exc:
            logger.exception("Geocoding provider request failed")
            return Response(
                {"error": "A mapping provider is temporarily unavailable. Please try again."},
                status=502,
            )
        try:
            routes = route_geometry(origin, destination)
        except ValueError as exc:
            logger.exception("Routing provider returned invalid route data")
            return Response({"error": str(exc)}, status=502)
        except requests.RequestException as exc:
            logger.exception("Routing provider request failed")
            return Response(
                {"error": "A mapping provider is temporarily unavailable. Please try again."},
                status=502,
            )

        if len(routes) != 3:
            logger.warning("Expected three distinct routes, received %s", len(routes))
            return Response(
                {"error": f"The routing provider returned {len(routes)} distinct routes; three are required. Try a different origin or destination."},
                status=502,
            )

        route_inputs = []
        weather_locations = []
        for route in routes:
            try:
                coordinates = route.get("geometry", {}).get("coordinates", [])
                if len(coordinates) < 2:
                    raise ValueError("Route geometry must contain at least two coordinates.")
                distances = cumulative_distances(coordinates)
            except (AttributeError, TypeError, ValueError):
                logger.exception("Routing provider returned invalid coordinate geometry")
                return Response({"error": "The routing provider returned invalid route coordinates."}, status=502)
            total_miles = distances[-1]
            if total_miles <= 0:
                return Response({"error": "The routing provider returned a zero-length route."}, status=502)
            duration_seconds = float(route.get("duration", 0))
            if not math.isfinite(duration_seconds) or duration_seconds <= 0:
                return Response({"error": "The routing provider returned an invalid travel duration."}, status=502)

            points = sample_route(coordinates, interval)
            arrivals = [
                estimate_arrival(departure, duration_seconds, point[2], total_miles)
                for point in points
            ]
            route_inputs.append((route, points, arrivals, total_miles, duration_seconds))
            weather_locations.extend(
                (point[0], point[1], arrival)
                for point, arrival in zip(points, arrivals)
            )

        try:
            weather_series = fetch_weather_series(weather_locations)
        except (ValueError, TypeError, KeyError) as exc:
            logger.exception("Weather series calculation failed")
            return Response({"error": "Weather data could not be processed. Please retry the route search."}, status=502)

        output = []
        for index, (route, points, arrivals, total_miles, duration_seconds) in enumerate(route_inputs):
            checkpoints = []
            for checkpoint_index, (point, arrival) in enumerate(zip(points, arrivals)):
                series_key = (round(point[0], 4), round(point[1], 4), arrival.isoformat())
                forecast = checkpoint_forecast(
                    weather_series.get(series_key, {}),
                    arrival,
                    load_weight,
                )
                current = forecast[0]
                checkpoints.append({
                    "number": checkpoint_index + 1,
                    "longitude": point[0],
                    "latitude": point[1],
                    "distanceFromOriginMiles": round(point[2], 2),
                    "mile": round(point[2], 1),
                    "eta": arrival.isoformat().replace("+00:00", "Z"),
                    "weather": current["weather"],
                    "risk": current["risk"] if current["weather"] is not None and current["riskScore"] is not None else None,
                    "riskScore": current["riskScore"],
                    "forecast": forecast,
                })

            summary = summarize_route(checkpoints, total_miles)
            output.append({
                "id": f"route-{index + 1}",
                "name": f"Route Option {index + 1}",
                "coordinates": route["geometry"]["coordinates"],
                "distanceMiles": round(total_miles, 1),
                "durationMinutes": round(duration_seconds / 60, 1),
                "departure": departure.isoformat().replace("+00:00", "Z"),
                "eta": estimate_arrival(departure, duration_seconds, total_miles, total_miles).isoformat().replace("+00:00", "Z"),
                "checkpoints": checkpoints,
                "checkpointCount": len(checkpoints),
                **summary,
            })

        recommended_id = recommend_route(output)
        return Response({
            "recommendedRouteId": recommended_id,
            "routes": output,
            "weatherProvider": "Open-Meteo",
            "weatherHazardCombination": "The highest risk level among wind, rain, and snow applies; load rules can raise wind risk.",
        })
