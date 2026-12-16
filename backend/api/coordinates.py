import math
from numbers import Real


def validate_geojson_coordinate(coordinate):
    """Validate an OSRM/GeoJSON [longitude, latitude] coordinate."""
    if not isinstance(coordinate, (list, tuple)) or len(coordinate) != 2:
        raise ValueError("Route coordinates must be [longitude, latitude] pairs.")

    longitude, latitude = coordinate
    if (
        isinstance(longitude, bool)
        or isinstance(latitude, bool)
        or not isinstance(longitude, Real)
        or not isinstance(latitude, Real)
    ):
        raise ValueError("Route longitude and latitude must be numeric.")

    longitude, latitude = float(longitude), float(latitude)
    if not math.isfinite(longitude) or not math.isfinite(latitude):
        raise ValueError("Route longitude and latitude must be finite.")
    if not -180 <= longitude <= 180:
        raise ValueError("Route longitude must be between -180 and 180 degrees.")
    if not -90 <= latitude <= 90:
        raise ValueError("Route latitude must be between -90 and 90 degrees.")
    return longitude, latitude
