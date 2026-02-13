// src/client/splash.tsx

import React from "react";
import ReactDOM from "react-dom/client";
import { requestExpandedMode } from "@devvit/web/client";
import "./index.css";

function Splash() {
    return (
        <div style={{ padding: 16, fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Arial" }}>
            <h2 style={{ margin: "0 0 8px 0" }}>🕵️ Mafia Detective</h2>
            <p style={{ marginTop: 0, opacity: 0.85 }}>
                A daily mystery. Interrogate suspects, find contradictions, then accuse.
            </p>

            <button
                style={{
                    padding: "10px 14px",
                    borderRadius: 10,
                    border: "1px solid rgba(255,255,255,0.2)",
                    background: "rgba(255,255,255,0.08)",
                    color: "white",
                    cursor: "pointer",
                }}
                onClick={async (e) => {
                    try {
                        // Expand to the "game" entrypoint (matches devvit.json entrypoints.game)
                        await requestExpandedMode(e.nativeEvent, "game");
                    } catch (err) {
                        console.error(err);
                    }
                }}
            >
                Play today’s case →
            </button>

            <div style={{ marginTop: 12, fontSize: 12, opacity: 0.7 }}>
                Tip: Ask yes/no questions. Look for what doesn’t add up.
            </div>
        </div>
    );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <Splash />
    </React.StrictMode>
);
