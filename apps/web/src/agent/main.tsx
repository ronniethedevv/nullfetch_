import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startPointerLight } from "../lib/pointer-light.ts";
import { Console } from "./Console.tsx";
import "../styles.css";

/**
 * The console's own entry.
 *
 * It deliberately does not mount `Providers`: no wallet, no query cache and no FHE SDK. An agent
 * calling a paid API has none of those, and neither should the page that demonstrates it.
 */
const container = document.getElementById("root");
if (container === null) throw new Error("#root is missing from the page");

createRoot(container).render(
  <StrictMode>
    <Console />
  </StrictMode>,
);
startPointerLight();
