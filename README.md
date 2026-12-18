# SPOTTER AI – Weather-Aware Truck Routing

A full-stack logistics and weather-intelligence application built with **React, TypeScript, Leaflet, Django, and Django REST Framework**.

SPOTTER AI helps dispatchers and drivers choose safer routes by comparing three driving alternatives, sampling hourly weather forecasts along each route at checkpoint ETAs, enforcing truck load-weight wind restrictions, persisting user trip history, and recommending the safest complete route behind an authenticated workspace.

---

## Key Features

### 1. Required Authentication & Easy-Access Navigation Rail
- **Required Login Gate**: Users sign in or create an account (`POST /api/auth/login/`, `POST /api/auth/register/`) using Django REST Framework **Token Authentication** (`Authorization: Token <token>`).
- **Left Navigation Rail**: Instant switching across four views while keeping the workspace responsive on desktop and mobile:
  - **Planner**: Trip Parameters form, 3-route risk comparison, interactive map, and 1-click **Save trip to history**.
  - **Saved**: User-scoped trip history (`SavedTrip`) with badge counter, **1-click Load & check weather**, and delete actions.
  - **Risk Rules**: In-app reference table for Wind, Rainfall, Snowfall thresholds, Load-Weight overrides, and Recommendation priority.
  - **Account**: Signed-in driver/dispatcher profile, stats, and **Sign out** (plus a topbar user chip).

### 2. Three-Route Corridor Comparison
- Geocodes origin and destination place names via **OpenStreetMap Nominatim** (with 1-hour response caching).
- Generates three distinct driving route alternatives via **OSRM**, using perpendicular detour waypoints when direct routing returns fewer than three alternatives.
- Compares travel duration, distance, Severe/High/No Travel exposure miles, distance-weighted average risk, and proportional risk-bar breakdowns across all three options.

### 3. Distance-Based Checkpoint Sampling & ETA Projection
- Samples checkpoints along each route geometry at **10, 25, or 50-mile** intervals from origin through destination using Haversine distance calculations on GeoJSON `[longitude, latitude]` coordinates.
- Estimates each checkpoint's arrival time proportionally along the route's total duration.

### 4. 48-Hour Hourly Weather Forecast Sampling (with Automatic Fallback)
- Batches unique coordinate-day queries (up to 20 locations per request) to **Open-Meteo** and caches successful forecasts for 15 minutes.
- **Automatic MET Norway Fallback**: If Open-Meteo fails or returns HTTP `429` (rate limit exceeded), the backend automatically falls back to **MET Norway (`api.met.no`)** concurrently (`ThreadPoolExecutor`) so routes still receive real hourly forecasts.
- Normalizes temperature (`°F`), rain (`in/hr`), snow (`in/hr`), and wind (`mph`) in UTC and returns up to **49 hourly forecast points** (`+0h` to `+48h`) per checkpoint.
- Treats missing, `NaN`, infinite, or negative weather readings as `Unavailable` (never defaulting missing data to `Low` risk).

### 5. Multi-Hazard & Load-Weight Risk Engine
- Evaluates **wind speed (mph)**, **rainfall (in/hr)**, and **snowfall (in/hr)** into five risk levels: `Low`, `Moderate`, `High`, `Severe`, and `No Travel`.
- Applies the **highest risk** among simultaneous hazards and enforces stricter wind overrides based on truck **load weight (lb)**.

### 6. Safety-First Route Recommendation
- Excludes any route containing a `No Travel` checkpoint or incomplete/unavailable weather data (`safe = weatherComplete && !hasNoTravel`).
- Computes distance-weighted `averageRisk` and `severeMiles` / `highMiles` / `moderateMiles` / `lowMiles` / `noTravelMiles` / `unavailableMiles` segment totals.
- Ranks safe routes strictly by safety first, then duration.

### 7. Interactive Leaflet Map, Heatmap & Forecast Timeline
- Renders all three color-coded route polylines, risk-colored corridor segments, and checkpoint markers (`Low`, `Moderate`, `High`, `Severe`, `No Travel`, and `Unavailable`).
- Overlays a dynamic `leaflet.heat` risk heatmap (`maxZoom: 4`, `minOpacity: 0.45`) across the selected route (or all routes).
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
| **API & Auth** | Django REST Framework `>=3.15,<3.16` (`3.15.2`, `authtoken`), `django-cors-headers` `>=4.6,<5` (`4.9.0`), `requests` `>=2.32,<3` (`2.34.2`) |
| **Production Serving** | Gunicorn `>=23.0,<24` (`23.0.0`), WhiteNoise `>=6.8,<7` (`6.12.0`), Render + Vercel |
| **External Providers** | OpenStreetMap Nominatim (geocoding), OSRM (driving routes), Open-Meteo (primary weather), MET Norway (fallback weather) |

---

## Project Structure

```text
spotter-ai/
├── backend/
│   ├── api/
│   │   ├── migrations/
│   │   │   ├── __init__.py
│   │   │   └── 0001_initial.py  # SavedTrip model migration
│   │   ├── __init__.py
│   │   ├── apps.py              # Django app configuration
│   │   ├── coordinates.py       # GeoJSON [longitude, latitude] validation
│   │   ├── models.py            # SavedTrip model for user-scoped trip history
│   │   ├── risk.py              # Hazard thresholds, load rules, route summary & recommendation
│   │   ├── routing.py           # Cached Nominatim geocoding & 3-route OSRM lookup
│   │   ├── tests.py             # 50 backend unit, auth, scenario, and API tests
│   │   ├── views.py             # Auth, SavedTrips, HealthCheck & POST /api/routes/ views
│   │   └── weather.py           # Open-Meteo batch fetching, MET Norway fallback & 48h forecast
│   ├── spotter/
│   │   ├── __init__.py
│   │   ├── settings.py          # Django, DRF TokenAuth, CORS & production settings
│   │   ├── urls.py              # URL routing (/api/auth/*, /api/trips/*, /api/routes/, /api/health/)
│   │   └── wsgi.py              # WSGI entry point
│   ├── Image/                   # Application screenshots referenced in README
│   ├── .python-version          # Python 3.12.8 for Render
│   ├── manage.py
│   ├── Procfile                 # Gunicorn web process command
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── App.tsx              # Auth gate, left nav rail, planner, trips, rules, map & HUD
│   │   ├── App.test.tsx         # Frontend auth, nav-rail, risk-state & slider tests
│   │   ├── leaflet-setup.ts     # Exposes window.L for leaflet.heat ESM compatibility
│   │   ├── main.tsx             # React entry point
│   │   ├── styles.css           # Commercial trucking design tokens, HUD & responsive breakpoints
│   │   ├── types.ts             # Shared TypeScript API, auth, trip & UI interfaces
│   │   ├── vite-env.d.ts        # Vite & react-leaflet CircleMarker prop augmentation
│   │   ├── weather.ts           # Forecast offset lookup, formatting & load warning helpers
│   │   └── weather.test.ts      # Forecast helper & load-warning unit tests
│   ├── index.html
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json
│   ├── vercel.json              # Vercel Vite build & SPA rewrite config
│   └── vite.config.ts           # Vite dev server proxy (/api -> http://localhost:8000) & Vitest config
├── .gitignore
├── render.yaml                  # Render Blueprint for Django backend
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

> **Note:** `migrate` initializes the local SQLite database (`backend/db.sqlite3`) for users, authentication tokens (`authtoken`), and saved trips (`SavedTrip`). Geocoding and weather forecasts are cached in Django's in-memory cache (`LocMemCache`).

The backend API listens at `http://127.0.0.1:8000`.

### 2. Frontend Setup (React + Vite)

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser, click **Create account** to register a driver/dispatcher account, and sign in to access the dashboard. Vite proxies `/api/*` requests to `http://localhost:8000` (configured in `frontend/vite.config.ts`).

---

## Environment Variables & Deployment

Default public providers require no API keys. For production or custom deployments, configure:

| Variable | Side | Default | Description |
| --- | --- | --- | --- |
| `DJANGO_SECRET_KEY` | Backend | `"development-only-secret-key"` | Django cryptographic secret key |
| `DJANGO_DEBUG` | Backend | `"1"` | `"1"` for debug mode, `"0"` for production |
| `DJANGO_ALLOWED_HOSTS` | Backend | `"localhost,127.0.0.1"` | Comma-separated allowed hostnames (`RENDER_EXTERNAL_HOSTNAME` is added automatically on Render) |
| `CORS_ALLOWED_ORIGINS` | Backend | `"http://localhost:5173"` | Comma-separated frontend origins allowed for CORS (no trailing slash) |
| `OPEN_METEO_URL` | Backend | `"https://api.open-meteo.com/v1/forecast"` | Custom or self-hosted Open-Meteo forecast endpoint |
| `MET_NO_URL` | Backend | `"https://api.met.no/weatherapi/locationforecast/2.0/compact"` | Fallback weather forecast endpoint when Open-Meteo fails |
| `VITE_API_BASE_URL` | Frontend | `""` (uses Vite `/api` proxy) | Backend origin URL when frontend and backend are hosted separately |

### Deploying to Render (Backend) + Vercel (Frontend)

1. **Render (Django Backend)**: Deploy using [render.yaml](file:///e:/SPOTTER%20AI/render.yaml) (Blueprint) or a Python Web Service with Root Directory `backend`, build command `pip install -r requirements.txt && python manage.py collectstatic --noinput && python manage.py migrate`, start command `gunicorn spotter.wsgi:application --bind 0.0.0.0:$PORT --workers 2 --timeout 120`, and health check `/api/health/`.
2. **Vercel (React Frontend)**: Import the repository with Root Directory `frontend` ([frontend/vercel.json](file:///e:/SPOTTER%20AI/frontend/vercel.json) is included) and set `VITE_API_BASE_URL` to your Render service URL.
3. **Connect CORS**: On Render, set `CORS_ALLOWED_ORIGINS` to your deployed Vercel URL (no trailing slash).

### Public API Limitations
- Public **Nominatim**, **OSRM**, **Open-Meteo**, and **MET Norway** endpoints enforce rate limits and usage policies.
- If Open-Meteo returns an error or HTTP `429`, the backend automatically retries with MET Norway. If both fail, affected checkpoints remain `Unavailable`, `weatherComplete` becomes `false`, and unsafe/incomplete routes are never recommended.

---

## API Reference

All protected endpoints (`/api/routes/`, `/api/trips/`, `/api/auth/me/`, `/api/auth/logout/`) require header:

```http
Authorization: Token <your-auth-token>
```

### Health & Authentication Endpoints

| Method & Path | Auth | Description |
| --- | :---: | --- |
| `GET /` & `GET /api/health/` | Public | Returns `200 {"status": "ok"}` for Render/uptime checks |
| `POST /api/auth/register/` | Public | Registers user (`username`, `password`, optional `email`, `name`) → `201 { token, user }` |
| `POST /api/auth/login/` | Public | Signs in by `username` or `email` + `password` → `200 { token, user }` |
| `GET /api/auth/me/` | Token | Returns current user `{ user }` or `401` |
| `POST /api/auth/logout/` | Token | Revokes current user's token → `200 {"status": "logged out"}` |

### Saved Trips Endpoints

| Method & Path | Auth | Description |
| --- | :---: | --- |
| `GET /api/trips/` | Token | Lists up to 25 most recent `SavedTrip` records for the signed-in user |
| `POST /api/trips/` | Token | Saves a planned corridor summary (`origin`, `destination`, `departure`, `loadWeight`, `intervalMiles`, `recommendedRouteId`, `recommendedRouteName`, `distanceMiles`, `durationMinutes`, `safe`) |
| `DELETE /api/trips/<id>/` | Token | Deletes a saved trip owned by the signed-in user (`404` otherwise) |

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
| `401 Unauthorized` | Missing or invalid `Authorization: Token <token>` header |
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
| **Backend automated tests** | `manage.py test api --verbosity 2` | **50/50 passed** |
| **Frontend automated tests** | `npm test` (`vitest run`) | **8/8 passed** (`2` test files) |
| **TypeScript + production build** | `npm run build` (`tsc -b && vite build`) | **Passed** (`75` modules transformed) |
| **Total automated tests** | Backend + Frontend | **58/58 passed** |

> Backend API tests and frontend component tests use mocked provider payloads (`geocode`, `route_geometry`, `fetch_weather_series`, `fetch`) so auth, trip persistence, threshold, load-rule, unavailable-weather, and slider behavior are verified deterministically offline.

---

## Application Screenshots

### 1. SPOTTER AI – Login & User Authentication

![SPOTTER AI – Login & User Authentication](backend/Image/image1.png)

### 2. Interactive Dashboard – Weather-Aware Route Planner

![Interactive Dashboard – Weather-Aware Route Planner](backend/Image/image2.png)

### 3. Three Alternative Routes – Intelligent Route Comparison

![Three Alternative Routes – Intelligent Route Comparison](backend/Image/image3.png)

### 4. Route Risk Analysis – Safest Route Recommendation

![Route Risk Analysis – Safest Route Recommendation](backend/Image/image4.png)

### 5. Saved Trips – Manage & Recheck Your Routes

![Saved Trips – Manage & Recheck Your Routes](backend/Image/image5.png)

### 6. Weather Risk Rules – Safety Thresholds & Truck Load Restrictions

![Weather Risk Rules – Safety Thresholds & Truck Load Restrictions](backend/Image/image6.png)

### 7. Real-Time Weather Checkpoints – 48-Hour Forecast & Risk Monitoring

![Real-Time Weather Checkpoints – 48-Hour Forecast & Risk Monitoring](backend/Image/image7.png)

---

## Troubleshooting

- **Frontend cannot reach `/api/routes/`**: Confirm Django is running on `http://127.0.0.1:8000` and Vite is running on `http://localhost:5173` (or set `VITE_API_BASE_URL` in Vercel and `CORS_ALLOWED_ORIGINS` on Render).
- **`401 Unauthorized` on route search**: Sign in again via the Login Gate (`POST /api/auth/login/`), or ensure `python backend/manage.py migrate` has been run so the `authtoken` tables exist.
- **Open-Meteo returns HTTP `429` or unavailable weather**: The backend automatically falls back to MET Norway (`api.met.no`). If both providers fail, affected checkpoints remain `Unavailable` (`weatherComplete: false`) so unsafe routes are never recommended.
- **`Found 0 test(s)` when running `manage.py test` from root**: Pass `api` (`python backend/manage.py test api`) or `cd backend` first before running `python manage.py test`.
- **Stale UI assets after edits**: Restart `npm run dev` and perform a hard refresh (`Ctrl + Shift + R` / `Cmd + Shift + R`).
