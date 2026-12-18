import { useCallback, useEffect, useState } from "react";
import {
  CircleMarker,
  MapContainer,
  Polyline,
  TileLayer,
  useMap,
} from "react-leaflet";
import L from "leaflet";
import "./leaflet-setup";
import "leaflet.heat";
import type {
  AuthResponse,
  AuthUser,
  Checkpoint,
  CheckpointForecast,
  RiskLevel,
  RouteOption,
  RouteResponse,
  SavedTrip,
  SidebarTab,
} from "./types";
import { forecastAtOffset, formatForecastTime, loadWarnings } from "./weather";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
const TOKEN_STORAGE_KEY = "spotter_auth_token";
const routeColors = ["#2563eb", "#7c3aed", "#059669"];
const riskColors: Record<Exclude<RiskLevel, null>, string> = {
  Low: "#22c55e",
  Moderate: "#eab308",
  High: "#f97316",
  Severe: "#ef4444",
  "No Travel": "#111827",
  Unavailable: "#98a2b3",
};
const riskOrder: Exclude<RiskLevel, null>[] = ["Low", "Moderate", "High", "Severe", "No Travel", "Unavailable"];

function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  return hours ? `${hours}h ${mins}m` : `${mins}m`;
}

function formatEta(iso: string) {
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

function weatherValue(value: number | null | undefined, unit: string) {
  return value === null || value === undefined ? "Unavailable" : `${value.toFixed(1)} ${unit}`;
}

function forecastFor(checkpoint: Checkpoint, hour: number): CheckpointForecast | null {
  return forecastAtOffset(checkpoint, hour);
}

function FitRoutes({ routes }: { routes: RouteOption[] }) {
  const map = useMap();
  useEffect(() => {
    const points = routes.flatMap((route) =>
      route.coordinates.map(([longitude, latitude]) => [latitude, longitude] as [number, number]),
    );
    if (points.length) map.fitBounds(L.latLngBounds(points), { padding: [35, 35] });
  }, [routes, map]);
  return null;
}

function HeatMap({
  routes,
  selectedRoute,
  forecastHour,
}: {
  routes: RouteOption[];
  selectedRoute: RouteOption | null;
  forecastHour: number;
}) {
  const map = useMap();
  useEffect(() => {
    const corridor = selectedRoute ? [selectedRoute] : routes;
    const points: [number, number, number][] = [];
    for (const route of corridor) {
      for (const checkpoint of route.checkpoints) {
        const forecast = forecastFor(checkpoint, forecastHour);
        if (!forecast?.weather || forecast.risk === "Unavailable") continue;
        const intensity: Record<string, number> = {
          Low: 0.2,
          Moderate: 0.4,
          High: 0.62,
          Severe: 0.82,
          "No Travel": 1,
        };
        points.push([checkpoint.latitude, checkpoint.longitude, intensity[forecast.risk] ?? 0]);
      }
    }

    const leafletWithHeat = L as typeof L & {
      heatLayer?: (locations: [number, number, number][], options: object) => L.Layer;
    };
    const windowL = typeof window !== "undefined"
      ? (window as unknown as { L?: { heatLayer?: typeof leafletWithHeat.heatLayer } }).L
      : undefined;
    const createHeatLayer = leafletWithHeat.heatLayer ?? windowL?.heatLayer;
    if (!points.length || typeof createHeatLayer !== "function") return;
    const heatLayer = createHeatLayer(points, {
      radius: 34,
      blur: 24,
      maxZoom: 4,
      minOpacity: 0.45,
      gradient: {
        0.2: "#22c55e",
        0.4: "#eab308",
        0.62: "#f97316",
        0.82: "#ef4444",
        1: "#7f1d1d",
      },
    });
    heatLayer.addTo(map);
    return () => {
      map.removeLayer(heatLayer);
    };
  }, [routes, selectedRoute, forecastHour, map]);
  return null;
}

function RouteRiskBar({ route }: { route: RouteOption }) {
  const total = route.distanceMiles || (
    route.lowMiles +
    route.moderateMiles +
    route.highMiles +
    route.severeMiles +
    route.noTravelMiles +
    route.unavailableMiles
  );
  if (total <= 0) return null;
  const segments = [
    { key: "low", label: "Low", miles: route.lowMiles, color: riskColors.Low },
    { key: "moderate", label: "Moderate", miles: route.moderateMiles, color: riskColors.Moderate },
    { key: "high", label: "High", miles: route.highMiles, color: riskColors.High },
    { key: "severe", label: "Severe", miles: route.severeMiles, color: riskColors.Severe },
    { key: "no-travel", label: "No Travel", miles: route.noTravelMiles, color: riskColors["No Travel"] },
    { key: "unavailable", label: "Unavailable", miles: route.unavailableMiles, color: riskColors.Unavailable },
  ].filter((segment) => segment.miles > 0);

  return (
    <div className="route-risk-bar" aria-hidden="true">
      {segments.map((segment) => (
        <span
          key={segment.key}
          className={`risk-bar-seg ${segment.key === "unavailable" ? "is-unavailable" : ""}`}
          style={{
            width: `${Math.max(3, (segment.miles / total) * 100)}%`,
            backgroundColor: segment.color,
          }}
          title={`${segment.label}: ${segment.miles} mi`}
        />
      ))}
    </div>
  );
}

function RiskLegend() {
  return (
    <div className="map-legend" aria-label="Weather risk legend">
      <div className="legend-header">
        <strong>Weather risk</strong>
      </div>
      <div className="legend-items">
        {riskOrder.map((risk) => (
          <span key={risk} className={risk === "Unavailable" ? "legend-unavailable" : undefined}>
            <i style={{ backgroundColor: riskColors[risk] }} />
            {risk}
          </span>
        ))}
      </div>
    </div>
  );
}

function CheckpointDetails({
  checkpoint,
  forecast,
  loadWeight,
}: {
  checkpoint: Checkpoint;
  forecast: CheckpointForecast | null;
  loadWeight: number;
}) {
  const weather = forecast?.weather ?? null;
  const risk = weather ? (forecast?.risk ?? "Unavailable") : "Unavailable";
  const riskSlug = risk.toLowerCase().replace(" ", "-");
  const warnings = loadWarnings(weather?.wind ?? null, loadWeight);
  return (
    <div className={`checkpoint-details ${!weather ? "is-unavailable" : ""}`}>
      <div className="checkpoint-accent-bar" style={{ backgroundColor: riskColors[risk] }} />
      <div className="checkpoint-header">
        <strong>Checkpoint {checkpoint.number} · mile {checkpoint.distanceFromOriginMiles.toFixed(1)}</strong>
        <span className="checkpoint-coords">
          {checkpoint.latitude.toFixed(4)}, {checkpoint.longitude.toFixed(4)}
        </span>
      </div>

      <div className={`checkpoint-risk-badge risk-${riskSlug}`}>
        <span className="risk-dot" style={{ backgroundColor: riskColors[risk] }} />
        <b className={`risk-text risk-${riskSlug}`}>Risk: {risk}</b>
      </div>

      <div className="checkpoint-meta-row">
        <span className="meta-label">Forecast ETA</span>
        <span className="meta-value">{formatForecastTime(forecast?.timestamp ?? null)}</span>
      </div>

      <div className="checkpoint-metrics">
        <div className="metric-tile">
          <span className="metric-label">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M9.59 4.59A2 2 0 1 1 11 8H2m10.59 11.41A2 2 0 1 0 14 16H2m15.73-8.27A2.5 2.5 0 1 1 19.5 12H2" />
            </svg>
            Wind
          </span>
          <span className="metric-value">{weatherValue(weather?.wind, "mph")}</span>
        </div>
        <div className="metric-tile">
          <span className="metric-label">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
            </svg>
            Rain
          </span>
          <span className="metric-value">{weatherValue(weather?.rain, "in/hr")}</span>
        </div>
        <div className="metric-tile">
          <span className="metric-label">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M12 2v20M4.93 4.93l14.14 14.14M2 12h20M4.93 19.07L19.07 4.93" />
            </svg>
            Snow
          </span>
          <span className="metric-value">{weatherValue(weather?.snow, "in/hr")}</span>
        </div>
      </div>

      {warnings.map((warning) => (
        <div className="load-warning" key={warning}>{warning}</div>
      ))}
      {!weather && (
        <div className="unavailable-note">
          Weather data is unavailable for this checkpoint and forecast time (not treated as Low risk).
        </div>
      )}
    </div>
  );
}

function RiskRulesPanel() {
  return (
    <div className="side-section">
      <div className="panel-header">
        <h2>Weather risk rules</h2>
        <span>Dispatch standards</span>
      </div>
      <p className="side-intro">
        Each checkpoint takes the highest risk level among wind, rain, and snow. Missing data is always marked Unavailable.
      </p>

      <div className="rules-block">
        <h3>Base hazard thresholds</h3>
        <table className="rules-table">
          <thead>
            <tr>
              <th>Risk</th>
              <th>Wind</th>
              <th>Rain</th>
              <th>Snow</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><span className="rule-chip risk-low">Low</span></td>
              <td>&lt; 25 mph</td>
              <td>&lt; 0.10 in/h</td>
              <td>&lt; 0.5 in/h</td>
            </tr>
            <tr>
              <td><span className="rule-chip risk-moderate">Moderate</span></td>
              <td>25–34.9</td>
              <td>0.10–0.24</td>
              <td>0.5–0.99</td>
            </tr>
            <tr>
              <td><span className="rule-chip risk-high">High</span></td>
              <td>35–44.9</td>
              <td>0.25–0.49</td>
              <td>1.0–1.99</td>
            </tr>
            <tr>
              <td><span className="rule-chip risk-severe">Severe</span></td>
              <td>45–54.9</td>
              <td>0.50–1.00</td>
              <td>2.0–3.0</td>
            </tr>
            <tr>
              <td><span className="rule-chip risk-no-travel">No Travel</span></td>
              <td>&ge; 55 mph</td>
              <td>&gt; 1.00 in/h</td>
              <td>&gt; 3.0 in/h</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="rules-block">
        <h3>Truck load-weight overrides</h3>
        <ul className="rules-list">
          <li><strong>35–44.9 mph</strong> &amp; load &gt; 40,000 lb → <b>Severe</b></li>
          <li><strong>45–54.9 mph</strong> &amp; load &gt; 30,000 lb → <b>No Travel</b></li>
          <li><strong>&ge; 55 mph</strong> (any positive load) → <b>No Travel</b></li>
        </ul>
      </div>

      <div className="rules-block">
        <h3>Recommendation priority</h3>
        <ol className="rules-list ordered">
          <li>Exclude any route with <b>No Travel</b> or incomplete weather.</li>
          <li>Lowest <b>Severe</b> risk miles.</li>
          <li>Lowest <b>High</b> risk miles.</li>
          <li>Lowest distance-weighted <b>Average Risk</b>.</li>
          <li>Shortest travel duration.</li>
        </ol>
      </div>
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(() => Boolean(localStorage.getItem(TOKEN_STORAGE_KEY)));
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authEmail, setAuthEmail] = useState("");
  const [authName, setAuthName] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState("");

  const [activeTab, setActiveTab] = useState<SidebarTab>("planner");
  const [savedTrips, setSavedTrips] = useState<SavedTrip[]>([]);
  const [tripsLoading, setTripsLoading] = useState(false);
  const [savingTrip, setSavingTrip] = useState(false);
  const [tripSaved, setTripSaved] = useState(false);

  const [origin, setOrigin] = useState("Chicago, IL");
  const [destination, setDestination] = useState("Detroit, MI");
  const [departure, setDeparture] = useState(() => {
    const nextHour = new Date(Date.now() + 60 * 60 * 1000);
    return new Date(nextHour.getTime() - nextHour.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [loadWeight, setLoadWeight] = useState("35000");
  const [intervalMiles, setIntervalMiles] = useState(25);
  const [forecastHour, setForecastHour] = useState(0);
  const [data, setData] = useState<RouteResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<{ routeId: string; number: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const clearSession = useCallback((message = "") => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setUser(null);
    setData(null);
    setSavedTrips([]);
    setSelectedCheckpoint(null);
    setActiveTab("planner");
    if (message) setAuthError(message);
  }, []);

  const loadSavedTrips = useCallback(async (activeToken: string) => {
    setTripsLoading(true);
    try {
      const response = await fetch(`${API_BASE}/api/trips/`, {
        headers: { Authorization: `Token ${activeToken}` },
      });
      if (response.status === 401) {
        clearSession("Session expired. Please sign in again.");
        return;
      }
      if (!response.ok) return;
      const payload = await response.json();
      if (Array.isArray(payload?.trips)) {
        setSavedTrips(payload.trips);
      }
    } catch {
      // Non-blocking: saved trips remain empty if offline
    } finally {
      setTripsLoading(false);
    }
  }, [clearSession]);

  useEffect(() => {
    if (!token) {
      setAuthChecking(false);
      return;
    }
    if (user) {
      setAuthChecking(false);
      return;
    }
    let cancelled = false;
    setAuthChecking(true);
    fetch(`${API_BASE}/api/auth/me/`, {
      headers: { Authorization: `Token ${token}` },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("unauthorized");
        const payload = await response.json();
        if (!cancelled && payload?.user) {
          setUser(payload.user);
          loadSavedTrips(token);
        } else if (!cancelled) {
          clearSession();
        }
      })
      .catch(() => {
        if (!cancelled) clearSession();
      })
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, user, clearSession, loadSavedTrips]);

  async function submitAuth(event: React.FormEvent) {
    event.preventDefault();
    setAuthLoading(true);
    setAuthError("");
    try {
      const endpoint = authMode === "login" ? "/api/auth/login/" : "/api/auth/register/";
      const body = authMode === "login"
        ? { username: authUsername, password: authPassword }
        : { username: authUsername, password: authPassword, email: authEmail, name: authName };
      const response = await fetch(`${API_BASE}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      let payload: (AuthResponse & { error?: string }) | null = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        throw new Error(payload?.error || "Authentication failed. Please check your credentials.");
      }
      if (!payload?.token || !payload?.user) {
        throw new Error("Unexpected response from authentication server.");
      }
      localStorage.setItem(TOKEN_STORAGE_KEY, payload.token);
      setToken(payload.token);
      setUser(payload.user);
      setAuthPassword("");
      loadSavedTrips(payload.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Unable to authenticate. Check your connection.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleLogout() {
    const currentToken = token;
    clearSession();
    setAuthError("");
    if (currentToken) {
      try {
        await fetch(`${API_BASE}/api/auth/logout/`, {
          method: "POST",
          headers: { Authorization: `Token ${currentToken}` },
        });
      } catch {
        // Local session already cleared
      }
    }
  }

  const selectedRoute = data
    ? data.routes.find((route) => route.id === (selectedId || data.recommendedRouteId)) || data.routes[0]
    : null;
  const activeCheckpoint = selectedRoute?.checkpoints.find(
    (checkpoint) => checkpoint.number === selectedCheckpoint?.number
      && selectedCheckpoint.routeId === selectedRoute.id,
  ) ?? null;
  const activeForecast = activeCheckpoint ? forecastFor(activeCheckpoint, forecastHour) : null;

  async function runRoutePlan(params: {
    originValue: string;
    destinationValue: string;
    departureValue: string;
    loadWeightValue: string;
    intervalValue: number;
  }) {
    const departureDate = new Date(params.departureValue);
    if (!params.departureValue || Number.isNaN(departureDate.getTime())) {
      setError("Enter a valid departure date and time.");
      return;
    }
    const parsedLoadWeight = Number(params.loadWeightValue);
    if (!Number.isFinite(parsedLoadWeight) || parsedLoadWeight <= 0) {
      setError("Load weight must be a positive number of pounds.");
      return;
    }

    setLoading(true);
    setError("");
    setData(null);
    setTripSaved(false);
    setSelectedCheckpoint(null);
    try {
      const response = await fetch(`${API_BASE}/api/routes/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Token ${token}` } : {}),
        },
        body: JSON.stringify({
          origin: params.originValue,
          destination: params.destinationValue,
          departure: departureDate.toISOString(),
          loadWeight: parsedLoadWeight,
          intervalMiles: params.intervalValue,
        }),
      });
      if (response.status === 401) {
        clearSession("Your session expired. Please sign in again.");
        return;
      }
      let payload: (RouteResponse & { error?: string }) | null = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) throw new Error(payload?.error || "Unable to calculate routes. Please try again.");
      if (!payload || !Array.isArray(payload.routes)) {
        throw new Error("Unexpected response from routing server.");
      }
      setData(payload);
      setSelectedId(payload.recommendedRouteId || payload.routes[0]?.id || null);
      setForecastHour(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to calculate routes. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    await runRoutePlan({
      originValue: origin,
      destinationValue: destination,
      departureValue: departure,
      loadWeightValue: loadWeight,
      intervalValue: intervalMiles,
    });
  }

  async function handleSaveTrip() {
    if (!data || !token || savingTrip) return;
    const recommended = data.recommendedRouteId
      ? data.routes.find((route) => route.id === data.recommendedRouteId)
      : selectedRoute;
    const departureDate = new Date(departure);
    if (Number.isNaN(departureDate.getTime())) return;

    setSavingTrip(true);
    try {
      const response = await fetch(`${API_BASE}/api/trips/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Token ${token}`,
        },
        body: JSON.stringify({
          origin,
          destination,
          departure: departureDate.toISOString(),
          loadWeight: Number(loadWeight),
          intervalMiles,
          recommendedRouteId: data.recommendedRouteId,
          recommendedRouteName: recommended?.name || "",
          distanceMiles: recommended?.distanceMiles ?? null,
          durationMinutes: recommended?.durationMinutes ?? null,
          safe: Boolean(data.recommendedRouteId),
        }),
      });
      if (response.status === 401) {
        clearSession("Your session expired. Please sign in again.");
        return;
      }
      if (response.ok) {
        const payload = await response.json();
        if (payload?.trip) {
          setSavedTrips((prev) => [payload.trip, ...prev]);
          setTripSaved(true);
        }
      }
    } finally {
      setSavingTrip(false);
    }
  }

  async function handleDeleteTrip(tripId: number) {
    if (!token) return;
    const response = await fetch(`${API_BASE}/api/trips/${tripId}/`, {
      method: "DELETE",
      headers: { Authorization: `Token ${token}` },
    });
    if (response.status === 401) {
      clearSession("Your session expired. Please sign in again.");
      return;
    }
    if (response.ok) {
      setSavedTrips((prev) => prev.filter((trip) => trip.id !== tripId));
    }
  }

  function handleLoadSavedTrip(trip: SavedTrip) {
    setOrigin(trip.origin);
    setDestination(trip.destination);
    setLoadWeight(String(trip.loadWeight));
    setIntervalMiles(trip.intervalMiles);
    setActiveTab("planner");
    runRoutePlan({
      originValue: trip.origin,
      destinationValue: trip.destination,
      departureValue: departure,
      loadWeightValue: String(trip.loadWeight),
      intervalValue: trip.intervalMiles,
    });
  }

  if (authChecking) {
    return (
      <div className="auth-shell">
        <div className="auth-card auth-loading-card" role="status">
          <span className="spinner dark" />
          <span>Verifying driver session…</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="auth-shell">
        <div className="auth-layout">
          <section className="auth-hero">
            <div className="brand">
              <span className="brand-mark" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="6" cy="18" r="2.5" />
                  <circle cx="18" cy="6" r="2.5" />
                  <path d="M8.5 16.5C11.5 14 10 9.5 15.5 7.5" />
                </svg>
              </span>
              <div className="brand-copy">
                <span className="brand-name">SPOTTER</span>
                <span className="brand-tag">AI</span>
              </div>
            </div>
            <h1>Weather-Aware Truck Routing &amp; Dispatch</h1>
            <p>
              Sign in to compare three commercial driving corridors, evaluate 48-hour checkpoint weather, enforce truck load wind restrictions, and save dispatch routes.
            </p>
            <ul className="auth-highlights">
              <li>Three OSRM route alternatives with 10 / 25 / 50 mi sampling</li>
              <li>Wind, rain, snow &amp; truck load-weight safety overrides</li>
              <li>Interactive Leaflet heatmap &amp; 0–48h forecast timeline</li>
            </ul>
          </section>

          <section className="auth-card">
            <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
              <button
                type="button"
                role="tab"
                aria-selected={authMode === "login"}
                className={authMode === "login" ? "active" : ""}
                onClick={() => {
                  setAuthMode("login");
                  setAuthError("");
                }}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={authMode === "register"}
                className={authMode === "register" ? "active" : ""}
                onClick={() => {
                  setAuthMode("register");
                  setAuthError("");
                }}
              >
                Create account
              </button>
            </div>

            <form className="auth-form" onSubmit={submitAuth}>
              <h2>{authMode === "login" ? "Dispatcher & driver sign in" : "Create your SPOTTER AI account"}</h2>

              {authMode === "register" && (
                <>
                  <div className="field">
                    <label htmlFor="auth-name">Driver or dispatcher name</label>
                    <input
                      id="auth-name"
                      placeholder="Alex Rivera"
                      value={authName}
                      onChange={(event) => setAuthName(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="auth-email">Email (optional)</label>
                    <input
                      id="auth-email"
                      type="email"
                      placeholder="alex@fleet.com"
                      value={authEmail}
                      onChange={(event) => setAuthEmail(event.target.value)}
                    />
                  </div>
                </>
              )}

              <div className="field">
                <label htmlFor="auth-username">
                  {authMode === "login" ? "Username or email" : "Username"}
                </label>
                <input
                  id="auth-username"
                  autoComplete="username"
                  placeholder={authMode === "login" ? "driver01 or email" : "driver01"}
                  value={authUsername}
                  onChange={(event) => setAuthUsername(event.target.value)}
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="auth-password">Password</label>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={authMode === "login" ? "current-password" : "new-password"}
                  placeholder={authMode === "login" ? "Enter password" : "Minimum 6 characters"}
                  value={authPassword}
                  onChange={(event) => setAuthPassword(event.target.value)}
                  required
                />
              </div>

              <button className="primary-button" type="submit" disabled={authLoading}>
                {authLoading
                  ? <><span className="spinner" /> {authMode === "login" ? "Signing in…" : "Creating account…"}</>
                  : (authMode === "login" ? "Sign in" : "Create account")}
              </button>

              {authError && <div className="error" role="alert">{authError}</div>}
            </form>
          </section>
        </div>
      </div>
    );
  }

  const forecastLabel = selectedRoute
    ? formatEta(new Date(new Date(selectedRoute.departure).getTime() + forecastHour * 3600000).toISOString())
    : "";
  const availableSelectedForecast = selectedRoute?.checkpoints
    .map((checkpoint) => forecastFor(checkpoint, forecastHour))
    .filter((forecast): forecast is CheckpointForecast => Boolean(forecast?.weather)) ?? [];
  const averageWeather = availableSelectedForecast.length
    ? {
      wind: availableSelectedForecast.reduce((total, item) => total + (item.weather?.wind ?? 0), 0) / availableSelectedForecast.length,
      rain: availableSelectedForecast.reduce((total, item) => total + (item.weather?.rain ?? 0), 0) / availableSelectedForecast.length,
      snow: availableSelectedForecast.reduce((total, item) => total + (item.weather?.snow ?? 0), 0) / availableSelectedForecast.length,
    }
    : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="6" cy="18" r="2.5" />
              <circle cx="18" cy="6" r="2.5" />
              <path d="M8.5 16.5C11.5 14 10 9.5 15.5 7.5" />
            </svg>
          </span>
          <div className="brand-copy">
            <span className="brand-name">SPOTTER</span>
            <span className="brand-tag">AI</span>
          </div>
        </div>
        <div className="topbar-title">Weather-aware truck routing &amp; hazard intelligence</div>
        <div className="topbar-right">
          <div className="topbar-status" aria-live="polite">
            {data ? (
              <span className="status-pill is-active">
                <i className="status-dot" aria-hidden="true" />
                {data.routes.length} routes · {intervalMiles} mi intervals · {data.weatherProvider}
              </span>
            ) : (
              <span className="status-pill">
                <i className="status-dot" aria-hidden="true" />
                48h Forecast Ready
              </span>
            )}
          </div>
          <div className="user-chip">
            <span className="user-avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</span>
            <span className="user-name">{user.name}</span>
            <button type="button" className="logout-chip-btn" onClick={handleLogout}>
              Sign out
            </button>
          </div>
        </div>
      </header>

      <nav className="nav-rail" aria-label="Primary navigation">
        <button
          type="button"
          className={`rail-item ${activeTab === "planner" ? "active" : ""}`}
          aria-current={activeTab === "planner" ? "page" : undefined}
          onClick={() => setActiveTab("planner")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
            <line x1="9" y1="3" x2="9" y2="18" />
            <line x1="15" y1="6" x2="15" y2="21" />
          </svg>
          <span>Planner</span>
        </button>

        <button
          type="button"
          className={`rail-item ${activeTab === "trips" ? "active" : ""}`}
          aria-current={activeTab === "trips" ? "page" : undefined}
          onClick={() => {
            setActiveTab("trips");
            if (token) loadSavedTrips(token);
          }}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
          </svg>
          <span>Saved</span>
          {savedTrips.length > 0 && <b className="rail-badge">{savedTrips.length}</b>}
        </button>

        <button
          type="button"
          className={`rail-item ${activeTab === "rules" ? "active" : ""}`}
          aria-current={activeTab === "rules" ? "page" : undefined}
          onClick={() => setActiveTab("rules")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          </svg>
          <span>Risk Rules</span>
        </button>

        <button
          type="button"
          className={`rail-item rail-bottom ${activeTab === "account" ? "active" : ""}`}
          aria-current={activeTab === "account" ? "page" : undefined}
          onClick={() => setActiveTab("account")}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
          <span>Account</span>
        </button>
      </nav>

      <aside className="sidebar">
        {activeTab === "planner" && (
          <>
            <form className="planner-form" onSubmit={submit}>
              <div className="panel-header">
                <h2>Trip parameters</h2>
                <span>3-route weather comparison</span>
              </div>
              <div className="route-inputs-group">
                <div className="field">
                  <label htmlFor="origin">Origin</label>
                  <div className="input-icon">
                    <span className="pin-dot origin" aria-hidden="true" />
                    <input
                      id="origin"
                      placeholder="City, State or address"
                      value={origin}
                      onChange={(event) => setOrigin(event.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="destination">Destination</label>
                  <div className="input-icon">
                    <span className="pin-dot destination" aria-hidden="true" />
                    <input
                      id="destination"
                      placeholder="City, State or address"
                      value={destination}
                      onChange={(event) => setDestination(event.target.value)}
                      required
                    />
                  </div>
                </div>
              </div>
              <div className="field">
                <label htmlFor="departure">Departure</label>
                <input
                  id="departure"
                  type="datetime-local"
                  value={departure}
                  onChange={(event) => setDeparture(event.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="load">Load weight</label>
                <div className="input-suffix">
                  <input
                    id="load"
                    type="number"
                    min="1"
                    value={loadWeight}
                    onChange={(event) => setLoadWeight(event.target.value)}
                    required
                  />
                  <span>lb</span>
                </div>
              </div>
              <div className="field">
                <label>Weather sampling</label>
                <div className="segmented" role="group" aria-label="Weather sampling interval">
                  {[10, 25, 50].map((value) => (
                    <button
                      type="button"
                      className={intervalMiles === value ? "active" : ""}
                      aria-pressed={intervalMiles === value}
                      onClick={() => setIntervalMiles(value)}
                      key={value}
                    >
                      {value} mi
                    </button>
                  ))}
                </div>
              </div>
              <button className="primary-button" type="submit" disabled={loading}>
                {loading ? (
                  <><span className="spinner" /> Planning routes and fetching weather…</>
                ) : (
                  <>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M1 3h15v13H1z" />
                      <path d="M16 8h4l3 3v5h-7V8z" />
                      <circle cx="5.5" cy="18.5" r="2.5" />
                      <circle cx="18.5" cy="18.5" r="2.5" />
                    </svg>
                    Find safest routes
                  </>
                )}
              </button>
              {error && <div className="error" role="alert">{error}</div>}
            </form>

            {data && (
              <div className="route-results">
                <div className="section-heading">
                  <span>Route risk comparison</span>
                  <span className="options-count">{data.routes.length} options</span>
                </div>
                {data.recommendedRouteId
                  ? <div className="safe-banner">Recommended route is weather-clear for the requested load.</div>
                  : <div className="warning-banner">No route can be recommended as safe. Review No Travel and unavailable-weather segments.</div>}
                <div className="route-cards-list">
                  {data.routes.map((route, index) => {
                    const isSelected = selectedRoute?.id === route.id;
                    const isRecommended = data.recommendedRouteId === route.id;
                    return (
                      <button
                        type="button"
                        key={route.id}
                        aria-pressed={isSelected}
                        className={`route-card ${isSelected ? "selected" : ""} ${isRecommended ? "is-recommended" : ""} ${!route.safe ? "unsafe" : ""}`}
                        onClick={() => setSelectedId(route.id)}
                      >
                        <div className="route-card-title">
                          <span className="route-index" style={{ background: routeColors[index % routeColors.length] }}>{index + 1}</span>
                          <strong>{route.name}</strong>
                          <div className="route-badges">
                            {isRecommended && <span className="recommended">Recommended</span>}
                            {!route.weatherComplete && <span className="unavailable-badge">Weather incomplete</span>}
                            {route.hasNoTravel && <span className="unsafe-badge">No Travel</span>}
                          </div>
                        </div>
                        <div className="route-stats">
                          <div><span>Travel time</span><strong>{formatDuration(route.durationMinutes)}</strong></div>
                          <div><span>Distance</span><strong>{route.distanceMiles} mi</strong></div>
                          <div><span>Avg risk</span><strong>{route.averageRisk?.toFixed(2) ?? "—"}</strong></div>
                        </div>
                        <RouteRiskBar route={route} />
                        <div className="risk-summary">
                          <span className={route.severeMiles > 0 ? "risk-pill is-severe" : "risk-pill"}>
                            Severe <b>{route.severeMiles} mi</b>
                          </span>
                          <span className={route.highMiles > 0 ? "risk-pill is-high" : "risk-pill"}>
                            High <b>{route.highMiles} mi</b>
                          </span>
                          <span className={route.noTravelMiles > 0 ? "risk-pill is-no-travel" : "risk-pill"}>
                            No Travel <b>{route.noTravelMiles} mi</b>
                          </span>
                        </div>
                        {route.unavailableMiles > 0 && (
                          <div className="route-unavailable">{route.unavailableMiles} mi without usable forecast data</div>
                        )}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={savingTrip || tripSaved}
                  onClick={handleSaveTrip}
                >
                  {tripSaved ? "Saved to trip history" : savingTrip ? "Saving trip…" : "Save trip to history"}
                </button>
              </div>
            )}
          </>
        )}

        {activeTab === "trips" && (
          <div className="side-section">
            <div className="panel-header">
              <h2>Saved trips</h2>
              <span>{savedTrips.length} stored</span>
            </div>
            <p className="side-intro">
              Load any saved corridor to re-run live weather checks and route recommendations.
            </p>
            {tripsLoading && <div className="side-empty">Loading saved trips…</div>}
            {!tripsLoading && savedTrips.length === 0 && (
              <div className="side-empty">
                No saved trips yet. Plan a route in <strong>Planner</strong> and click <strong>Save trip to history</strong>.
              </div>
            )}
            <div className="saved-trips-list">
              {savedTrips.map((trip) => (
                <div className="saved-trip-card" key={trip.id}>
                  <div className="saved-trip-route">
                    <strong>{trip.origin}</strong>
                    <span className="trip-arrow" aria-hidden="true">→</span>
                    <strong>{trip.destination}</strong>
                  </div>
                  <div className="saved-trip-meta">
                    <span>{trip.loadWeight.toLocaleString()} lb · {trip.intervalMiles} mi</span>
                    <span className={trip.safe ? "trip-status safe" : "trip-status unsafe"}>
                      {trip.safe ? (trip.recommendedRouteName || "Safe route") : "Unsafe / Incomplete"}
                    </span>
                  </div>
                  <div className="saved-trip-actions">
                    <button type="button" className="trip-load-btn" onClick={() => handleLoadSavedTrip(trip)}>
                      Load &amp; check weather
                    </button>
                    <button
                      type="button"
                      className="trip-del-btn"
                      aria-label={`Delete saved trip ${trip.origin} to ${trip.destination}`}
                      onClick={() => handleDeleteTrip(trip.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "rules" && <RiskRulesPanel />}

        {activeTab === "account" && (
          <div className="side-section">
            <div className="panel-header">
              <h2>Account</h2>
              <span>Active session</span>
            </div>
            <div className="account-card">
              <div className="account-avatar">{user.name.slice(0, 1).toUpperCase()}</div>
              <div className="account-info">
                <strong>{user.name}</strong>
                <span>@{user.username}</span>
                {user.email && <span>{user.email}</span>}
              </div>
            </div>
            <div className="account-stats">
              <div><span>Saved trips</span><strong>{savedTrips.length}</strong></div>
              <div><span>Default sampling</span><strong>{intervalMiles} mi</strong></div>
            </div>
            <button type="button" className="secondary-button" onClick={() => setActiveTab("trips")}>
              View saved trips
            </button>
            <button type="button" className="danger-button" onClick={handleLogout}>
              Sign out
            </button>
          </div>
        )}
      </aside>

      <main className="map-panel">
        <MapContainer center={[41.8781, -87.6298]} zoom={7} scrollWheelZoom>
          <TileLayer
            attribution="&copy; OpenStreetMap"
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {data && (
            <>
              <FitRoutes routes={data.routes} />
              {data.routes.map((route, index) => (
                <Polyline
                  key={route.id}
                  positions={route.coordinates.map(([longitude, latitude]) => [latitude, longitude] as [number, number])}
                  pathOptions={{
                    color: routeColors[index % routeColors.length],
                    weight: selectedRoute?.id === route.id ? 6 : 3,
                    opacity: selectedRoute?.id === route.id ? 0.9 : 0.48,
                  }}
                  eventHandlers={{ click: () => setSelectedId(route.id) }}
                />
              ))}
              {selectedRoute?.checkpoints.slice(0, -1).map((checkpoint, index) => {
                const next = selectedRoute.checkpoints[index + 1];
                const forecast = forecastFor(checkpoint, forecastHour);
                const risk = forecast?.weather ? forecast.risk : "Unavailable";
                return (
                  <Polyline
                    key={`corridor-${selectedRoute.id}-${checkpoint.number}`}
                    positions={[
                      [checkpoint.latitude, checkpoint.longitude],
                      [next.latitude, next.longitude],
                    ]}
                    pathOptions={{
                      color: riskColors[risk],
                      weight: 5,
                      opacity: 0.82,
                    }}
                  />
                );
              })}
              {data.routes.flatMap((route) =>
                route.checkpoints.map((checkpoint) => {
                  const forecast = forecastFor(checkpoint, forecastHour);
                  const risk = forecast?.weather ? forecast.risk : "Unavailable";
                  const selected = selectedRoute?.id === route.id;
                  const isActive = selected
                    && activeCheckpoint?.number === checkpoint.number;
                  return (
                    <CircleMarker
                      key={`${route.id}-${checkpoint.number}`}
                      aria-label={`Checkpoint ${checkpoint.number}, ${route.name}`}
                      center={[checkpoint.latitude, checkpoint.longitude]}
                      radius={isActive ? 9 : selected ? 7 : 5}
                      pathOptions={{
                        color: isActive ? "#10233f" : "#fff",
                        weight: isActive ? 3 : 2,
                        fillColor: riskColors[risk],
                        fillOpacity: selected ? 1 : 0.78,
                      }}
                      eventHandlers={{
                        click: () => {
                          setSelectedId(route.id);
                          setSelectedCheckpoint({ routeId: route.id, number: checkpoint.number });
                        },
                      }}
                    />
                  );
                }),
              )}
              <HeatMap routes={data.routes} selectedRoute={selectedRoute} forecastHour={forecastHour} />
            </>
          )}
        </MapContainer>

        {loading && (
          <div className="map-loading" role="status">
            <span className="spinner dark" /> Retrieving routes and hourly weather…
          </div>
        )}

        {!data && !loading && (
          <div className="map-empty-hint" aria-hidden="true">
            <div className="empty-hint-badge">Corridor Weather Intelligence</div>
            <strong>Compare 3 driving routes before dispatch</strong>
            <span>Inspect checkpoint wind, rain, snow, and load-weight restrictions across a 48-hour forecast window.</span>
          </div>
        )}

        {data && (
          <div className="map-hud">
            <div className="map-hud-top">
              <div className="summary-card">
                <div><span>Route weather</span><strong>{availableSelectedForecast.length}/{selectedRoute?.checkpoints.length ?? 0} checkpoints</strong></div>
                <div><span>Avg wind</span><strong>{averageWeather ? weatherValue(averageWeather.wind, "mph") : "Unavailable"}</strong></div>
                <div><span>Avg rain / snow</span><strong>{averageWeather ? `${averageWeather.rain.toFixed(2)} / ${averageWeather.snow.toFixed(2)} in/hr` : "Unavailable"}</strong></div>
                <div><span>Arrival ETA</span><strong>{selectedRoute ? formatEta(selectedRoute.eta) : "—"}</strong></div>
              </div>
              {activeCheckpoint && (
                <div className="selected-checkpoint-card">
                  <button type="button" className="close-details" aria-label="Close checkpoint details" onClick={() => setSelectedCheckpoint(null)}>×</button>
                  <CheckpointDetails
                    checkpoint={activeCheckpoint}
                    forecast={activeForecast}
                    loadWeight={Number(loadWeight)}
                  />
                </div>
              )}
            </div>

            <div className="map-hud-bottom">
              <div className="forecast-control">
                <div className="forecast-heading">
                  <span>Forecast offset from checkpoint ETA</span>
                  <strong>+{forecastHour}h</strong>
                </div>
                <div className="forecast-date">{forecastLabel}</div>
                <input
                  aria-label="Forecast hours from checkpoint ETA"
                  type="range"
                  min="0"
                  max="48"
                  step="1"
                  value={forecastHour}
                  style={{ "--slider-pct": `${(forecastHour / 48) * 100}%` } as React.CSSProperties}
                  onChange={(event) => setForecastHour(Number(event.target.value))}
                />
                <div className="forecast-scale">
                  {[0, 12, 24, 36, 48].map((hour) => (
                    <button
                      type="button"
                      key={hour}
                      className={forecastHour === hour ? "scale-tick active" : "scale-tick"}
                      onClick={() => setForecastHour(hour)}
                    >
                      {hour}h
                    </button>
                  ))}
                </div>
                <div className="forecast-availability">
                  {availableSelectedForecast.length
                    ? `Real hourly forecast available at ${availableSelectedForecast.length} checkpoints`
                    : "No real forecast available at this offset"}
                </div>
              </div>
              <RiskLegend />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
