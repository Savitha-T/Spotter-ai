import logging
import math
import os
from datetime import datetime, timedelta, timezone

import requests
from django.core.cache import cache

from .risk import risk_for_weather, risk_score


logger = logging.getLogger(__name__)
OPEN_METEO_URL = os.getenv("OPEN_METEO_URL", "https://api.open-meteo.com/v1/forecast")
WEATHER_FIELDS = ("temperature_2m", "rain", "snowfall", "wind_speed_10m")
FORECAST_HOURS = 48
BATCH_SIZE = 20


def _convert(value, unit, field):
    if value is None:
        return None
    number = float(value)
    normalized_unit = unit.strip().casefold().replace(" ", "")
    if field == "wind":
        if normalized_unit in ("km/h", "kmh-1", "kph"):
            return number / 1.609344
        if normalized_unit in ("m/s", "ms-1"):
            return number * 3.6 / 1.609344
    elif field in ("rain", "snow"):
        if normalized_unit in ("mm", "mm/h"):
            return number / 25.4
        if normalized_unit in ("cm", "cm/h"):
            return number / 2.54
    return number


def parse_hourly_weather(payload):
    """Parse Open-Meteo hourly arrays into an exact-UTC timestamp map."""
    hourly = payload.get("hourly") or {}
    units = payload.get("hourly_units") or {}
    times = hourly.get("time") or []
    data = {}
    fields = {
        "temperature": ("temperature_2m", "temperature_2m"),
        "rain": ("rain", "rain"),
        "snow": ("snowfall", "snowfall"),
        "wind": ("wind_speed_10m", "wind_speed_10m"),
    }
    for index, raw_time in enumerate(times):
        try:
            timestamp = datetime.fromisoformat(raw_time.replace("Z", "+00:00"))
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=timezone.utc)
            timestamp = timestamp.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
            key = timestamp.isoformat().replace("+00:00", "Z")
        except (TypeError, ValueError):
            logger.warning("Open-Meteo returned an invalid hourly timestamp: %r", raw_time)
            continue

        values = {}
        for output_field, (api_field, unit_field) in fields.items():
            array = hourly.get(api_field) or []
            raw_value = array[index] if index < len(array) else None
            try:
                values[output_field] = _convert(raw_value, units.get(unit_field, ""), output_field)
            except (TypeError, ValueError):
                values[output_field] = None
        if all(value is not None and math.isfinite(value) for value in values.values()):
            data[key] = values
    return data


def _record_key(longitude, latitude, date):
    return f"open-meteo:{longitude:.4f}:{latitude:.4f}:{date.isoformat()}"


def _fetch_weather_batch(records, date):
    end_date = date + timedelta(days=2)
    params = {
        "latitude": ",".join(f"{record[1]:.4f}" for record in records),
        "longitude": ",".join(f"{record[0]:.4f}" for record in records),
        "hourly": ",".join(WEATHER_FIELDS),
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "snowfall_unit": "inch",
        "timezone": "UTC",
        "start_date": date.isoformat(),
        "end_date": end_date.isoformat(),
    }
    response = requests.get(OPEN_METEO_URL, params=params, timeout=(4, 20))
    response.raise_for_status()
    body = response.json()
    payloads = body if isinstance(body, list) else [body]
    if len(payloads) != len(records):
        raise ValueError("Weather provider returned a different number of locations than requested.")
    for record, payload in zip(records, payloads):
        series = parse_hourly_weather(payload)
        cache.set(_record_key(*record, date), series, 900)
    return True


def fetch_weather_series(locations):
    """Fetch/cache unique coordinate-day forecasts; unavailable records remain empty."""
    requested = {}
    for longitude, latitude, arrival in locations:
        base_hour = arrival.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
        day = base_hour.date()
        coordinate = (round(longitude, 4), round(latitude, 4))
        key = (coordinate[0], coordinate[1], day)
        requested.setdefault(key, base_hour)

    series_by_key = {}
    missing_by_day = {}
    for longitude, latitude, day in requested:
        key = (longitude, latitude, day)
        cache_key = _record_key(longitude, latitude, day)
        cached_series = cache.get(cache_key)
        if cached_series is not None:
            series_by_key[key] = cached_series
        else:
            missing_by_day.setdefault(day, []).append((longitude, latitude))

    for day, records in missing_by_day.items():
        for offset in range(0, len(records), BATCH_SIZE):
            batch = records[offset:offset + BATCH_SIZE]
            try:
                _fetch_weather_batch(batch, day)
            except (requests.RequestException, ValueError) as exc:
                logger.warning("Open-Meteo request failed for %s locations on %s: %s", len(batch), day, exc)
                for longitude, latitude in batch:
                    cache.set(_record_key(longitude, latitude, day), {}, 300)
            for longitude, latitude in batch:
                cache_key = _record_key(longitude, latitude, day)
                series_by_key[(longitude, latitude, day)] = cache.get(cache_key, {})

    return {
        key: series_by_key.get((round(lon, 4), round(lat, 4), arrival.astimezone(timezone.utc).date()), {})
        for lon, lat, arrival in locations
        for key in [(round(lon, 4), round(lat, 4), arrival.isoformat())]
    }


def checkpoint_forecast(series, arrival, load_weight):
    base_hour = arrival.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    forecast = []
    for offset in range(FORECAST_HOURS + 1):
        timestamp = base_hour + timedelta(hours=offset)
        timestamp_string = timestamp.isoformat().replace("+00:00", "Z")
        weather = series.get(timestamp_string)
        risk = risk_for_weather(
            weather.get("wind"), weather.get("rain"), weather.get("snow"), load_weight
        ) if weather else None
        forecast.append({
            "offsetHours": offset,
            "timestamp": timestamp_string,
            "weather": weather,
            "risk": risk or "Unavailable",
            "riskScore": risk_score(risk),
        })
    return forecast
