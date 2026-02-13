// src/server/index.ts

import express from "express";
import { createServer, getServerPort, reddit, context } from "@devvit/web/server";

import { registerAskRoute } from "./routes/api-ask";
import { registerStateRoute } from "./routes/api-state";
import { registerSolveRoute } from "./routes/api-solve";

const app = express();
app.use(express.json());

// Public API routes used by the WebView
registerAskRoute(app);
registerStateRoute(app);
registerSolveRoute(app);

// Internal endpoints required by devvit.json
app.post("/internal/menu/post-create", async (_req, res) => {
    try {
        const subredditName = context.subredditName;
        await reddit.submitCustomPost({
            subredditName,
            title: "Mafia Detective",
            entry: "default",
            postData: {},
        });
        res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ ok: false });
    }
});

app.post("/internal/menu/example-form", async (_req, res) => {
    res.json({ ok: true });
});

app.post("/internal/form/example-submit", async (_req, res) => {
    res.json({ ok: true });
});

app.post("/internal/triggers/on-app-install", async (_req, res) => {
    res.json({ ok: true });
});

// Start Devvit web server
const server = createServer(app);
server.on("error", (e) => console.error(`server error; ${(e as Error).stack}`));
server.listen(getServerPort());
