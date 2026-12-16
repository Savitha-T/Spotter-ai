# SPOTTER AI – Weather-Aware Truck Routing

A full-stack logistics and weather-intelligence application built with **React, TypeScript, Leaflet, Django, and Django REST Framework**.

SPOTTER AI helps dispatchers and drivers choose safer routes by comparing three driving alternatives, sampling hourly weather forecasts along each route at checkpoint ETAs, enforcing truck load-weight wind restrictions, and recommending the safest complete route.

---

## Key Features

### 1. Three-Route Corridor Comparison
- Geocodes origin and destination place names via **OpenStreetMap Nominatim** (with 1-hour response caching).
- Generates three distinct driving route alternatives via **OSRM**, using perpendicular detour waypoints when direct routing returns fewer than three alternatives.
- Compares travel duration, distance, Severe/High/No Travel exposure miles, distance-weighted average risk, and proportional risk-bar breakdowns across all three options.

### 2. Distance-Based Checkpoint Sampling & ETA Projection
- Samples checkpoints along each route geometry at **10, 25, or 50-mile** intervals from origin through destination using Haversine distance calculations on GeoJSON `[longitude, latitude]` coordinates.
- Estimates each checkpoint's arrival time proportionally along the route's total duration.

### 3. 48-Hour Hourly Weather Forecast Sampling
- Batches unique coordinate-day queries (up to 20 locations per request) to **Open-Meteo** and caches successful forecasts for 15 minutes.
- Extracts hourly `temperature_2m`, `rain`, `snowfall`, and `wind_speed_10m` normalized to `°F`, `in/hr`, and `mph` in UTC.
- Returns up to **49 hourly forecast points** (`+0h` to `+48h`) from each checkpoint's arrival hour when forecast data is available.
- Treats missing, `NaN`, infinite, or negative weather readings as `Unavailable` (never defaulting missing data to `Low` risk).

### 4. Multi-Hazard & Load-Weight Risk Engine
- Evaluates **wind speed (mph)**, **rainfall (in/hr)**, and **snowfall (in/hr)** into five risk levels: `Low`, `Moderate`, `High`, `Severe`, and `No Travel`.
- Applies the **highest risk** among simultaneous hazards and enforces stricter wind overrides based on truck **load weight (lb)**.

### 5. Safety-First Route Recommendation
- Excludes any route containing a `No Travel` checkpoint or incomplete/unavailable weather data (`safe = weatherComplete && !hasNoTravel`).
- Computes distance-weighted `averageRisk` and `severeMiles` / `highMiles` / `moderateMiles` / `lowMiles` / `noTravelMiles` / `unavailableMiles` segment totals.
- Ranks safe routes strictly by safety first, then duration.

### 6. Interactive Leaflet Map, Heatmap & Forecast Timeline
- Renders all three color-coded route polylines, risk-colored corridor segments, and checkpoint markers (`Low`, `Moderate`, `High`, `Severe`, `No Travel`, and `Unavailable`).
- Overlays a dynamic `leaflet.heat` risk heatmap across the selected route (or all routes).
- Provides a **`0–48h` forecast slider** (with `0h`, `12h`, `24h`, `36h`, and `48h` quick-jump ticks) that updates map markers, corridor segments, heatmap intensity, route-weather averages, and the active checkpoint inspector.
- Includes a responsive checkpoint details card displaying coordinates, forecast ETA, wind, rain, snow, risk badge, load-weight warnings, and distinct `Unavailable` weather notices.

---

## Technology Stack

| Layer | Technologies & Verified Versions |
| --- | --- |
| **Frontend** | React `18.3.1`, React DOM `18.3.1`, TypeScript `5.7.3`, Vite `6.0.7` |
| **Mapping & Visualization** | Leaflet `1.9.4`, React Leaflet `4.2.1`, `leaflet.heat` `0.2.0` |
| **Frontend Testing** | Vitest `5.1.2`, `@testing-library/react` `16.3.3`, `jsdom` `29.1.1` |
| **Backend** | Python `3.12+` (verified `3.12.8`), Django `>=5.1,<5.2` (verified `5.1.15`) |
| **API & HTTP** | Django REST Framework `>=3.15,<3.16` (`3.15.2`), `django-cors-headers` `>=4.6,<5` (`4.9.0`), `requests` `>=2.32,<3` (`2.34.2`) |
| **External Providers** | OpenStreetMap Nominatim (geocoding), OSRM (driving routes), Open-Meteo (hourly weather) |

---

## Project Structure

```text
spotter-ai/
├── backend/
│   ├── api/
│   │   ├── apps.py          # Django app configuration
│   │   ├── coordinates.py   # GeoJSON [longitude, latitude] validation
│   │   ├── risk.py          # Hazard thresholds, load rules, route summary & recommendation
│   │   ├── routing.py       # Cached Nominatim geocoding & 3-route OSRM lookup
│   │   ├── tests.py         # 38 backend unit, boundary, and API tests
│   │   ├── views.py         # Haversine distance, sampling & POST /api/routes/ view
│   │   └── weather.py       # Open-Meteo batch fetching, unit conversion & 48h forecast
│   ├── spotter/
│   │   ├── settings.py      # Django & DRF settings, environment configuration
│   │   ├── urls.py          # URL routing (/api/routes/, /admin/)
│   │   └── wsgi.py          # WSGI entry point
│   ├── manage.py
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── App.tsx          # Dashboard layout, form, route cards, Leaflet map & HUD
│   │   ├── App.test.tsx     # Frontend component, risk-state & slider tests
│   │   ├── leaflet-setup.ts # Exposes window.L for leaflet.heat ESM compatibility
│   │   ├── main.tsx         # React entry point
│   │   ├── styles.css       # Design tokens, map HUD & responsive breakpoints
│   │   ├── types.ts         # Shared TypeScript API & UI interfaces
│   │   ├── vite-env.d.ts    # Vite & react-leaflet CircleMarker prop augmentation
│   │   ├── weather.ts       # Forecast offset lookup, formatting & load warning helpers
│   │   └── weather.test.ts  # Forecast helper & load-warning unit tests
│   ├── index.html
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json
│   └── vite.config.ts       # Vite dev server proxy (/api -> http://localhost:8000) & Vitest config
├── .gitignore
└── README.md
```

---

## Weather & Load-Weight Risk Rules

Each checkpoint evaluates wind speed, rainfall rate, and snowfall rate. **The highest risk level among simultaneous hazards determines the checkpoint risk.** Missing, `NaN`, infinite, or negative readings are treated as `Unavailable` (never `Low`).

### Base Hazard Thresholds

| Risk Level | Score | Wind (`mph`) | Rainfall (`in/hr`) | Snowfall (`in/hr`) |
| --- | :---: | --- | --- | --- |
| **Low** | `1` | `< 25` | `< 0.10` | `< 0.5` |
| **Moderate** | `2` | `25 – 34.99` | `0.10 – 0.2499` | `0.5 – 0.9999` |
| **High** | `3` | `35 – 44.99` | `0.25 – 0.4999` | `1.0 – 1.9999` |
| **Severe** | `4` | `45 – 54.99` | `0.50 – 1.00` | `2.0 – 3.0` |
| **No Travel** | `5` | `>= 55` | `> 1.00` | `> 3.0` |

### Truck Load-Weight Wind Overrides

| Condition | Resulting Risk |
| --- | --- |
| Wind `35 – 44.99 mph` **and** `loadWeight > 40,000 lb` | Elevated from **High** to **Severe** |
| Wind `45 – 54.99 mph` **and** `loadWeight > 30,000 lb` | Elevated from **Severe** to **No Travel** |
| Wind `>= 55 mph` **with any positive load (`> 0 lb`)** | **No Travel** |

### Route Safety & Recommendation Priority

1. Each checkpoint covers the segment distance up to the next checkpoint.
2. A route is marked **safe** (`safe: true`) only when `weatherComplete` is `true` (all checkpoints have valid weather) **and** `hasNoTravel` is `false`.
3. `averageRisk` is the distance-weighted average of checkpoint risk scores (`1.0`–`5.0`), or `null` if weather is incomplete.
4. Safe routes are ranked by `recommend_route` in the following priority order:
   1. Lowest `severeMiles`
   2. Lowest `highMiles`
   3. Lowest `averageRisk`
   4. Shortest `durationMinutes`
5. If no route is safe, `recommendedRouteId` is `null`.

---

## Getting Started (Local Setup)

Run the Django backend and Vite frontend in two separate terminals from the repository root.

### Prerequisites

- **Python** `3.12+`
- **Node.js** `18+` and **npm** (verified with Node `v22.15.0`, npm `10.9.2`)

```bash
python --version
node --version
npm --version
```

### 1. Backend Setup (Django)

**Windows (PowerShell):**

```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
python backend\manage.py migrate
python backend\manage.py runserver
```

**macOS / Linux:**

```bash
python3 -m venv venv
source venv/bin/activate
pip install -r backend/requirements.txt
python backend/manage.py migrate
python backend/manage.py runserver
```

> **Note:** `migrate` initializes the local SQLite database (`backend/db.sqlite3`) for Django's built-in admin, auth, and session apps. Route calculation and geocoding/weather caching use Django's in-memory cache (`LocMemCache`) without persisting user trips.

The backend API listens at `http://127.0.0.1:8000`.

### 2. Frontend Setup (React + Vite)

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. Vite proxies `/api/*` requests to `http://localhost:8000` (configured in `frontend/vite.config.ts`).

---

## Environment Variables

Default public providers require no API keys. For production or custom deployments, configure:

| Variable | Side | Default | Description |
| --- | --- | --- | --- |
| `DJANGO_SECRET_KEY` | Backend | `"development-only-secret-key"` | Django cryptographic secret key |
| `DJANGO_DEBUG` | Backend | `"1"` | `"1"` for debug mode, `"0"` for production |
| `OPEN_METEO_URL` | Backend | `"https://api.open-meteo.com/v1/forecast"` | Custom or self-hosted Open-Meteo forecast endpoint |
| `VITE_API_BASE_URL` | Frontend | `""` (uses Vite `/api` proxy) | Backend origin URL when frontend and backend are hosted separately |

**Production notes:** Set a strong `DJANGO_SECRET_KEY`, set `DJANGO_DEBUG=0`, restrict `ALLOWED_HOSTS` and `CORS_ALLOW_ALL_ORIGINS` in `backend/spotter/settings.py`, and use usage-compliant hosted routing/weather providers.

### Public API Limitations
- Public **Nominatim**, **OSRM**, and **Open-Meteo** endpoints enforce rate limits and usage policies.
- If Open-Meteo returns an error or HTTP `429` (rate limit exceeded), affected checkpoints are marked `Unavailable`, `weatherComplete` becomes `false`, and unsafe/incomplete routes are never recommended.

---

## API Reference

### `POST /api/routes/`

Geocodes origin and destination, retrieves three distinct driving routes, samples checkpoints and 48-hour hourly weather forecasts, and returns route summaries with a safety-based recommendation.

#### Request Body (`application/json`)

```json
{
  "origin": "Chicago, IL",
  "destination": "Detroit, MI",
  "departure": "2026-12-15T15:30:00Z",
  "loadWeight": 35000,
  "intervalMiles": 25
}
```

| Field | Type | Required | Validation Rules |
| --- | --- | :---: | --- |
| `origin` | `string` | Yes | Non-empty, max `250` characters, different from `destination` |
| `destination` | `string` | Yes | Non-empty, max `250` characters, different from `origin` |
| `departure` | `string` | Yes | Valid ISO-8601 datetime **with timezone** (e.g. `Z` or `+00:00`) |
| `loadWeight` | `number` | Yes | Finite positive number in pounds (booleans rejected) |
| `intervalMiles` | `integer` | No | `10`, `25`, or `50` (defaults to `25`) |

#### Example Response (`200 OK`)

```json
{
  "recommendedRouteId": "route-1",
  "weatherProvider": "Open-Meteo",
  "weatherHazardCombination": "The highest risk level among wind, rain, and snow applies; load rules can raise wind risk.",
  "routes": [
    {
      "id": "route-1",
      "name": "Route Option 1",
      "coordinates": [[-87.6244, 41.8756], [-83.0466, 42.3316]],
      "distanceMiles": 281.0,
      "durationMinutes": 265.4,
      "departure": "2026-12-15T15:30:00Z",
      "eta": "2026-12-15T19:55:24Z",
      "severeMiles": 0.0,
      "highMiles": 0.0,
      "noTravelMiles": 0.0,
      "unavailableMiles": 0.0,
      "lowMiles": 281.0,
      "moderateMiles": 0.0,
      "averageRisk": 1.0,
      "weatherComplete": true,
      "hasNoTravel": false,
      "safe": true,
      "checkpointCount": 13,
      "checkpoints": [
        {
          "number": 1,
          "longitude": -87.6244,
          "latitude": 41.8756,
          "distanceFromOriginMiles": 0.0,
          "mile": 0.0,
          "eta": "2026-12-15T15:30:00Z",
          "weather": {
            "temperature": 36.2,
            "rain": 0.0,
            "snow": 0.0,
            "wind": 12.4
          },
          "risk": "Low",
          "riskScore": 1,
          "forecast": [
            {
              "offsetHours": 0,
              "timestamp": "2026-12-15T15:00:00Z",
              "weather": {
                "temperature": 36.2,
                "rain": 0.0,
                "snow": 0.0,
                "wind": 12.4
              },
              "risk": "Low",
              "riskScore": 1
            }
          ]
        }
      ]
    }
  ]
}
```

> Each checkpoint's `forecast` array contains 49 hourly entries (`offsetHours` `0` through `48`). When weather is unavailable for a checkpoint hour, `weather` is `null`, `risk` is `"Unavailable"` in `forecast` (and `null` at the checkpoint top level), and `riskScore` is `null`.

#### Status Codes

| Status | Meaning |
| --- | --- |
| `200 OK` | Three routes analyzed and returned with risk summaries |
| `400 Bad Request` | Invalid input payload or unrecognized origin/destination place name |
| `502 Bad Gateway` | Mapping/routing provider unavailable, invalid geometry, or fewer than 3 distinct routes returned |

---

## Testing & Verification

### Backend Tests (from `backend/` or repository root)

```powershell
# Using activated virtual environment from repo root
python backend\manage.py check
python backend\manage.py test api --verbosity 2
```

*(Alternatively, `cd backend` and run `python manage.py test --verbosity 2`.)*

### Frontend Tests & Production Build (from `frontend/`)

```bash
cd frontend
npm test
npm run build
```

### Verified Test Summary

| Check | Command | Verified Result |
| --- | --- | --- |
| **Django system check** | `manage.py check` | **0 issues** |
| **Backend automated tests** | `manage.py test api --verbosity 2` | **38/38 passed** |
| **Frontend automated tests** | `npm test` (`vitest run`) | **6/6 passed** (`2` test files) |
| **TypeScript + production build** | `npm run build` (`tsc -b && vite build`) | **Passed** (`75` modules transformed) |
| **Total automated tests** | Backend + Frontend | **44/44 passed** |

> Backend API tests and frontend component tests use mocked provider payloads (`geocode`, `route_geometry`, `fetch_weather_series`, `fetch`) so threshold, load-rule, unavailable-weather, and slider behavior are verified deterministically offline.

---

## Application Screenshots

### 1. Trip Planning Dashboard

![Trip Planning Dashboard](backend/Image/image1.png)

### 2. Trip Parameters and Route Search Interface

![Trip Parameters and Route Search Interface](backend/Image/image2.png)

### 3. Route Comparison and Weather Heatmap

![Route Comparison and Weather Heatmap](backend/Image/image3.png)

### 4. Checkpoint Weather Details and Risk Assessment

![Checkpoint Weather Details and Risk Assessment](backend/Image/image4.png)

---

## Troubleshooting

- **Frontend cannot reach `/api/routes/`**: Confirm Django is running on `http://127.0.0.1:8000` and Vite is running on `http://localhost:5173` (or set `VITE_API_BASE_URL` if serving separately).
- **Open-Meteo returns HTTP `429` or unavailable weather**: Public Open-Meteo limits request volume per IP. Wait for the quota window to reset or set `OPEN_METEO_URL` to a hosted instance. Unavailable segments are intentionally marked unsafe (`weatherComplete: false`).
- **`Found 0 test(s)` when running `manage.py test` from root**: Pass `api` (`python backend/manage.py test api`) or `cd backend` first before running `python manage.py test`.
- **Stale UI assets after edits**: Restart `npm run dev` and perform a hard refresh (`Ctrl + Shift + R` / `Cmd + Shift + R`).
