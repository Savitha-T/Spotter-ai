import { describe, expect, it } from "vitest";
import type { Checkpoint } from "./types";
import { forecastAtOffset, formatForecastTime, loadWarnings } from "./weather";

const checkpoint: Checkpoint = {
  number: 1,
  longitude: -87,
  latitude: 41,
  mile: 0,
  distanceFromOriginMiles: 0,
  eta: "2026-12-15T12:00:00Z",
  risk: "Low",
  riskScore: 1,
  weather: { temperature: 40, rain: 0, snow: 0, wind: 10 },
  forecast: [
    {
      offsetHours: 0,
      timestamp: "2026-12-15T12:00:00Z",
      weather: { temperature: 40, rain: 0, snow: 0, wind: 10 },
      risk: "Low",
      riskScore: 1,
    },
    {
      offsetHours: 48,
      timestamp: "2026-12-17T12:00:00Z",
      weather: { temperature: 30, rain: 0.6, snow: 0, wind: 50 },
      risk: "No Travel",
      riskScore: 5,
    },
  ],
};

describe("forecast data helpers", () => {
  it("selects only the exact requested forecast timestamp", () => {
    expect(forecastAtOffset(checkpoint, 0)?.timestamp).toBe("2026-12-15T12:00:00Z");
    expect(forecastAtOffset(checkpoint, 48)?.risk).toBe("No Travel");
    expect(forecastAtOffset(checkpoint, 24)).toBeNull();
    expect(forecastAtOffset(checkpoint, 49)).toBeNull();
  });

  it("formats the actual timestamp and load-rule warnings", () => {
    expect(formatForecastTime("invalid")).toBe("Forecast time unavailable");
    expect(loadWarnings(34.99, 50000)).toHaveLength(0);
    expect(loadWarnings(35, 40000)).toHaveLength(0);
    expect(loadWarnings(35, 40001)).toHaveLength(1);
    expect(loadWarnings(44.99, 40001)).toHaveLength(1);
    expect(loadWarnings(45, 30000)).toHaveLength(0);
    expect(loadWarnings(45, 30001)).toHaveLength(1);
    expect(loadWarnings(54.99, 30001)).toHaveLength(1);
    expect(loadWarnings(55, 1)).toHaveLength(1);
    expect(loadWarnings(null, 50000)).toHaveLength(0);
  });
});
