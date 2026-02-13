// src/shared/data.ts

export type ClueType = "Forensic" | "Witness";

export type Suspect = {
    name: string;
    role: string;
    alibi: string;
};

export type Clue = {
    id: string;
    type: ClueType;
    content: string;
};

export type HourlyCase = {
    id: string; // unique-ish
    hourLabel: string; // "YYYY-MM-DD-HH"
    title: string;
    difficulty: "Easy" | "Medium" | "Hard";
    intro: string;

    suspects: Suspect[]; // exactly 3
    clues: Clue[]; // exactly 3

    solutionIndex: number; // 0..2
    solutionLogic: string;

    // internal truth for AI consistency
    systemTruth: string;
};

export function hourLabelFromDate(d: Date): string {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}-${hh}`;
}

export function fallbackCase(hourLabel: string): HourlyCase {
    return {
        id: `${hourLabel}-fallback`,
        hourLabel,
        title: "The Fallback File",
        difficulty: "Easy",
        intro:
            "HQ failed to deliver a clean brief. Three names are on the log. Work the angles anyway.",

        suspects: [
            { name: "Rina", role: "Power Commenter", alibi: "I was replying to pings the whole time." },
            { name: "Devin", role: "Night Owl Mod", alibi: "I was scheduling automod changes. Nothing else." },
            { name: "Moss", role: "New Contributor", alibi: "I only upvoted and left. I barely know the tools." }
        ],

        clues: [
            { id: "c1", type: "Witness", content: "Someone opened the mod tools panel briefly before the incident." },
            { id: "c2", type: "Forensic", content: "Audit logs show a privileged action during the disappearance window." },
            { id: "c3", type: "Forensic", content: "The action required moderator-only permissions." }
        ],

        solutionIndex: 1,
        solutionLogic:
            "The action required moderator tools and the timing matches Devin’s access window. The others lack privileges.",
        systemTruth:
            "Culprit is Devin. Only a moderator could do it, and Devin was actively using mod tools during the window."
    };
}
