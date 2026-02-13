// src/server/services/openai.ts

import { log } from "../core/logger";

type OpenAIResponse = any;

function extractTextFromResponsesApi(resp: OpenAIResponse): string {
    if (typeof resp?.output_text === "string" && resp.output_text.trim()) {
        return resp.output_text.trim();
    }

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

export async function generateCaseWithOpenAI(params: {
    apiKey: string;
    hourLabel: string;
    reqId?: string;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const { apiKey, hourLabel, reqId } = params;

    const url = "https://api.openai.com/v1/responses";

    const prompt = `
Generate ONE short mystery case for a Reddit detective game.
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
  "systemTruth":"string (explicitly state culprit and why)"
}

Constraints:
- Must be solvable from clues.
- Grounded in Reddit/mod tools/community behavior.
- Use plain ASCII quotes only.
- Target window: ${hourLabel}
`.trim();

    const t0 = Date.now();
    log("info", "openai.case.generate.start", { reqId, hourLabel, model: "gpt-4o-mini" });

    try {
        const resp = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                model: "gpt-4o-mini",
                input: prompt,
                temperature: 0.9,
                max_output_tokens: 900,
            }),
        });

        let data: any = null;
        try {
            data = await resp.json();
        } catch {
            data = null;
        }

        if (!resp.ok) {
            const msg = data?.error?.message || data?.message || `OpenAI HTTP ${resp.status}`;
            log("warn", "openai.case.generate.fail", {
                reqId,
                hourLabel,
                status: resp.status,
                ms: Date.now() - t0,
                error: msg,
            });
            return { ok: false, error: msg };
        }

        const text = extractTextFromResponsesApi(data);
        if (!text) {
            log("warn", "openai.case.generate.empty", { reqId, hourLabel, ms: Date.now() - t0 });
            return { ok: false, error: "OpenAI returned empty output" };
        }

        log("info", "openai.case.generate.ok", { reqId, hourLabel, ms: Date.now() - t0 });
        return { ok: true, text };
    } catch (err) {
        log("error", "openai.case.generate.error", {
            reqId,
            hourLabel,
            ms: Date.now() - t0,
            error: String(err),
        });
        return { ok: false, error: "OpenAI network error" };
    }
}
