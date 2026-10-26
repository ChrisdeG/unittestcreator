// ─── Mendix date/time tokens and literals ───────────────────────────────────
// Token spellings per the Mendix reference guide (XPath keywords and system
// variables): "BeginOf", not "BeginningOf".

/** Periods that have both a BeginOf and an EndOf token, each with a UTC variant */
const TOKEN_PERIODS = [
    "CurrentMinute",
    "CurrentHour",
    "CurrentDay",
    "Yesterday",
    "Tomorrow",
    "CurrentWeek",
    "CurrentMonth",
    "CurrentYear",
] as const;

export interface DateTimeTokenGroup {
    label: string;
    tokens: string[];
}

export const DATETIME_TOKEN_GROUPS: DateTimeTokenGroup[] = [
    { label: "Now", tokens: ["[%CurrentDateTime%]"] },
    { label: "Begin of", tokens: TOKEN_PERIODS.map(p => `[%BeginOf${p}%]`) },
    { label: "End of", tokens: TOKEN_PERIODS.map(p => `[%EndOf${p}%]`) },
    {
        label: "UTC",
        tokens: [
            ...TOKEN_PERIODS.map(p => `[%BeginOf${p}UTC%]`),
            ...TOKEN_PERIODS.map(p => `[%EndOf${p}UTC%]`),
        ],
    },
];

export const DATETIME_TOKENS: string[] = DATETIME_TOKEN_GROUPS.flatMap(g => g.tokens);

export function isDateTimeToken(value: string): boolean {
    return DATETIME_TOKENS.includes(value.trim());
}

// ─── dateTime(...) literals ─────────────────────────────────────────────────
// dateTime takes 1-6 integers: year, month, day, hour, minute, second.
// It accepts fixed values only, which is exactly what a generated test needs.

const DATETIME_LITERAL = /^dateTime(UTC)?\(\s*(\d{4})\s*(?:,\s*(\d{1,2})\s*)?(?:,\s*(\d{1,2})\s*)?(?:,\s*(\d{1,2})\s*)?(?:,\s*(\d{1,2})\s*)?(?:,\s*(\d{1,2})\s*)?\)$/;

export function isDateTimeLiteral(value: string): boolean {
    return DATETIME_LITERAL.test(value.trim());
}

function pad(n: number, width = 2): string {
    return String(n).padStart(width, "0");
}

export function dateTimeLiteral(d: Date): string {
    return `dateTime(${d.getFullYear()}, ${d.getMonth() + 1}, ${d.getDate()}, `
        + `${d.getHours()}, ${d.getMinutes()}, ${d.getSeconds()})`;
}

/** "dateTime(2026, 3, 17, 14, 30, 0)" → "2026-03-17T14:30" for <input type="datetime-local"> */
export function dateTimeLiteralToInputValue(value: string): string | null {
    const m = DATETIME_LITERAL.exec(value.trim());
    if (!m) return null;
    const [year, month, day, hour, minute] = [m[2], m[3] ?? "1", m[4] ?? "1", m[5] ?? "0", m[6] ?? "0"];
    return `${pad(Number(year), 4)}-${pad(Number(month))}-${pad(Number(day))}`
        + `T${pad(Number(hour))}:${pad(Number(minute))}`;
}

/** "2026-03-17T14:30" → "dateTime(2026, 3, 17, 14, 30, 0)" */
export function inputValueToDateTimeLiteral(value: string): string | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
    if (!m) return null;
    const parts = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
    return `dateTime(${parts.join(", ")})`;
}
