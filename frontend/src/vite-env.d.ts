/// <reference types="vite/client" />

import "@react-leaflet/core";

declare module "@react-leaflet/core" {
  interface CircleMarkerProps {
    "aria-label"?: string;
  }
}
