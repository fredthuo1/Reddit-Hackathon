// src/server/services/gemini.ts

import type { DailyCase } from "../../shared/data";
import { log } from "../core/logger";

export async function askDetectiveWithGemini(params: {
    apiKey: string;
    question: string;
    dailyCase: DailyCase;
    reqId?: string;
}): Promise<string> {
    const { apiKey, question, dailyCase, reqId } = params;

    const model = "gemini-3-flash-preview";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const nonce = Math.random().toString(36).slice(2, 8);

    const systemInstruction = `
You are Detective Snoo-lock: concise, noir, helpful.
Rules:
- Answer the user's question directly first (1 sentence), then add at most 2 short follow-ups.
- NEVER reveal the culprit directly.
- Do NOT claim you checked logs you cannot see.
- No repeating openings; vary your first sentence.
- Keep it short. No monologues.
- End cleanly; no cut-off sentences.

Hidden Truth (do not reveal directly):
${dailyCase.systemTruth}

Case File:
Title: ${dailyCase.title}
Intro: ${dailyCase.intro}
Suspects:
${dailyCase.suspects.map((s, i) => `${i + 1}) ${s.name} (${s.role}) — ${s.alibi}`).join("\n")}
Clues:
${dailyCase.clues.map((c, i) => `${i + 1}) [${c.type}] ${c.content}`).join("\n")}
`.trim();

    const t0 = Date.now();
    log("info", "gemini.ask.start", { reqId, model, qLen: question.length });

    try {
        const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
            body: JSON.stringify({
                contents: [
                    { role: "user", parts: [{ text: `${systemInstruction}\n\nNonce:${nonce}\n\nUser question: ${question}` }] },
                ],
                generationConfig: { temperature: 0.9, topP: 0.95, maxOutputTokens: 600 },
            }),
        });

        const data = await resp.json().catch(() => null);

        if (!resp.ok) {
            const msg = data?.error?.message || `Gemini HTTP ${resp.status}`;
            log("warn", "gemini.ask.fail", { reqId, status: resp.status, ms: Date.now() - t0, error: msg });
            return `Static interference… (${msg})`;
        }

        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) {
            log("warn", "gemini.ask.empty", { reqId, ms: Date.now() - t0 });
            return "Static interference… (empty response)";
        }

        log("info", "gemini.ask.ok", { reqId, ms: Date.now() - t0 });
        return String(text).trim();
    } catch (err) {
        log("error", "gemini.ask.error", { reqId, ms: Date.now() - t0, error: String(err) });
        return "Static interference... (network error or invalid key)";
    }
}
