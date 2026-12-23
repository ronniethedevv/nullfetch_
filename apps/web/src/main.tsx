import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startPointerLight } from "./lib/pointer-light.ts";
import { Root } from "./Root.tsx";
import "./styles.css";

const container = document.getElementById("root");
if (container === null) throw new Error("#root is missing from the page");

createRoot(container).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
startPointerLight();
