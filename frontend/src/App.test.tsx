import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import L from "leaflet";
import type { CheckpointForecast, RouteOption, RouteResponse } from "./types";
import App from "./App";

const map = { fitBounds: vi.fn(), removeLayer: vi.fn() };

vi.mock("react-leaflet", async () => {
  const ReactModule = await import("react");
  return {
    MapContainer: ({ children }: { children: React.ReactNode }) => ReactModule.createElement("div", { "data-testid": "map" }, children),
    TileLayer: () => null,
    Polyline: ({ eventHandlers }: { eventHandlers?: { click?: () => void } }) =>
      ReactModule.createElement("div", { onClick: eventHandlers?.click, "data-testid": "route-line" }),
    CircleMarker: ({
      children,
      eventHandlers,
      "aria-label": label,
    }: {
      children: React.ReactNode;
      eventHandlers?: { click?: () => void };
      "aria-label"?: string;
    }) => ReactModule.createElement(
      "div",
      null,
      ReactModule.createElement("button", { onClick: eventHandlers?.click, "aria-label": label }, "Marker"),
      children,
    ),
    Popup: ({ children }: { children: React.ReactNode }) => ReactModule.createElement("div", null, children),
    useMap: () => map,
  };
});

vi.mock("leaflet.heat", () => ({}));
vi.mock("leaflet", () => ({
  default: {
    latLngBounds: vi.fn(() => ({})),
    heatLayer: vi.fn(() => ({ addTo: vi.fn() })),
  },
}));

function route(
  id: string,
  name: string,
  departure: string,
  eta: string,
  windAtHourOne: number,
  overrides: Partial<RouteOption> = {},
): RouteOption {
  const forecast: CheckpointForecast[] = Array.from({ length: 49 }, (_, offsetHours) => {
    if (offsetHours === 2 && id === "route-1") {
      return {
        offsetHours,
        timestamp: new Date(Date.parse("2026-12-15T12:00:00Z") + offsetHours * 3600000).toISOString(),
        weather: null,
        risk: "Unavailable",
        riskScore: null,
      };
    }
    const wind = offsetHours === 1 ? windAtHourOne : 10;
    const risk: CheckpointForecast["risk"] = wind >= 55
      ? "No Travel"
      : wind >= 45
        ? "Severe"
        : wind >= 35
          ? "High"
          : wind >= 25
            ? "Moderate"
            : "Low";
    const riskScore = risk === "No Travel"
      ? 5
      : risk === "Severe"
        ? 4
        : risk === "High"
          ? 3
          : risk === "Moderate"
            ? 2
            : 1;
    return {
      offsetHours,
      timestamp: new Date(Date.parse("2026-12-15T12:00:00Z") + offsetHours * 3600000).toISOString(),
      weather: { temperature: 40, rain: 0, snow: 0, wind },
      risk,
      riskScore,
    };
  });
  return {
    id,
    name,
    coordinates: [[-87, 41], [-86, 42]],
    distanceMiles: 80,
    durationMinutes: 90,
    departure,
    eta,
    checkpoints: [{
      number: 1,
      longitude: -87,
      latitude: 41,
      mile: 0,
      distanceFromOriginMiles: 0,
      eta: departure,
      risk: "Low",
      riskScore: 1,
      weather: forecast[0].weather,
      forecast,
    }],
    severeMiles: 0,
    highMiles: 0,
    noTravelMiles: 0,
    unavailableMiles: 0,
    lowMiles: 80,
    moderateMiles: 0,
    weatherComplete: true,
    hasNoTravel: false,
    safe: true,
    averageRisk: 1,
    ...overrides,
  };
}

const responseData: RouteResponse = {
  recommendedRouteId: "route-1",
  weatherProvider: "Open-Meteo",
  weatherHazardCombination: "Highest risk wins",
  routes: [
    route("route-1", "Route Option 1", "2026-12-15T12:00:00Z", "2026-12-15T13:30:00Z", 50),
    route("route-2", "Route Option 2", "2026-12-15T12:00:00Z", "2026-12-15T14:00:00Z", 10),
    route("route-3", "Route Option 3", "2026-12-15T12:00:00Z", "2026-12-15T14:30:00Z", 10),
  ],
};

const testUser = { id: 1, username: "driver01", email: "driver01@fleet.com", name: "Alex Rivera" };

function mockApiFetch(options: {
  routesResponse?: { ok: boolean; status?: number; body: unknown };
  trips?: Array<Record<string, unknown>>;
} = {}) {
  const routesResp = options.routesResponse ?? { ok: true, status: 200, body: responseData };
  let savedTrips = [...(options.trips ?? [])];

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.endsWith("/api/auth/me/")) {
      return { ok: true, status: 200, json: async () => ({ user: testUser }) };
    }
    if (url.endsWith("/api/auth/login/") || url.endsWith("/api/auth/register/")) {
      return { ok: true, status: 200, json: async () => ({ token: "test-token", user: testUser }) };
    }
    if (url.endsWith("/api/auth/logout/")) {
      return { ok: true, status: 200, json: async () => ({ status: "logged out" }) };
    }
    if (url.endsWith("/api/trips/") && method === "GET") {
      return { ok: true, status: 200, json: async () => ({ trips: savedTrips }) };
    }
    if (url.endsWith("/api/trips/") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const created = { id: 101, createdAt: "2026-12-18T10:00:00Z", ...body };
      savedTrips = [created, ...savedTrips];
      return { ok: true, status: 201, json: async () => ({ trip: created }) };
    }
    if (url.includes("/api/trips/") && method === "DELETE") {
      return { ok: true, status: 200, json: async () => ({ deleted: true }) };
    }
    return {
      ok: routesResp.ok,
      status: routesResp.status ?? (routesResp.ok ? 200 : 500),
      json: async () => routesResp.body,
    };
  });
}

describe("route dashboard interactions", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem("spotter_auth_token", "test-token");
    vi.stubGlobal("fetch", mockApiFetch());
  });

  it("requires login before showing the dashboard and signs in cleanly", async () => {
    localStorage.clear();
    render(<App />);
    expect(screen.getByText("Dispatcher & driver sign in")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find safest routes" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Username or email"), { target: { value: "driver01" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret123" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("button", { name: "Find safest routes" })).toBeTruthy();
    expect(screen.getByText("Alex Rivera")).toBeTruthy();
  });

  it("switches left navigation rail tabs, saves a trip, views risk rules, and signs out", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Find safest routes" });

    fireEvent.click(screen.getByRole("button", { name: "Find safest routes" }));
    await waitFor(() => expect(screen.getByText("Route risk comparison")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Save trip to history" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Saved to trip history" })).toBeTruthy());

    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    fireEvent.click(within(nav).getByRole("button", { name: /Saved/ }));
    expect(await screen.findByText("Load & check weather")).toBeTruthy();

    fireEvent.click(within(nav).getByRole("button", { name: "Risk Rules" }));
    expect(screen.getByText("Base hazard thresholds")).toBeTruthy();
    expect(screen.getByText("Truck load-weight overrides")).toBeTruthy();

    fireEvent.click(within(nav).getByRole("button", { name: "Account" }));
    expect(screen.getByText("@driver01")).toBeTruthy();

    const sidebar = screen.getByRole("complementary");
    fireEvent.click(within(sidebar).getByRole("button", { name: "Sign out" }));
    expect(await screen.findByText("Dispatcher & driver sign in")).toBeTruthy();
  });

  it("shows loading, selects routes, opens checkpoint details, and updates with the forecast slider", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "Find safest routes" });
    fireEvent.click(screen.getByRole("button", { name: "Find safest routes" }));
    await waitFor(() => expect(screen.getByText("Route risk comparison")).toBeTruthy());
    expect(screen.getByText("Recommended", { selector: "span" })).toBeTruthy();

    const routeTwo = screen.getByText("Route Option 2").closest("button");
    expect(routeTwo).toBeTruthy();
    fireEvent.click(routeTwo!);
    expect(routeTwo!.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: /Checkpoint 1, Route Option 2/ }));
    expect(screen.getByText("Checkpoint 1 · mile 0.0")).toBeTruthy();
    expect(screen.getAllByText(/Risk: Low/).length).toBeGreaterThan(0);

    const slider = screen.getByRole("slider", { name: "Forecast hours from checkpoint ETA" });
    fireEvent.click(screen.getByRole("button", { name: /Checkpoint 1, Route Option 1/ }));
    expect(screen.getByText("Risk: Low")).toBeTruthy();

    fireEvent.change(slider, { target: { value: "1" } });
    expect(screen.getByText("+1h")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Risk: Severe")).toBeTruthy());
    const leafletWithHeat = L as typeof L & { heatLayer: ReturnType<typeof vi.fn> };
    expect(leafletWithHeat.heatLayer).toHaveBeenLastCalledWith(
      [[41, -87, 0.82]],
      expect.objectContaining({ maxZoom: 4, minOpacity: 0.45 }),
    );
    const heatCallsBeforeUnavailable = leafletWithHeat.heatLayer.mock.calls.length;

    fireEvent.change(slider, { target: { value: "2" } });
    expect(screen.getByText("+2h")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Risk: Unavailable")).toBeTruthy());
    expect(leafletWithHeat.heatLayer.mock.calls.length).toBe(heatCallsBeforeUnavailable);
  });

  it("shows a clear API error instead of hiding a failed route lookup", async () => {
    vi.stubGlobal("fetch", mockApiFetch({
      routesResponse: { ok: false, status: 502, body: { error: "Weather provider unavailable" } },
    }));
    render(<App />);
    await screen.findByRole("button", { name: "Find safest routes" });
    fireEvent.click(screen.getByRole("button", { name: "Find safest routes" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Weather provider unavailable");
  });

  it("displays Moderate, High, and No Travel risk labels and badge classes in checkpoint details", async () => {
    const riskResponse: RouteResponse = {
      ...responseData,
      routes: [
        route("route-1", "Route Option 1", "2026-12-15T12:00:00Z", "2026-12-15T13:30:00Z", 30),
        route("route-2", "Route Option 2", "2026-12-15T12:00:00Z", "2026-12-15T14:00:00Z", 40),
        route("route-3", "Route Option 3", "2026-12-15T12:00:00Z", "2026-12-15T14:30:00Z", 56),
      ],
    };
    vi.stubGlobal("fetch", mockApiFetch({
      routesResponse: { ok: true, body: riskResponse },
    }));

    render(<App />);
    await screen.findByRole("button", { name: "Find safest routes" });
    fireEvent.click(screen.getByRole("button", { name: "Find safest routes" }));
    await waitFor(() => expect(screen.getByText("Route risk comparison")).toBeTruthy());

    const slider = screen.getByRole("slider", { name: "Forecast hours from checkpoint ETA" });
    fireEvent.change(slider, { target: { value: "1" } });

    const cases: Array<{ markerName: RegExp; expectedText: string; expectedClass: string }> = [
      { markerName: /Checkpoint 1, Route Option 1/, expectedText: "Risk: Moderate", expectedClass: "risk-moderate" },
      { markerName: /Checkpoint 1, Route Option 2/, expectedText: "Risk: High", expectedClass: "risk-high" },
      { markerName: /Checkpoint 1, Route Option 3/, expectedText: "Risk: No Travel", expectedClass: "risk-no-travel" },
    ];

    for (const testCase of cases) {
      fireEvent.click(screen.getByRole("button", { name: testCase.markerName }));
      const riskLabel = await screen.findByText(testCase.expectedText);
      expect(riskLabel.className).toContain(testCase.expectedClass);
      expect(riskLabel.closest(".checkpoint-risk-badge")?.className).toContain(testCase.expectedClass);
    }
  });

  it("marks No Travel routes unsafe and shows no Recommended route when recommendedRouteId is null", async () => {
    const unsafeResponse: RouteResponse = {
      ...responseData,
      recommendedRouteId: null,
      routes: [
        route("route-1", "Route Option 1", "2026-12-15T12:00:00Z", "2026-12-15T13:30:00Z", 56, {
          safe: false,
          hasNoTravel: true,
          noTravelMiles: 80,
          lowMiles: 0,
          averageRisk: 5,
        }),
        route("route-2", "Route Option 2", "2026-12-15T12:00:00Z", "2026-12-15T14:00:00Z", 56, {
          safe: false,
          hasNoTravel: true,
          noTravelMiles: 80,
          lowMiles: 0,
          averageRisk: 5,
        }),
        route("route-3", "Route Option 3", "2026-12-15T12:00:00Z", "2026-12-15T14:30:00Z", 56, {
          safe: false,
          hasNoTravel: true,
          noTravelMiles: 80,
          lowMiles: 0,
          averageRisk: 5,
        }),
      ],
    };
    vi.stubGlobal("fetch", mockApiFetch({
      routesResponse: { ok: true, body: unsafeResponse },
    }));

    render(<App />);
    await screen.findByRole("button", { name: "Find safest routes" });
    fireEvent.click(screen.getByRole("button", { name: "Find safest routes" }));
    await waitFor(() => expect(screen.getByText("Route risk comparison")).toBeTruthy());

    expect(screen.getByText(/No route can be recommended as safe/)).toBeTruthy();
    expect(screen.queryByText("Recommended", { selector: "span" })).toBeNull();

    for (const optionName of ["Route Option 1", "Route Option 2", "Route Option 3"]) {
      const cardButton = screen.getByText(optionName).closest("button");
      expect(cardButton).toBeTruthy();
      expect(cardButton!.className).toContain("unsafe");
      const badge = cardButton!.querySelector(".unsafe-badge");
      expect(badge?.textContent).toBe("No Travel");
    }
  });
});
