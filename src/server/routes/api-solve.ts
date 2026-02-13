// src/server/routes/api-solve.ts

import type { Express } from "express";
import { context } from "@devvit/web/server";
import { redis } from "@devvit/redis";
import { hourLabelFromDate } from "../../shared/data";
import { log, mkReqId } from "../core/logger";

export function registerSolveRoute(app: Express) {
    app.post("/api/solve", async (req, res) => {
        const reqId = mkReqId("solve");
        const t0 = Date.now();

        try {
            const user = (context.userName ?? "anonymous").toLowerCase();
            const hourLabel = hourLabelFromDate(new Date());

            const questionsUsed = Number(req.body?.questionsUsed ?? 0);
            if (!Number.isFinite(questionsUsed) || questionsUsed <= 0) {
                log("warn", "solve.invalid", { reqId, user, hourLabel, questionsUsed });
                res.status(400).json({ ok: false, error: "invalid_questionsUsed" });
                return;
            }

            log("info", "solve.start", { reqId, user, hourLabel, questionsUsed });

            // prevent double-solve counting this hour
            const already = await redis.hSetNX(`solved:${hourLabel}`, user, "1");
            if (already !== 1) {
                log("info", "solve.duplicate", { reqId, user, hourLabel });
                res.json({ ok: true, duplicate: true });
                return;
            }

            await redis.hIncrBy(`stats:${user}`, "casesSolved", 1);

            // Leaderboard: lower is better, but Redis ZSET is high-is-better by default,
            // so store negative questionsUsed as score.
            const score = -Math.abs(questionsUsed);
            await redis.zAdd(`lb:${hourLabel}`, { member: user, score });

            // Best questions (minimum)
            const bestRaw = await redis.hGet(`stats:${user}`, "bestQuestions");
            const best = bestRaw == null ? null : Number(bestRaw);
            if (best == null || questionsUsed < best) {
                await redis.hSet(`stats:${user}`, { bestQuestions: String(questionsUsed) });
            }

            log("info", "solve.ok", { reqId, user, hourLabel, score, ms: Date.now() - t0 });
            res.json({ ok: true });
        } catch (err) {
            log("error", "solve.error", { reqId, ms: Date.now() - t0, error: String(err) });
            res.status(500).json({ ok: false });
        }
    });
}
