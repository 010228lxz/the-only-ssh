import React from "react";
import { createRoot } from "react-dom/client";
import "./glass-ui.css";
import StorageSetup from "./components/StorageSetup";
import App from "./App";
import FloatingTerminal from "./components/FloatingTerminal";
import { isDetached } from "./floating";
import { initTheme } from "./theme";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import "./desktop.css";
import "./appearance.css";
import "./liquid.css";
import "./components/monitor.css";
import "./components/library.css";
import "./forms.css";
import "./welcome.css";
import "./compact.css";

initTheme();

createRoot(document.getElementById("root")!).render(
  isDetached ? <FloatingTerminal /> : <StorageSetup><React.StrictMode>
    <App />
  </React.StrictMode></StorageSetup>
);
