import { useEffect, useState } from "react";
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
import type { Checkpoint, CheckpointForecast, RouteOption, RouteResponse, RiskLevel } from "./types";
import { forecastAtOffset, formatForecastTime, loadWarnings } from "./weather";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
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

export default function App() {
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

  const selectedRoute = data
    ? data.routes.find((route) => route.id === (selectedId || data.recommendedRouteId)) || data.routes[0]
    : null;
  const activeCheckpoint = selectedRoute?.checkpoints.find(
    (checkpoint) => checkpoint.number === selectedCheckpoint?.number
      && selectedCheckpoint.routeId === selectedRoute.id,
  ) ?? null;
  const activeForecast = activeCheckpoint ? forecastFor(activeCheckpoint, forecastHour) : null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const departureDate = new Date(departure);
    if (!departure || Number.isNaN(departureDate.getTime())) {
      setError("Enter a valid departure date and time.");
      return;
    }
    const parsedLoadWeight = Number(loadWeight);
    if (!Number.isFinite(parsedLoadWeight) || parsedLoadWeight <= 0) {
      setError("Load weight must be a positive number of pounds.");
      return;
    }

    setLoading(true);
    setError("");
    setData(null);
    setSelectedCheckpoint(null);
    try {
      const response = await fetch(`${API_BASE}/api/routes/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origin,
          destination,
          departure: departureDate.toISOString(),
          loadWeight: parsedLoadWeight,
          intervalMiles,
        }),
      });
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
      </header>

      <aside className="sidebar">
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
