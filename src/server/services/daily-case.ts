// src/server/services/daily-case.ts

import { redis } from "@devvit/redis";
import type { HourlyCase } from "../../shared/data";
import { fallbackCase } from "../../shared/data";
import { generateCaseWithOpenAI } from "./openai";
import { log } from "../core/logger";

export type CaseSource = "gemini" | "openai" | "fallback";

function safeJsonParse(text: string): any | null {
    try {
        return JSON.parse(text);
    } catch {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start >= 0 && end > start) {
            try {
                return JSON.parse(text.slice(start, end + 1));
            } catch {
                return null;
            }
        }
        return null;
    }
}

function toDifficulty(x: any): "Easy" | "Medium" | "Hard" {
    const s = String(x ?? "").toLowerCase();
    if (s === "hard") return "Hard";
    if (s === "easy") return "Easy";
    return "Medium";
}

function normalizeCase(raw: any, hourLabel: string): HourlyCase | null {
    if (!raw || typeof raw !== "object") return null;

    const suspects = Array.isArray(raw.suspects) ? raw.suspects : [];
    const clues = Array.isArray(raw.clues) ? raw.clues : [];
    if (suspects.length !== 3 || clues.length !== 3) return null;

    const solutionIndex = Number(raw.solutionIndex);
    if (!Number.isFinite(solutionIndex) || solutionIndex < 0 || solutionIndex > 2) return null;

    const clean = (v: any) =>
        String(v ?? "")
            .replace(/[“”]/g, '"')
            .replace(/[‘’]/g, "'")
            .trim();

    return {
        id: clean(raw.id) || `${hourLabel}-ai-case`,
        hourLabel,
        title: clean(raw.title) || "Untitled Case",
        difficulty: toDifficulty(raw.difficulty),
        intro: clean(raw.intro) || "A case begins.",

        suspects: suspects.map((s: any, i: number) => ({
            name: clean(s?.name) || `Suspect ${i + 1}`,
            role: clean(s?.role) || "Unknown",
            alibi: clean(s?.alibi) || "No statement.",
        })),

        clues: clues.map((c: any, i: number) => ({
            id: clean(c?.id) || `c${i + 1}`,
            type: String(c?.type) === "Forensic" ? "Forensic" : "Witness",
            content: clean(c?.content) || "CLASSIFIED",
        })),

        solutionIndex,
        solutionLogic: clean(raw.solutionLogic) || "No explanation provided.",
        systemTruth: clean(raw.systemTruth) || "No truth provided.",
    };
}

async function writeCaseToCache(hourLabel: string, c: HourlyCase, source: CaseSource) {
    await redis.hSet(`case:${hourLabel}`, {
        json: JSON.stringify(c),
        source,
    });
}

async function writeAiError(hourLabel: string, provider: string, error: string) {
    await redis.hSet(`aierr:${hourLabel}`, {
        provider,
        error,
        ts: String(Date.now()),
    });
}

/**
 * Prevent API spam from /api/state polling
 *  - Only attempt to generate/upgrade once per cooldown window.
 */
async function acquireUpgradeLock(hourLabel: string, ttlSeconds: number): Promise<boolean> {
    const lockKey = `case:upgrade_lock:${hourLabel}`;
    const ok = await redis.set(lockKey, "1", { nx: true, ex: ttlSeconds });
    return ok === "OK";
}

async function isOpenAIDisabled(hourLabel: string): Promise<boolean> {
    const v = await redis.get(`openai:disabled:${hourLabel}`);
    return v === "1";
}

async function disableOpenAIForHour(hourLabel: string): Promise<void> {
    // 3600 sec is safe; hourLabel changes hourly anyway
    await redis.set(`openai:disabled:${hourLabel}`, "1", { ex: 3600 });
}

async function generateCaseWithGemini(apiKey: string, hourLabel: string, reqId?: string): Promise<HourlyCase | null> {
    // Use a stable Gemini model (avoid preview flakiness if you were using preview elsewhere)
    const model = "gemini-1.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const prompt = `
Return ONLY valid JSON (no markdown, no extra text) with this schema:

{
  "id": "string",
  "title": "string",
  "difficulty": "Easy|Medium|Hard",
  "intro": "string (1-2 sentences)",
  "suspects": [
    {"name":"string","role":"string","alibi":"string"},
    {"name":"string","role":"string","alibi":"string"},
    {"name":"string","role":"string","alibi":"string"}
  ],
  "clues": [
    {"id":"c1","type":"Forensic|Witness","content":"string"},
    {"id":"c2","type":"Forensic|Witness","content":"string"},
    {"id":"c3","type":"Forensic|Witness","content":"string"}
  ],
  "solutionIndex": 0|1|2,
  "solutionLogic":"string (2-3 sentences)",
  "systemTruth":"string"
}

Constraints:
- Exactly 3 suspects and 3 clues.
- Solvable from clues.
- Reddit/mod tools themed.
- Target window: ${hourLabel}
`.trim();

    const t0 = Date.now();
    log("info", "gemini.case.generate.start", { reqId, hourLabel, model });

    try {
        const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
            body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: {
                    // KEY CHANGE: force JSON output
                    responseMimeType: "application/json",
                    temperature: 0.9,
                    topP: 0.95,
                    maxOutputTokens: 900,
                },
            }),
        });

        const data = await resp.json().catch(() => null);

        if (!resp.ok) {
            const msg = data?.error?.message || `Gemini HTTP ${resp.status}`;
            log("warn", "gemini.case.generate.fail", { reqId, hourLabel, status: resp.status, ms: Date.now() - t0, error: msg });
            await writeAiError(hourLabel, "gemini", msg);
            return null;
        }

        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) {
            log("warn", "gemini.case.generate.empty", { reqId, hourLabel, ms: Date.now() - t0 });
            await writeAiError(hourLabel, "gemini", "empty_response");
            return null;
        }

        const parsed = safeJsonParse(String(text));
        const normalized = normalizeCase(parsed, hourLabel);

        log(normalized ? "info" : "warn", "gemini.case.generate.parse", {
            reqId,
            hourLabel,
            ms: Date.now() - t0,
            ok: Boolean(normalized),
        });

        if (!normalized) {
            await writeAiError(hourLabel, "gemini", "json_invalid_or_schema_mismatch");
        }

        return normalized;
    } catch (err) {
        log("error", "gemini.case.generate.error", { reqId, hourLabel, ms: Date.now() - t0, error: String(err) });
        await writeAiError(hourLabel, "gemini", String(err));
        return null;
    }
}

export async function getOrCreateHourlyCase(params: {
    hourLabel: string;
    geminiApiKey?: string | null;
    openaiApiKey?: string | null;
    reqId?: string;
}): Promise<{ hourlyCase: HourlyCase; caseSource: CaseSource }> {
    const { hourLabel, geminiApiKey, openaiApiKey, reqId } = params;

    const cacheKey = `case:${hourLabel}`;
    const cached = (await redis.hGetAll(cacheKey)) ?? {};
    const cachedJson = cached.json;
    const cachedSource = (cached.source as CaseSource | undefined) ?? "fallback";

    // If valid cache exists, return it (maybe upgrade fallback if allowed)
    if (cachedJson) {
        try {
            const parsed = JSON.parse(String(cachedJson));
            const normalized = normalizeCase(parsed, hourLabel);
            if (normalized) {
                log("info", "case.cache.hit", { reqId, hourLabel, cachedSource });

                // Upgrade fallback -> AI, but not spammy
                if (cachedSource === "fallback" && (geminiApiKey || openaiApiKey)) {
                    const locked = await acquireUpgradeLock(hourLabel, 120);
                    if (!locked) {
                        log("info", "case.cache.upgrade.skipped_locked", { reqId, hourLabel });
                        return { hourlyCase: normalized, caseSource: cachedSource };
                    }

                    log("info", "case.cache.upgrade.attempt", { reqId, hourLabel, hasGemini: !!geminiApiKey, hasOpenAI: !!openaiApiKey });

                    if (geminiApiKey) {
                        const g = await generateCaseWithGemini(geminiApiKey, hourLabel, reqId);
                        if (g) {
                            await writeCaseToCache(hourLabel, g, "gemini");
                            log("info", "case.cache.upgrade.ok", { reqId, hourLabel, provider: "gemini" });
                            return { hourlyCase: g, caseSource: "gemini" };
                        }
                    }

                    // OpenAI only if not disabled and key exists
                    if (openaiApiKey && !(await isOpenAIDisabled(hourLabel))) {
                        const o = await generateCaseWithOpenAI({ apiKey: openaiApiKey, hourLabel, reqId });
                        if (o.ok) {
                            const parsed2 = safeJsonParse(o.text);
                            const normalized2 = normalizeCase(parsed2, hourLabel);
                            if (normalized2) {
                                await writeCaseToCache(hourLabel, normalized2, "openai");
                                log("info", "case.cache.upgrade.ok", { reqId, hourLabel, provider: "openai" });
                                return { hourlyCase: normalized2, caseSource: "openai" };
                            }
                            await writeAiError(hourLabel, "openai", "json_invalid_or_schema_mismatch");
                        } else {
                            await writeAiError(hourLabel, "openai", o.error);
                            if (o.error.toLowerCase().includes("quota") || o.error.includes("429")) {
                                await disableOpenAIForHour(hourLabel);
                                log("warn", "openai.disabled.for_hour", { reqId, hourLabel });
                            }
                        }
                    } else if (openaiApiKey) {
                        log("info", "openai.skipped.disabled", { reqId, hourLabel });
                    }
                }

                return { hourlyCase: normalized, caseSource: cachedSource };
            }
        } catch {
            log("warn", "case.cache.bad", { reqId, hourLabel });
        }
    } else {
        log("info", "case.cache.miss", { reqId, hourLabel });
    }

    // No valid cache -> generate now (also lock to avoid stampedes)
    const locked = await acquireUpgradeLock(hourLabel, 120);
    if (!locked) {
        // If another request is generating, serve fallback immediately (fast UX)
        const fbFast = fallbackCase(hourLabel);
        return { hourlyCase: fbFast, caseSource: "fallback" };
    }

    if (geminiApiKey) {
        const g = await generateCaseWithGemini(geminiApiKey, hourLabel, reqId);
        if (g) {
            await writeCaseToCache(hourLabel, g, "gemini");
            log("info", "case.create.ok", { reqId, hourLabel, provider: "gemini" });
            return { hourlyCase: g, caseSource: "gemini" };
        }
    }

    if (openaiApiKey && !(await isOpenAIDisabled(hourLabel))) {
        const o = await generateCaseWithOpenAI({ apiKey: openaiApiKey, hourLabel, reqId });
        if (o.ok) {
            const parsed = safeJsonParse(o.text);
            const normalized = normalizeCase(parsed, hourLabel);
            if (normalized) {
                await writeCaseToCache(hourLabel, normalized, "openai");
                log("info", "case.create.ok", { reqId, hourLabel, provider: "openai" });
                return { hourlyCase: normalized, caseSource: "openai" };
            }
            await writeAiError(hourLabel, "openai", "json_invalid_or_schema_mismatch");
        } else {
            await writeAiError(hourLabel, "openai", o.error);
            if (o.error.toLowerCase().includes("quota") || o.error.includes("429")) {
                await disableOpenAIForHour(hourLabel);
                log("warn", "openai.disabled.for_hour", { reqId, hourLabel });
            }
        }
    }

    const fb = fallbackCase(hourLabel);
    await writeCaseToCache(hourLabel, fb, "fallback");
    log("warn", "case.create.fallback", { reqId, hourLabel });
    return { hourlyCase: fb, caseSource: "fallback" };
}
