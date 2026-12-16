import math


RISK_SCORE = {"Low": 1, "Moderate": 2, "High": 3, "Severe": 4, "No Travel": 5}


def _finite(value):
    if isinstance(value, bool):
        return False
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return False


def risk_for_weather(wind_mph, rain_in_per_hour, snow_in_per_hour, load_weight):
    """Return the worst simultaneous hazard, or None when any input is unavailable."""
    values = (wind_mph, rain_in_per_hour, snow_in_per_hour, load_weight)
    if not all(_finite(value) for value in values):
        return None

    wind, rain, snow, load = map(float, values)
    if wind < 0 or rain < 0 or snow < 0 or load <= 0:
        return None

    if wind >= 55 or (45 <= wind < 55 and load > 30000):
        return "No Travel"

    levels = []
    if wind >= 45:
        levels.append("Severe")
    elif wind >= 35:
        levels.append("High")
    elif wind >= 25:
        levels.append("Moderate")
    else:
        levels.append("Low")

    if rain > 1:
        levels.append("No Travel")
    elif rain >= 0.5:
        levels.append("Severe")
    elif rain >= 0.25:
        levels.append("High")
    elif rain >= 0.1:
        levels.append("Moderate")
    else:
        levels.append("Low")

    if snow > 3:
        levels.append("No Travel")
    elif snow >= 2:
        levels.append("Severe")
    elif snow >= 1:
        levels.append("High")
    elif snow >= 0.5:
        levels.append("Moderate")
    else:
        levels.append("Low")

    if 35 <= wind < 45 and load > 40000:
        levels.append("Severe")

    return max(levels, key=RISK_SCORE.__getitem__)


def risk_score(risk):
    return RISK_SCORE.get(risk)


def summarize_route(checkpoints, total_miles):
    """Each checkpoint risk covers only its segment up to the next checkpoint."""
    totals = {
        "severeMiles": 0.0,
        "highMiles": 0.0,
        "noTravelMiles": 0.0,
        "unavailableMiles": 0.0,
        "lowMiles": 0.0,
        "moderateMiles": 0.0,
    }
    weighted_score = 0.0
    available_miles = 0.0

    for index, checkpoint in enumerate(checkpoints):
        start = checkpoint["distanceFromOriginMiles"]
        end = checkpoints[index + 1]["distanceFromOriginMiles"] if index + 1 < len(checkpoints) else total_miles
        miles = max(0.0, end - start)
        risk = checkpoint.get("risk")
        score = risk_score(risk)
        if score is None:
            totals["unavailableMiles"] += miles
        else:
            bucket = "noTravelMiles" if risk == "No Travel" else f"{risk.lower()}Miles"
            totals[bucket] += miles
            available_miles += miles
            weighted_score += score * miles

    complete = totals["unavailableMiles"] <= 1e-6 and bool(checkpoints) and all(
        risk_score(checkpoint.get("risk")) is not None for checkpoint in checkpoints
    )
    has_no_travel = any(checkpoint.get("risk") == "No Travel" for checkpoint in checkpoints)
    return {
        **{key: round(value, 1) for key, value in totals.items()},
        "averageRisk": round(weighted_score / available_miles, 3) if complete and available_miles else None,
        "weatherComplete": complete,
        "hasNoTravel": has_no_travel,
        "safe": complete and not has_no_travel,
    }


def recommend_route(routes):
    safe_routes = [route for route in routes if route["safe"]]
    if not safe_routes:
        return None
    return min(
        safe_routes,
        key=lambda route: (
            route["severeMiles"],
            route["highMiles"],
            route["averageRisk"],
            route["durationMinutes"],
        ),
    )["id"]
