import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { startPointerLight } from "./lib/pointer-light.ts";
import { Providers } from "./providers.tsx";
import "./styles.css";

const container = document.getElementById("root");
if (container === null) throw new Error("#root is missing from the page");

createRoot(container).render(
  <StrictMode>
    <Providers>
      <App />
    </Providers>
  </StrictMode>,
);
startPointerLight();
