// src/server/core/logger.ts

export type LogLevel = "debug" | "info" | "warn" | "error";

function nowIso() {
    return new Date().toISOString();
}

function safeValue(v: unknown) {
    // avoid accidentally printing secrets
    if (typeof v === "string") {
        if (v.startsWith("sk-")) return "sk-***";
        if (v.includes("AIza")) return "AIza***";
        if (v.length > 300) return v.slice(0, 300) + "…";
    }
    return v;
}

function sanitize(obj: Record<string, unknown> = {}) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = safeValue(v);
    return out;
}

export function log(level: LogLevel, event: string, fields: Record<string, unknown> = {}) {
    const payload = {
        ts: nowIso(),
        level,
        event,
        ...sanitize(fields),
    };

    const line = JSON.stringify(payload);

    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
}

export function mkReqId(prefix = "req") {
    return `${prefix}_${Math.random().toString(36).slice(2, 8)}_${Date.now().toString(36)}`;
}
