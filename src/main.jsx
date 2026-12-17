import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import "./styles/fonts.css";
import "./styles/global.css";
import { AppRoot } from "./app/AppRoot";
import { openLocalDb } from "./db";

registerSW({ immediate: true });
openLocalDb().catch((error) => console.error("local db open failed", error));

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <AppRoot />
  </StrictMode>
);
