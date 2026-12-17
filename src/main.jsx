import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";
import PwaInstall from "./PwaInstall.jsx";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
    <PwaInstall />
  </React.StrictMode>
);