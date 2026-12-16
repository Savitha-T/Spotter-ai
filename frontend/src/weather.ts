import type { Checkpoint, CheckpointForecast } from "./types";

export function forecastAtOffset(
  checkpoint: Checkpoint,
  offsetHours: number,
): CheckpointForecast | null {
  if (!Number.isInteger(offsetHours) || offsetHours < 0 || offsetHours > 48) return null;
  return checkpoint.forecast.find((item) => item.offsetHours === offsetHours) ?? null;
}

export function formatForecastTime(timestamp: string | null): string {
  if (!timestamp) return "Forecast time unavailable";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Forecast time unavailable";
  return date.toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

export function loadWarnings(windMph: number | null, loadWeight: number): string[] {
  if (windMph === null || !Number.isFinite(windMph)) return [];
  if (windMph >= 55) return ["Wind is at least 55 mph: no travel for any load."];
  if (windMph >= 45 && loadWeight > 30000) return ["Wind is 45–54 mph with a load over 30,000 lb: no travel."];
  if (windMph >= 35 && windMph < 45 && loadWeight > 40000) {
    return ["Wind is 35–44 mph with a load over 40,000 lb: severe risk."];
  }
  return [];
}
