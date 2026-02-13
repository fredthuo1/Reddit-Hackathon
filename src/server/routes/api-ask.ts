// src/server/routes/api-ask.ts

import type { Express } from "express";
import { settings, context } from "@devvit/web/server";
import { redis } from "@devvit/redis";
import { hourLabelFromDate } from "../../shared/data";
import { askDetectiveWithGemini } from "../services/gemini";
import { getOrCreateHourlyCase } from "../services/daily-case";
import type { HourlyCase } from "../../shared/data";
import { log, mkReqId } from "../core/logger";

function normalizeKey(raw: unknown): string {
    const s = String(raw ?? "").trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1).trim();
    }
    return s;
}

type OpenAIResponse = any;

function extractTextFromResponsesApi(resp: OpenAIResponse): string {
    if (typeof resp?.output_text === "string" && resp.output_text.trim()) return resp.output_text.trim();

    const out = resp?.output;
    if (!Array.isArray(out)) return "";

    const chunks: string[] = [];
    for (const item of out) {
        const content = item?.content;
        if (!Array.isArray(content)) continue;
        for (const c of content) {
            const t = c?.text;
            if (typeof t === "string" && t.trim()) chunks.push(t);
        }
    }
    return chunks.join("\n").trim();
}

async function askDetectiveWithOpenAI(params: { apiKey: string; question: string; hourlyCase: HourlyCase; reqId?: string }): Promise<string> {
    const { apiKey, question, hourlyCase, reqId } = params;

    const url = "https://api.openai.com/v1/responses";
    const nonce = Math.random().toString(36).slice(2, 8);

    const systemInstruction = `
You are Detective Snoo-lock: concise, noir, helpful.
Rules:
- Answer the user's question directly first (1 sentence), then add at most 2 short follow-ups.
- NEVER reveal the culprit directly.
- Vary openings. No filler. Keep it short.

Hidden Truth (do not reveal directly):
${hourlyCase.systemTruth}

Case File:
Title: ${hourlyCase.title}
Intro: ${hourlyCase.intro}
Suspects:
${hourlyCase.suspects.map((s, i) => `${i + 1}) ${s.name} (${s.role}) — ${s.alibi}`).join("\n")}
Clues:
${hourlyCase.clues.map((c, i) => `${i + 1}) [${c.type}] ${c.content}`).join("\n")}
`.trim();

    const t0 = Date.now();
    log("info", "openai.ask.start", { reqId, model: "gpt-4o-mini", qLen: question.length });

    try {
        const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({
                model: "gpt-4o-mini",
                input: [
                    { role: "system", content: [{ type: "input_text", text: systemInstruction }] },
                    { role: "user", content: [{ type: "input_text", text: `Nonce:${nonce}\nUser question: ${question}` }] },
                ],
                temperature: 0.9,
                max_output_tokens: 500,
            }),
        });

        let data: any = null;
        try {
            data = await resp.json();
        } catch {
            data = null;
        }

        if (!resp.ok) {
            const msg = data?.error?.message || data?.message || `OpenAI request failed (${resp.status})`;
            log("warn", "openai.ask.fail", { reqId, status: resp.status, ms: Date.now() - t0, error: msg });
            return `Static on the line… (${msg})`;
        }

        const text = extractTextFromResponsesApi(data);
        log("info", "openai.ask.ok", { reqId, ms: Date.now() - t0 });
        return text || "Silence. Ask again, but sharper.";
    } catch (err) {
        log("error", "openai.ask.error", { reqId, ms: Date.now() - t0, error: String(err) });
        return "Static interference... (network error or invalid key)";
    }
}

function looksLikeGeminiFailure(answer: string): boolean {
    const s = (answer || "").toLowerCase();
    return (
        s.includes("static interference") ||
        s.includes("network error") ||
        s.includes("invalid key") ||
        s.includes("request failed") ||
        s.includes("quota") ||
        s.includes("rate limit") ||
        s.includes("too many requests")
    );
}

export function registerAskRoute(app: Express) {
    app.post("/api/ask", async (req, res) => {
        const reqId = mkReqId("ask");
        const t0 = Date.now();

        try {
            const question = String(req.body?.question || "").trim();
            if (!question) {
                res.status(400).json({ answer: "Ask a real question, detective." });
                return;
            }

            const geminiApiKey = normalizeKey(await settings.get("GEMINI_API_KEY"));
            const openaiApiKey = normalizeKey(await settings.get("OPENAI_API_KEY"));

            const hourLabel = hourLabelFromDate(new Date());
            const user = (context.userName ?? "anonymous").toLowerCase();

            log("info", "ask.start", {
                reqId,
                hourLabel,
                user,
                qLen: question.length,
                hasGemini: !!geminiApiKey,
                hasOpenAI: !!openaiApiKey,
            });

            if (!geminiApiKey && !openaiApiKey) {
                log("warn", "ask.no_keys", { reqId });
                res.status(500).json({
                    answer: "Missing AI keys. Set GEMINI_API_KEY and/or OPENAI_API_KEY.",
                });
                return;
            }

            const { hourlyCase } = await getOrCreateHourlyCase({
                hourLabel,
                geminiApiKey: geminiApiKey || null,
                openaiApiKey: openaiApiKey || null,
                reqId,
            });

            // community stats
            await redis.hSetNX(`players:${hourLabel}`, user, "1");
            await redis.hIncrBy(`qcount:${hourLabel}`, "total", 1);
            await redis.hIncrBy(`stats:${user}`, "totalQuestions", 1);

            const dayKey = hourLabel.slice(0, 10); // YYYY-MM-DD
            const playedAdded = await redis.hSetNX(`played:${dayKey}`, user, "1");
            if (playedAdded === 1) await redis.hIncrBy(`stats:${user}`, "casesPlayed", 1);

            // 1) Gemini first
            let answer = "";
            let provider: "gemini" | "openai" | "none" = "none";

            if (geminiApiKey) {
                provider = "gemini";
                answer = await askDetectiveWithGemini({ apiKey: geminiApiKey, question, dailyCase: hourlyCase as any, reqId });
            }

            // 2) OpenAI fallback
            if (!answer || !geminiApiKey || looksLikeGeminiFailure(answer)) {
                if (openaiApiKey) {
                    provider = "openai";
                    const openaiAnswer = await askDetectiveWithOpenAI({ apiKey: openaiApiKey, question, hourlyCase, reqId });

                    if (openaiAnswer && !openaiAnswer.toLowerCase().includes("static interference")) {
                        answer = openaiAnswer;
                    } else if (!answer) {
                        answer = openaiAnswer;
                    }
                }
            }

            if (!answer) {
                provider = "none";
                answer = "HQ is down. Try again in a moment.";
            }

            log("info", "ask.ok", { reqId, provider, ms: Date.now() - t0 });
            res.json({ answer, provider });
        } catch (err) {
            log("error", "ask.error", { reqId, ms: Date.now() - t0, error: String(err) });
            res.status(500).json({ answer: "Something went wrong at headquarters." });
        }
    });
}
