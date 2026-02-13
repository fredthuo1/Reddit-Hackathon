// src/server/routes/api-state.ts

import type { Express } from "express";
import { context, settings } from "@devvit/web/server";
import { redis } from "@devvit/redis";
import { hourLabelFromDate } from "../../shared/data";
import { getOrCreateHourlyCase } from "../services/daily-case";
import { log, mkReqId } from "../core/logger";

const CLUE2_QUESTIONS = 6;
const CLUE3_QUESTIONS = 12;

function unlockedFromQuestions(qcount: number): number {
    if (qcount >= CLUE3_QUESTIONS) return 3;
    if (qcount >= CLUE2_QUESTIONS) return 2;
    return 1;
}

function normalizeKey(raw: unknown): string {
    const s = String(raw ?? "").trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1).trim();
    }
    return s;
}

function rankFromSolved(solved: number): string {
    if (solved >= 10) return "Chief Detective";
    if (solved >= 5) return "Inspector";
    if (solved >= 2) return "Investigator";
    return "Rookie";
}

export function registerStateRoute(app: Express) {
    app.get("/api/state", async (req, res) => {
        const reqId = mkReqId("state");
        const t0 = Date.now();

        try {
            const hourLabel = hourLabelFromDate(new Date());
            const user = (context.userName ?? "anonymous").toLowerCase();

            const geminiApiKey = normalizeKey(await settings.get("GEMINI_API_KEY"));
            const openaiApiKey = normalizeKey(await settings.get("OPENAI_API_KEY"));
            const aiEnabled = Boolean(geminiApiKey || openaiApiKey);

            log("info", "state.start", { reqId, hourLabel, user, aiEnabled, hasGemini: !!geminiApiKey, hasOpenAI: !!openaiApiKey });

            const { hourlyCase, caseSource } = await getOrCreateHourlyCase({
                hourLabel,
                geminiApiKey: geminiApiKey || null,
                openaiApiKey: openaiApiKey || null,
                reqId,
            });

            const playersThisHour = await redis.hLen(`players:${hourLabel}`);

            const qtRaw = await redis.hGet(`qcount:${hourLabel}`, "total");
            const questionsThisHour = qtRaw == null ? 0 : Number(qtRaw);

            const unlockedClues = unlockedFromQuestions(questionsThisHour);

            const lbKey = `lb:${hourLabel}`;
            const top = await redis.zRange(lbKey, 0, 9, { by: "rank" });
            const leaderboardTop10 = (top ?? []).map((x) => ({ user: x.member, score: x.score }));

            const stats = (await redis.hGetAll(`stats:${user}`)) ?? {};
            const casesPlayed = Number(stats.casesPlayed ?? 0);
            const casesSolved = Number(stats.casesSolved ?? 0);
            const totalQuestions = Number(stats.totalQuestions ?? 0);
            const bestQuestions = stats.bestQuestions != null ? Number(stats.bestQuestions) : null;

            const yourScore = await redis.zScore(lbKey, user);
            const yourRank = yourScore == null ? null : await redis.zRank(lbKey, user);

            const aierr = (await redis.hGetAll(`aierr:${hourLabel}`)) ?? {};

            log("info", "state.ok", { reqId, hourLabel, caseSource, ms: Date.now() - t0 });

            res.json({
                hourLabel,
                aiEnabled,
                caseSource,
                thresholds: { clue2Questions: CLUE2_QUESTIONS, clue3Questions: CLUE3_QUESTIONS },

                playersThisHour,
                questionsThisHour,
                unlockedClues,

                hourlyCase,

                leaderboardTop10,

                you: {
                    user,
                    casesPlayed,
                    casesSolved,
                    totalQuestions,
                    bestQuestions,
                    rank: rankFromSolved(casesSolved),
                    leaderboard: {
                        score: yourScore == null ? null : Number(yourScore),
                        rank: yourRank == null ? null : Number(yourRank) + 1,
                    },
                },

                // Debug info (safe — no secrets). You can optionally show it in UI later.
                debug: req.query?.debug ? aierr : undefined,
            });
        } catch (err) {
            log("error", "state.error", { reqId, ms: Date.now() - t0, error: String(err) });
            res.status(500).json({ error: "state_failed" });
        }
    });
}
