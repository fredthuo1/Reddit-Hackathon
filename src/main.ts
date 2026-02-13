// src/main.ts
import { Devvit, SettingScope } from "@devvit/public-api";

/**
 * IMPORTANT:
 * This is your blocks entry (declared in devvit.json).
 * Settings MUST be registered here for `devvit settings set <KEY>` to work.
 */
Devvit.configure({
    redditAPI: true,
    http: true,
    redis: true,
});

Devvit.addSettings([
    {
        type: "string",
        name: "GEMINI_API_KEY",
        label: "Gemini API Key",
        scope: SettingScope.App,
        isSecret: true,
    },
    {
        type: "string",
        name: "OPENAI_API_KEY",
        label: "OpenAI API Key",
        scope: SettingScope.App,
        isSecret: true,
    },
]);

export default Devvit;
