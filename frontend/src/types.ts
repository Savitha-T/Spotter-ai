export type Risk = "Low" | "Moderate" | "High" | "Severe" | "No Travel";
export type RiskLevel = Risk | "Unavailable" | null;

export interface Weather {
  temperature: number;
  rain: number;
  snow: number;
  wind: number;
}

export interface CheckpointForecast {
  offsetHours: number;
  timestamp: string;
  weather: Weather | null;
  risk: Exclude<RiskLevel, null>;
  riskScore: number | null;
}

export interface Checkpoint {
  number: number;
  longitude: number;
  latitude: number;
  mile: number;
  distanceFromOriginMiles: number;
  eta: string;
  risk: RiskLevel;
  riskScore: number | null;
  weather: Weather | null;
  forecast: CheckpointForecast[];
}

export interface RouteOption {
  id: string;
  name: string;
  coordinates: [number, number][];
  distanceMiles: number;
  durationMinutes: number;
  departure: string;
  eta: string;
  checkpoints: Checkpoint[];
  severeMiles: number;
  highMiles: number;
  noTravelMiles: number;
  unavailableMiles: number;
  lowMiles: number;
  moderateMiles: number;
  weatherComplete: boolean;
  hasNoTravel: boolean;
  safe: boolean;
  averageRisk: number | null;
}

export interface RouteResponse {
  recommendedRouteId: string | null;
  routes: RouteOption[];
  weatherProvider: string;
  weatherHazardCombination: string;
}

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  name: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

export interface SavedTrip {
  id: number;
  origin: string;
  destination: string;
  departure: string;
  loadWeight: number;
  intervalMiles: number;
  recommendedRouteId: string | null;
  recommendedRouteName: string;
  distanceMiles: number | null;
  durationMinutes: number | null;
  safe: boolean;
  createdAt: string;
}

export type SidebarTab = "planner" | "trips" | "rules" | "account";
