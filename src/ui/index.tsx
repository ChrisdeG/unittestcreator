import React, { StrictMode, useState, useCallback, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { IComponent, getStudioProApi } from "@mendix/extensions-api";
import type {
    TestPreviewData, ObjectData,
    MainToUiMessage, UiToMainMessage, AttributeValue, FakerConfig,
} from "../shared/types";
import { parseGherkin, applyGherkinToPreview } from "../shared/gherkin";
import { randomValueExpression, randomPrimitiveExpression } from "../shared/faker-values";
import {
    DATETIME_TOKEN_GROUPS, isDateTimeToken, isDateTimeLiteral,
    dateTimeLiteral, dateTimeLiteralToInputValue, inputValueToDateTimeLiteral,
} from "../shared/datetime";

// ─── Theme ──────────────────────────────────────────────────────────────────

type Theme = "Light" | "Dark";

function getStyles(theme: Theme) {
    const dark = theme === "Dark";
    const bg = dark ? "#1e1e1e" : "#fff";
    const fg = dark ? "#d4d4d4" : "#000";
    const border = dark ? "#444" : "#ddd";
    const inputBg = dark ? "#2d2d2d" : "#fff";
    const inputBorder = dark ? "#555" : "#ccc";
    const thBg = dark ? "#2a2a2a" : "#f5f5f5";
    const tagBg = dark ? "#1a3a4a" : "#e8f4fd";
    const tagFg = dark ? "#6dc6f7" : "#0595DB";
    const mutedFg = dark ? "#999" : "#888";
    const btnBg = dark ? "#333" : "#fff";
    const btnBorder = dark ? "#555" : "#ccc";
    const btnFg = dark ? "#d4d4d4" : "#000";
    const errorBg = dark ? "#3a1a1a" : "#fff5f5";
    const errorBorder = dark ? "#a33" : "#c00";

    return {
        container: { fontFamily: "Segoe UI, sans-serif", padding: "16px", maxWidth: "900px", background: bg, color: fg, minHeight: "100vh" } as React.CSSProperties,
        h1: { fontSize: "18px", marginBottom: "4px", color: fg } as React.CSSProperties,
        h2: { fontSize: "15px", margin: "16px 0 8px", borderBottom: `1px solid ${border}`, paddingBottom: "4px", color: fg } as React.CSSProperties,
        h3: { fontSize: "13px", margin: "12px 0 6px", color: mutedFg } as React.CSSProperties,
        table: { width: "100%", borderCollapse: "collapse" as const, marginBottom: "8px", fontSize: "12px" },
        th: { textAlign: "left" as const, padding: "4px 8px", background: thBg, border: `1px solid ${border}`, fontWeight: 600, color: fg },
        td: { padding: "4px 8px", border: `1px solid ${border}`, verticalAlign: "top" as const, color: fg },
        input: { width: "100%", boxSizing: "border-box" as const, padding: "2px 4px", border: `1px solid ${inputBorder}`, fontSize: "12px", background: inputBg, color: fg },
        inputError: { borderColor: errorBorder, background: errorBg },
        btn: { padding: "6px 16px", cursor: "pointer", border: `1px solid ${btnBorder}`, borderRadius: "3px", background: btnBg, color: btnFg, fontSize: "12px", marginRight: "8px" } as React.CSSProperties,
        btnPrimary: { padding: "8px 24px", cursor: "pointer", border: "none", borderRadius: "3px", background: "#0595DB", color: "#fff", fontSize: "13px", fontWeight: 600 } as React.CSSProperties,
        btnDanger: { color: dark ? "#ff6b6b" : errorBorder, borderColor: dark ? "#ff6b6b" : errorBorder, background: dark ? "#3a1a1a" : "#fff", padding: "2px 8px", fontSize: "11px" } as React.CSSProperties,
        tag: { display: "inline-block", background: tagBg, color: tagFg, padding: "2px 8px", borderRadius: "3px", fontSize: "11px", marginRight: "4px" } as React.CSSProperties,
        checkbox: { marginRight: "6px" } as React.CSSProperties,
        footer: { marginTop: "20px", paddingTop: "12px", borderTop: `1px solid ${border}`, display: "flex", alignItems: "center", gap: "16px" } as React.CSSProperties,
        muted: { color: mutedFg, fontSize: "12px" } as React.CSSProperties,
        errorBox: { background: errorBg, border: `1px solid ${errorBorder}`, borderRadius: "3px", padding: "8px 12px", marginTop: "12px", fontSize: "12px", color: errorBorder } as React.CSSProperties,
        errorText: { color: errorBorder, fontSize: "11px", marginTop: "2px" } as React.CSSProperties,
        btnRegen: { padding: "2px 6px", cursor: "pointer", border: `1px solid ${btnBorder}`, borderRadius: "3px", background: btnBg, color: mutedFg, fontSize: "11px", lineHeight: 1, flexShrink: 0, title: "Regenerate random value" } as React.CSSProperties,
        textarea: { width: "100%", boxSizing: "border-box" as const, padding: "4px 6px", border: `1px solid ${inputBorder}`, fontSize: "12px", background: inputBg, color: fg, fontFamily: "Consolas, monospace", resize: "vertical" as const, minHeight: "28px", overflow: "hidden" } as React.CSSProperties,
    };
}

// ─── Validation ─────────────────────────────────────────────────────────────

/** A value referencing variables, tokens or calls is an expression, not a literal — leave it to Studio Pro to validate */
function isMendixExpression(value: string): boolean {
    return value.includes("$") || value.startsWith("[%") || value.includes("(");
}

function validateAttrValue(value: string, typeName: string): string | null {
    if (value.trim() === "") return "Value is required";
    if (isMendixExpression(value)) return null;
    if (value.trim() === "empty" && typeName !== "DomainModels$BooleanAttributeType") return null;

    switch (typeName) {
        case "DomainModels$StringAttributeType":
        case "DomainModels$HashedStringAttributeType":
            if (!value.startsWith("'"))
                return "String values must be wrapped in single quotes, e.g. 'Hello'";
            return null;
        case "DomainModels$IntegerAttributeType":
        case "DomainModels$LongAttributeType":
            if (!/^-?\d+$/.test(value.trim()))
                return "Must be a whole number, e.g. 42";
            return null;
        case "DomainModels$DecimalAttributeType":
            if (!/^-?\d+(\.\d+)?$/.test(value.trim()))
                return "Must be a decimal number, e.g. 123.45";
            return null;
        case "DomainModels$BooleanAttributeType":
            if (value.trim() !== "true" && value.trim() !== "false")
                return "Must be true or false";
            return null;
        case "DomainModels$DateTimeAttributeType":
            return null;
        default:
            return null;
    }
}

function validatePrimitiveValue(value: string, kind: string): string | null {
    if (value.trim() === "") return "Value is required";
    if (isMendixExpression(value)) return null;
    if (value.trim() === "empty" && kind !== "Boolean") return null;

    switch (kind) {
        case "String":
            if (!value.startsWith("'"))
                return "String values must be wrapped in single quotes";
            return null;
        case "Integer":
            if (!/^-?\d+$/.test(value.trim())) return "Must be a whole number";
            return null;
        case "Decimal":
            if (!/^-?\d+(\.\d+)?$/.test(value.trim())) return "Must be a decimal number";
            return null;
        case "Boolean":
            if (value.trim() !== "true" && value.trim() !== "false") return "Must be true or false";
            return null;
        case "Enumeration":
            return null;
        default:
            return null;
    }
}

function validateRequired(value: string, label: string): string | null {
    return value.trim() === "" ? `${label} is required` : null;
}

function collectErrors(data: TestPreviewData): string[] {
    const errors: string[] = [];

    const r2 = validateRequired(data.utName, "Unit test name");
    if (r2) errors.push(r2);
    for (let i = 0; i < data.assertions.length; i++) {
        const a = data.assertions[i];
        const label = data.assertions.length === 1 ? "" : ` ${i + 1}`;
        const r3 = validateRequired(a.expression, `Assert${label} expression`);
        if (r3) errors.push(r3);
        const r4 = validateRequired(a.message, `Assert${label} failure message`);
        if (r4) errors.push(r4);
    }

    for (const obj of data.objects) {
        for (const attr of obj.attributes) {
            if (attr.value !== null) {
                const err = validateAttrValue(attr.value, attr.typeName);
                if (err) errors.push(`${obj.entityName}.${attr.name}: ${err}`);
            }
        }
    }
    for (const list of data.lists) {
        for (const item of list.items) {
            for (const attr of item.attributes) {
                if (attr.value !== null) {
                    const err = validateAttrValue(attr.value, attr.typeName);
                    if (err) errors.push(`${item.variableName}.${attr.name}: ${err}`);
                }
            }
        }
    }
    for (const prim of data.primitives) {
        const err = validatePrimitiveValue(prim.value, prim.kind);
        if (err) errors.push(`$${prim.variableName}: ${err}`);
    }

    return errors;
}

// ─── Date/time field ────────────────────────────────────────────────────────

const DT_SPECIFIC = "__specific__";
const DT_EXPRESSION = "__expression__";

/** Token dropdown, date/time picker and free expression in one control */
function DateTimeField({ value, onChange, s }: {
    value: string;
    onChange: (newValue: string) => void;
    s: ReturnType<typeof getStyles>;
}) {
    const isToken = isDateTimeToken(value);
    const isLiteral = isDateTimeLiteral(value);
    const mode = isToken ? value : isLiteral ? DT_SPECIFIC : DT_EXPRESSION;

    const handleModeChange = (next: string) => {
        if (next === DT_SPECIFIC) {
            onChange(dateTimeLiteral(new Date()));
        } else if (next === DT_EXPRESSION) {
            onChange("");
        } else {
            onChange(next);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <select style={s.input} value={mode} onChange={e => handleModeChange(e.target.value)}>
                {DATETIME_TOKEN_GROUPS.map(group => (
                    <optgroup key={group.label} label={group.label}>
                        {group.tokens.map(token => (
                            <option key={token} value={token}>{token}</option>
                        ))}
                    </optgroup>
                ))}
                <optgroup label="Other">
                    <option value={DT_SPECIFIC}>Specific date and time…</option>
                    <option value={DT_EXPRESSION}>Custom expression…</option>
                </optgroup>
            </select>

            {mode === DT_SPECIFIC && (
                <input
                    type="datetime-local"
                    step="1"
                    style={s.input}
                    value={dateTimeLiteralToInputValue(value) ?? ""}
                    onChange={e => {
                        const literal = inputValueToDateTimeLiteral(e.target.value);
                        if (literal) onChange(literal);
                    }}
                />
            )}

            {mode === DT_EXPRESSION && (
                <input
                    style={{ ...s.input, ...(value.trim() === "" ? s.inputError : {}) }}
                    placeholder="e.g. addDays([%CurrentDateTime%], -7)"
                    value={value}
                    onChange={e => onChange(e.target.value)}
                />
            )}
        </div>
    );
}

// ─── Auto-expanding textarea ───────────────────────────────────────────────

function AutoTextArea({ value, onChange, onBlur, style, errorStyle, placeholder }: {
    value: string;
    onChange: (newValue: string) => void;
    onBlur?: () => void;
    style: React.CSSProperties;
    errorStyle?: React.CSSProperties;
    placeholder?: string;
}) {
    const ref = React.useRef<HTMLTextAreaElement>(null);
    const hasError = value.trim() === "" && errorStyle;

    React.useEffect(() => {
        const el = ref.current;
        if (el) {
            el.style.height = "auto";
            el.style.height = el.scrollHeight + "px";
        }
    }, [value]);

    return (
        <textarea
            ref={ref}
            style={{ ...style, ...(hasError ? errorStyle : {}) }}
            value={value}
            onChange={e => onChange(e.target.value)}
            onBlur={onBlur}
            placeholder={placeholder}
            rows={1}
        />
    );
}

// ─── Attribute table for an object ──────────────────────────────────────────

function AttributeTable({ attributes, onChange, onRegenerate, onFakerConfig, s }: {
    attributes: AttributeValue[];
    onChange: (idx: number, newValue: string) => void;
    onRegenerate: (idx: number) => void;
    onFakerConfig?: (idx: number, config: FakerConfig | undefined) => void;
    s: ReturnType<typeof getStyles>;
}) {
    const settable = attributes.filter(a => a.value !== null);
    if (settable.length === 0) return <p style={s.muted}>No settable attributes</p>;

    return (
        <table style={s.table}>
            <thead>
                <tr>
                    <th style={{ ...s.th, width: "28%" }}>Attribute</th>
                    <th style={{ ...s.th, width: "18%" }}>Type</th>
                    <th style={s.th}>Value</th>
                    <th style={{ ...s.th, width: "32px", textAlign: "center" }}></th>
                </tr>
            </thead>
            <tbody>
                {attributes.map((attr, i) => {
                    if (attr.value === null) return null;
                    const error = validateAttrValue(attr.value, attr.typeName);
                    return (
                        <tr key={i}>
                            <td style={s.td}>{attr.name}</td>
                            <td style={s.td}><span style={s.tag}>{friendlyType(attr.typeName)}</span></td>
                            <td style={s.td}>
                                {attr.enumerationValues && attr.enumerationValues.length > 0 ? (
                                    <select
                                        style={s.input}
                                        value={attr.value ?? "empty"}
                                        onChange={e => onChange(i, e.target.value)}
                                    >
                                        <option value="empty">empty</option>
                                        {attr.enumerationValues.map(ev => (
                                            <option key={ev} value={ev}>{ev.split(".").pop()}</option>
                                        ))}
                                    </select>
                                ) : attr.typeName === "DomainModels$DateTimeAttributeType" ? (
                                    <DateTimeField
                                        s={s}
                                        value={attr.value}
                                        onChange={val => onChange(i, val)}
                                    />
                                ) : attr.typeName === "DomainModels$BooleanAttributeType" ? (
                                    isMendixExpression(attr.value) ? (
                                        <input
                                            style={s.input}
                                            value={attr.value}
                                            onChange={e => onChange(i, e.target.value)}
                                        />
                                    ) : (
                                        <label style={{ fontSize: "12px", display: "flex", alignItems: "center" }}>
                                            <input
                                                type="checkbox"
                                                style={s.checkbox}
                                                checked={attr.value === "true"}
                                                onChange={e => onChange(i, e.target.checked ? "true" : "false")}
                                            />
                                            {attr.value === "true" ? "true" : "false"}
                                        </label>
                                    )
                                ) : (
                                    <input
                                        style={{ ...s.input, ...(error ? s.inputError : {}) }}
                                        value={attr.value}
                                        onChange={e => onChange(i, e.target.value)}
                                        title={error ?? undefined}
                                    />
                                )}
                                {error && !attr.enumerationValues?.length && attr.typeName !== "DomainModels$BooleanAttributeType" && <div style={s.errorText}>{error}</div>}
                            </td>
                            <td style={{ ...s.td, textAlign: "center", padding: "4px 2px", whiteSpace: "nowrap" }}>
                                <button
                                    style={s.btnRegen}
                                    onClick={() => onRegenerate(i)}
                                    title="Regenerate random value"
                                >&#x21bb;</button>
                                {onFakerConfig && (
                                    <FakerConfigPopover
                                        config={attr.fakerConfig}
                                        typeName={attr.typeName}
                                        onChange={cfg => onFakerConfig(i, cfg)}
                                        s={s}
                                    />
                                )}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}

function friendlyType(typeName: string): string {
    return typeName
        .replace("DomainModels$", "")
        .replace("AttributeType", "");
}

function primKindToTypeName(kind: string): string {
    const map: Record<string, string> = {
        String: "DomainModels$StringAttributeType",
        Integer: "DomainModels$IntegerAttributeType",
        Decimal: "DomainModels$DecimalAttributeType",
        Boolean: "DomainModels$BooleanAttributeType",
        DateTime: "DomainModels$DateTimeAttributeType",
    };
    return map[kind] ?? "";
}

// ─── Faker config popover (#8) ──────────────────────────────────────────────

function FakerConfigPopover({ config, typeName, onChange, s }: {
    config: FakerConfig | undefined;
    typeName: string;
    onChange: (cfg: FakerConfig | undefined) => void;
    s: ReturnType<typeof getStyles>;
}) {
    const [open, setOpen] = useState(false);
    const isString = typeName.includes("String") || typeName.includes("Hashed");
    const isNumeric = typeName.includes("Integer") || typeName.includes("Long") || typeName.includes("Decimal");
    const isDecimal = typeName.includes("Decimal");

    if (!isString && !isNumeric) return null;

    const cfg = config ?? {};
    const update = (patch: Partial<FakerConfig>) => {
        const next = { ...cfg, ...patch };
        const hasValues = next.stringLength || next.minValue !== undefined || next.maxValue !== undefined || next.fractionDigits !== undefined;
        onChange(hasValues ? next : undefined);
    };
    const hasConfig = config && (config.stringLength || config.minValue !== undefined || config.maxValue !== undefined || config.fractionDigits !== undefined);

    return (
        <span style={{ position: "relative", display: "inline-block" }}>
            <button
                style={{ ...s.btnRegen, fontSize: "10px", color: hasConfig ? "#0595DB" : undefined }}
                onClick={() => setOpen(p => !p)}
                title="Configure random value generation"
            >&#x2699;</button>
            {open && (
                <div style={{ position: "absolute", right: 0, top: "100%", zIndex: 10, background: s.container.background, border: `1px solid ${s.th.background}`, borderRadius: "4px", padding: "8px", minWidth: "180px", boxShadow: "0 2px 8px rgba(0,0,0,0.2)" }}>
                    <div style={{ fontSize: "11px", fontWeight: 600, marginBottom: "6px" }}>Faker options</div>
                    {isString && (
                        <label style={{ display: "block", fontSize: "11px", marginBottom: "4px" }}>
                            String length
                            <input type="number" min={1} max={1000} style={{ ...s.input, width: "60px", marginLeft: "6px" }}
                                value={cfg.stringLength ?? ""}
                                onChange={e => update({ stringLength: e.target.value ? Number(e.target.value) : undefined })}
                                placeholder="auto" />
                        </label>
                    )}
                    {isNumeric && (
                        <>
                            <label style={{ display: "block", fontSize: "11px", marginBottom: "4px" }}>
                                Min
                                <input type="number" style={{ ...s.input, width: "80px", marginLeft: "6px" }}
                                    value={cfg.minValue ?? ""}
                                    onChange={e => update({ minValue: e.target.value ? Number(e.target.value) : undefined })}
                                    placeholder="auto" />
                            </label>
                            <label style={{ display: "block", fontSize: "11px", marginBottom: "4px" }}>
                                Max
                                <input type="number" style={{ ...s.input, width: "80px", marginLeft: "6px" }}
                                    value={cfg.maxValue ?? ""}
                                    onChange={e => update({ maxValue: e.target.value ? Number(e.target.value) : undefined })}
                                    placeholder="auto" />
                            </label>
                        </>
                    )}
                    {isDecimal && (
                        <label style={{ display: "block", fontSize: "11px", marginBottom: "4px" }}>
                            Decimals
                            <input type="number" min={0} max={10} style={{ ...s.input, width: "50px", marginLeft: "6px" }}
                                value={cfg.fractionDigits ?? ""}
                                onChange={e => update({ fractionDigits: e.target.value ? Number(e.target.value) : undefined })}
                                placeholder="2" />
                        </label>
                    )}
                    {hasConfig && (
                        <button style={{ ...s.btn, fontSize: "10px", marginTop: "4px", padding: "2px 6px" }}
                            onClick={() => { onChange(undefined); setOpen(false); }}>
                            Reset to defaults
                        </button>
                    )}
                </div>
            )}
        </span>
    );
}

// ─── Assertion template helpers (#7) ────────────────────────────────────────

function AssertionTemplates({ returnTypeKind, s, onInsert }: {
    returnTypeKind: string;
    s: ReturnType<typeof getStyles>;
    onInsert: (expression: string, message: string) => void;
}) {
    const templates: Array<{ label: string; expr: string; msg: string }> = [];

    if (returnTypeKind === "Object") {
        templates.push({ label: "Result not empty", expr: "$Result != empty", msg: "'Expected result object to not be empty'" });
    }
    if (returnTypeKind === "List") {
        templates.push(
            { label: "List not empty", expr: "length($Result) > 0", msg: "'Expected result list to not be empty'" },
            { label: "List has N items", expr: "length($Result) = 1", msg: "'Expected result list to have 1 item'" },
            { label: "First item attr", expr: "head($Result)/Attribute = 'expected'", msg: "'Expected first item attribute to match'" },
        );
    }
    if (returnTypeKind === "Boolean") {
        templates.push(
            { label: "Result is true", expr: "$Result", msg: "'Expected result to be true'" },
            { label: "Result is false", expr: "not($Result)", msg: "'Expected result to be false'" },
        );
    }
    if (returnTypeKind === "String") {
        templates.push(
            { label: "Result not empty", expr: "$Result != ''", msg: "'Expected result string to not be empty'" },
        );
    }
    if (returnTypeKind === "Integer" || returnTypeKind === "Decimal") {
        templates.push(
            { label: "Result > 0", expr: "$Result > 0", msg: "'Expected result to be greater than 0'" },
        );
    }
    if (templates.length === 0) return null;

    return (
        <div style={{ marginBottom: "8px", display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center" }}>
            <span style={{ ...s.muted, fontSize: "11px", marginRight: "4px" }}>Quick add:</span>
            {templates.map((t, i) => (
                <button
                    key={i}
                    style={{ ...s.btn, padding: "2px 8px", fontSize: "11px" }}
                    onClick={() => onInsert(t.expr, t.msg)}
                    title={t.expr}
                >
                    {t.label}
                </button>
            ))}
        </div>
    );
}

// ─── Main preview component ─────────────────────────────────────────────────

function TestPreview({ initial, theme, onCreateMicroflows, onSaveExisting, onRegisterCompletion }: {
    initial: TestPreviewData;
    theme: Theme;
    onCreateMicroflows: (data: TestPreviewData) => void;
    onSaveExisting: (data: TestPreviewData) => void;
    onRegisterCompletion: (fn: (createdUtId?: string, createdUtName?: string) => void) => void;
}) {
    const s = useMemo(() => getStyles(theme), [theme]);
    const [data, setData] = useState<TestPreviewData>(initial);
    const [busy, setBusy] = useState(false);

    React.useEffect(() => {
        onRegisterCompletion((createdUtId, createdUtName) => {
            setBusy(false);
            if (createdUtId) {
                setData(prev => ({
                    ...prev,
                    editMode: true,
                    existingUtId: createdUtId,
                    utName: createdUtName ?? prev.utName,
                }));
            }
        });
    }, [onRegisterCompletion]);

    const updateObject = useCallback((objIdx: number, attrIdx: number, value: string) => {
        setData(prev => {
            const objects = [...prev.objects];
            const attrs = [...objects[objIdx].attributes];
            attrs[attrIdx] = { ...attrs[attrIdx], value };
            objects[objIdx] = { ...objects[objIdx], attributes: attrs };
            return { ...prev, objects };
        });
    }, []);

    const updateListItem = useCallback((listIdx: number, itemIdx: number, attrIdx: number, value: string) => {
        setData(prev => {
            const lists = [...prev.lists];
            const items = [...lists[listIdx].items];
            const attrs = [...items[itemIdx].attributes];
            attrs[attrIdx] = { ...attrs[attrIdx], value };
            items[itemIdx] = { ...items[itemIdx], attributes: attrs };
            lists[listIdx] = { ...lists[listIdx], items };
            return { ...prev, lists };
        });
    }, []);

    const addListItem = useCallback((listIdx: number) => {
        setData(prev => {
            const lists = [...prev.lists];
            const list = lists[listIdx];
            const newIndex = list.items.length + 1;
            const newAttrs: AttributeValue[] = list.templateAttributes.map(ta => ({
                ...ta,
                value: ta.value !== null
                    ? randomValueExpression({ name: ta.name, typeName: ta.typeName, enumerationValues: ta.enumerationValues }) ?? ta.value
                    : null,
            }));
            const newItem: ObjectData = {
                variableName: `New${list.entityName}_${newIndex}`,
                entityQualifiedName: list.entityQualifiedName,
                entityName: list.entityName,
                attributes: newAttrs,
            };
            lists[listIdx] = { ...list, items: [...list.items, newItem] };
            return { ...prev, lists };
        });
    }, []);

    const removeListItem = useCallback((listIdx: number, itemIdx: number) => {
        setData(prev => {
            const lists = [...prev.lists];
            const items = lists[listIdx].items.filter((_, i) => i !== itemIdx);
            lists[listIdx] = { ...lists[listIdx], items };
            return { ...prev, lists };
        });
    }, []);

    const updatePrimitive = useCallback((primIdx: number, value: string) => {
        setData(prev => {
            const primitives = [...prev.primitives];
            primitives[primIdx] = { ...primitives[primIdx], value };
            return { ...prev, primitives };
        });
    }, []);

    const updateObjectFakerConfig = useCallback((objIdx: number, attrIdx: number, config: FakerConfig | undefined) => {
        setData(prev => {
            const objects = [...prev.objects];
            const attrs = [...objects[objIdx].attributes];
            attrs[attrIdx] = { ...attrs[attrIdx], fakerConfig: config };
            objects[objIdx] = { ...objects[objIdx], attributes: attrs };
            return { ...prev, objects };
        });
    }, []);

    const updateListItemFakerConfig = useCallback((listIdx: number, itemIdx: number, attrIdx: number, config: FakerConfig | undefined) => {
        setData(prev => {
            const lists = [...prev.lists];
            const items = [...lists[listIdx].items];
            const attrs = [...items[itemIdx].attributes];
            attrs[attrIdx] = { ...attrs[attrIdx], fakerConfig: config };
            items[itemIdx] = { ...items[itemIdx], attributes: attrs };
            lists[listIdx] = { ...lists[listIdx], items };
            return { ...prev, lists };
        });
    }, []);

    const updatePrimitiveFakerConfig = useCallback((primIdx: number, config: FakerConfig | undefined) => {
        setData(prev => {
            const primitives = [...prev.primitives];
            primitives[primIdx] = { ...primitives[primIdx], fakerConfig: config };
            return { ...prev, primitives };
        });
    }, []);

    const regenObjectAttr = useCallback((objIdx: number, attrIdx: number) => {
        setData(prev => {
            const objects = [...prev.objects];
            const attrs = [...objects[objIdx].attributes];
            const attr = attrs[attrIdx];
            const newValue = randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationValues: attr.enumerationValues, fakerConfig: attr.fakerConfig });
            if (newValue !== null) attrs[attrIdx] = { ...attr, value: newValue };
            objects[objIdx] = { ...objects[objIdx], attributes: attrs };
            return { ...prev, objects };
        });
    }, []);

    const regenAllObjectAttrs = useCallback((objIdx: number) => {
        setData(prev => {
            const objects = [...prev.objects];
            const attrs = objects[objIdx].attributes.map(attr =>
                attr.value !== null
                    ? { ...attr, value: randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationValues: attr.enumerationValues, fakerConfig: attr.fakerConfig }) ?? attr.value }
                    : attr
            );
            objects[objIdx] = { ...objects[objIdx], attributes: attrs };
            return { ...prev, objects };
        });
    }, []);

    const regenListItemAttr = useCallback((listIdx: number, itemIdx: number, attrIdx: number) => {
        setData(prev => {
            const lists = [...prev.lists];
            const items = [...lists[listIdx].items];
            const attrs = [...items[itemIdx].attributes];
            const attr = attrs[attrIdx];
            const newValue = randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationValues: attr.enumerationValues, fakerConfig: attr.fakerConfig });
            if (newValue !== null) attrs[attrIdx] = { ...attr, value: newValue };
            items[itemIdx] = { ...items[itemIdx], attributes: attrs };
            lists[listIdx] = { ...lists[listIdx], items };
            return { ...prev, lists };
        });
    }, []);

    const regenPrimitive = useCallback((primIdx: number) => {
        setData(prev => {
            const primitives = [...prev.primitives];
            const prim = primitives[primIdx];
            if (prim.kind === "Enumeration" && prim.enumerationValues && prim.enumerationValues.length > 0) {
                const newValue = prim.enumerationValues[Math.floor(Math.random() * prim.enumerationValues.length)];
                primitives[primIdx] = { ...prim, value: newValue };
            } else {
                primitives[primIdx] = { ...prim, value: randomPrimitiveExpression(prim.kind, prim.variableName, prim.fakerConfig) };
            }
            return { ...prev, primitives };
        });
    }, []);

    const regenAllPrimitives = useCallback(() => {
        setData(prev => {
            const primitives = prev.primitives.map(prim => {
                if (prim.kind === "Enumeration" && prim.enumerationValues && prim.enumerationValues.length > 0) {
                    return { ...prim, value: prim.enumerationValues[Math.floor(Math.random() * prim.enumerationValues.length)] };
                }
                return { ...prim, value: randomPrimitiveExpression(prim.kind, prim.variableName, prim.fakerConfig) };
            });
            return { ...prev, primitives };
        });
    }, []);

    const updateField = useCallback(<K extends keyof TestPreviewData>(key: K, value: TestPreviewData[K]) => {
        setData(prev => ({ ...prev, [key]: value }));
    }, []);

    const updateAssertion = useCallback(<K extends keyof TestPreviewData["assertions"][0]>(idx: number, key: K, value: TestPreviewData["assertions"][0][K]) => {
        setData(prev => {
            const assertions = [...prev.assertions];
            assertions[idx] = { ...assertions[idx], [key]: value };
            return { ...prev, assertions };
        });
    }, []);

    const addAssertion = useCallback(() => {
        setData(prev => ({
            ...prev,
            assertions: [...prev.assertions, { expression: "", message: "'Assertion failed'", stopOnFailure: false }],
        }));
    }, []);

    const removeAssertion = useCallback((idx: number) => {
        setData(prev => ({
            ...prev,
            assertions: prev.assertions.filter((_, i) => i !== idx),
        }));
    }, []);

    const moveAssertion = useCallback((idx: number, direction: -1 | 1) => {
        setData(prev => {
            const assertions = [...prev.assertions];
            const target = idx + direction;
            if (target < 0 || target >= assertions.length) return prev;
            [assertions[idx], assertions[target]] = [assertions[target], assertions[idx]];
            return { ...prev, assertions };
        });
    }, []);

    const applyParameterChanges = useCallback(() => {
        setData(prev => {
            if (!prev.parameterChanges) return prev;
            let next = { ...prev };
            const removedParams = new Set<string>();
            for (const change of prev.parameterChanges) {
                if (change.type === "added") {
                    if (change.addedObject) next.objects = [...next.objects, change.addedObject];
                    if (change.addedList) next.lists = [...next.lists, change.addedList];
                    if (change.addedPrimitive) next.primitives = [...next.primitives, change.addedPrimitive];
                    if (change.addedMapping) next.parameterMappings = [...next.parameterMappings, change.addedMapping];
                } else {
                    removedParams.add(change.paramName);
                }
            }
            if (removedParams.size > 0) {
                next.parameterMappings = next.parameterMappings.filter(m => !removedParams.has(m.paramName));
            }
            next.parameterChanges = undefined;
            return next;
        });
    }, []);

    const [gherkinExpanded, setGherkinExpanded] = useState(!!data.gherkinText);

    const handleParseGherkin = useCallback(() => {
        setData(prev => {
            const parsed = parseGherkin(prev.gherkinText);
            return applyGherkinToPreview(parsed, prev);
        });
    }, []);

    const errors = useMemo(() => collectErrors(data), [data]);
    const hasErrors = errors.length > 0;

    const handleCreate = useCallback(() => {
        if (hasErrors) return;
        setBusy(true);
        onCreateMicroflows(data);
    }, [data, onCreateMicroflows, hasErrors]);

    const handleSave = useCallback(() => {
        if (hasErrors) return;
        setBusy(true);
        onSaveExisting(data);
    }, [data, onSaveExisting, hasErrors]);

    return (
        <div style={s.container}>
            <h1 style={s.h1}>Unit Test Preview</h1>
            <table style={{ ...s.table, marginBottom: "16px" }}>
                <tbody>
                    <tr>
                        <td style={{ ...s.td, fontWeight: 600 }} title="Microflow name as it appears in Studio Pro">Unit test</td>
                        <td style={s.td}>
                            <input style={{ ...s.input, ...(data.utName.trim() === "" ? s.inputError : {}) }}
                                value={data.utName}
                                onChange={e => updateField("utName", e.target.value)}
                                title="The name of the generated UT_ microflow" />
                        </td>
                    </tr>
                </tbody>
            </table>

            {/* ── Parameter changes banner ──────────────────────────── */}
            {data.parameterChanges && data.parameterChanges.length > 0 && (
                <div style={{ background: theme === "Dark" ? "#2a3a1a" : "#fefce8", border: `1px solid ${theme === "Dark" ? "#6a7a3a" : "#ca8a04"}`, borderRadius: "3px", padding: "8px 12px", marginBottom: "12px", fontSize: "12px" }}>
                    <strong style={{ color: theme === "Dark" ? "#eab308" : "#a16207" }}>The tested microflow has changed:</strong>
                    <ul style={{ margin: "4px 0 0", paddingLeft: "20px" }}>
                        {data.parameterChanges.map((c, i) => (
                            <li key={i}>
                                Parameter <strong>{c.paramName}</strong> was {c.type === "added" ? "added" : "removed"}
                            </li>
                        ))}
                    </ul>
                    <button
                        style={{ ...s.btn, marginTop: "8px", fontWeight: 600 }}
                        onClick={applyParameterChanges}
                    >
                        Apply changes
                    </button>
                </div>
            )}

            {/* ── Gherkin ─────────────────────────────────────────────── */}
            <div style={{ marginBottom: "16px" }}>
                <h2 style={{ ...s.h2, cursor: "pointer", userSelect: "none" }}
                    onClick={() => setGherkinExpanded(prev => !prev)}>
                    {gherkinExpanded ? "▾" : "▸"} Gherkin Feature
                </h2>
                {gherkinExpanded && (
                    <div>
                        <textarea
                            style={{ ...s.input, minHeight: "120px", fontFamily: "Consolas, monospace", fontSize: "12px", resize: "vertical" }}
                            placeholder={"Feature: ...\n  Scenario: ...\n    Given ...\n    When ...\n    Then ..."}
                            value={data.gherkinText}
                            onChange={e => updateField("gherkinText", e.target.value)}
                        />
                        <div style={{ marginTop: "6px" }}>
                            <button style={s.btn} onClick={handleParseGherkin}
                                disabled={data.gherkinText.trim() === ""}>
                                Apply Gherkin to test
                            </button>
                            <span style={s.muted}>
                                Matches Given values to attributes, Then to assertions
                            </span>
                        </div>
                    </div>
                )}
            </div>

            {/* ── Objects ──────────────────────────────────────────────── */}
            {data.objects.map((obj, objIdx) => (
                <div key={objIdx}>
                    <h2 style={{ ...s.h2, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span>
                            Object: <strong>{obj.entityName}</strong>
                            <span style={{ ...s.muted, marginLeft: "8px", fontWeight: 400 }}>${obj.variableName}</span>
                        </span>
                        <button style={s.btn} onClick={() => regenAllObjectAttrs(objIdx)}>
                            &#x21bb; Regenerate all
                        </button>
                    </h2>
                    <AttributeTable s={s}
                        attributes={obj.attributes}
                        onChange={(attrIdx, val) => updateObject(objIdx, attrIdx, val)}
                        onRegenerate={(attrIdx) => regenObjectAttr(objIdx, attrIdx)}
                        onFakerConfig={(attrIdx, cfg) => updateObjectFakerConfig(objIdx, attrIdx, cfg)}
                    />
                </div>
            ))}

            {/* ── Lists ────────────────────────────────────────────────── */}
            {data.lists.map((list, listIdx) => (
                <div key={listIdx}>
                    <h2 style={s.h2}>
                        List: <strong>{list.entityName}</strong>
                        <span style={{ ...s.muted, marginLeft: "8px" }}>${list.variableName}</span>
                        <span style={{ ...s.tag, marginLeft: "8px" }}>{list.items.length} items</span>
                    </h2>
                    {list.items.map((item, itemIdx) => (
                        <div key={itemIdx}>
                            <h3 style={{ ...s.h3, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                                <span>Item {itemIdx + 1}: ${item.variableName}</span>
                                <button
                                    style={{ ...s.btn, ...s.btnDanger }}
                                    onClick={() => removeListItem(listIdx, itemIdx)}
                                >
                                    Delete
                                </button>
                            </h3>
                            <AttributeTable s={s}
                                attributes={item.attributes}
                                onChange={(attrIdx, val) => updateListItem(listIdx, itemIdx, attrIdx, val)}
                                onRegenerate={(attrIdx) => regenListItemAttr(listIdx, itemIdx, attrIdx)}
                                onFakerConfig={(attrIdx, cfg) => updateListItemFakerConfig(listIdx, itemIdx, attrIdx, cfg)}
                            />
                        </div>
                    ))}
                    <button style={s.btn} onClick={() => addListItem(listIdx)}>
                        + Add extra random data
                    </button>
                </div>
            ))}

            {/* ── Primitives ───────────────────────────────────────────── */}
            {data.primitives.length > 0 && (
                <>
                    <h2 style={{ ...s.h2, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span>Variables</span>
                        <button style={s.btn} onClick={regenAllPrimitives}>
                            &#x21bb; Regenerate all
                        </button>
                    </h2>
                    <table style={s.table}>
                        <thead>
                            <tr>
                                <th style={{ ...s.th, width: "28%" }}>Variable</th>
                                <th style={{ ...s.th, width: "18%" }}>Type</th>
                                <th style={s.th}>Value</th>
                                <th style={{ ...s.th, width: "32px", textAlign: "center" }}></th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.primitives.map((prim, i) => {
                                const err = validatePrimitiveValue(prim.value, prim.kind);
                                return (
                                    <tr key={i}>
                                        <td style={s.td}>${prim.variableName}</td>
                                        <td style={s.td}><span style={s.tag}>{prim.kind === "Enumeration" ? prim.enumerationName?.split(".").pop() ?? "Enum" : prim.kind}</span></td>
                                        <td style={s.td}>
                                            {prim.kind === "Enumeration" && prim.enumerationValues && prim.enumerationValues.length > 0 ? (
                                                <select
                                                    style={s.input}
                                                    value={prim.value}
                                                    onChange={e => updatePrimitive(i, e.target.value)}
                                                >
                                                    <option value="empty">empty</option>
                                                    {prim.enumerationValues.map(ev => (
                                                        <option key={ev} value={ev}>{ev.split(".").pop()}</option>
                                                    ))}
                                                </select>
                                            ) : prim.kind === "DateTime" ? (
                                                <DateTimeField
                                                    s={s}
                                                    value={prim.value}
                                                    onChange={val => updatePrimitive(i, val)}
                                                />
                                            ) : prim.kind === "Boolean" ? (
                                                isMendixExpression(prim.value) ? (
                                                    <input
                                                        style={s.input}
                                                        value={prim.value}
                                                        onChange={e => updatePrimitive(i, e.target.value)}
                                                    />
                                                ) : (
                                                    <label style={{ fontSize: "12px", display: "flex", alignItems: "center" }}>
                                                        <input
                                                            type="checkbox"
                                                            style={s.checkbox}
                                                            checked={prim.value === "true"}
                                                            onChange={e => updatePrimitive(i, e.target.checked ? "true" : "false")}
                                                        />
                                                        {prim.value === "true" ? "true" : "false"}
                                                    </label>
                                                )
                                            ) : (
                                                <>
                                                    <input
                                                        style={{ ...s.input, ...(err ? s.inputError : {}) }}
                                                        value={prim.value}
                                                        onChange={e => updatePrimitive(i, e.target.value)}
                                                        title={err ?? undefined}
                                                    />
                                                    {err && <div style={s.errorText}>{err}</div>}
                                                </>
                                            )}
                                        </td>
                                        <td style={{ ...s.td, textAlign: "center", padding: "4px 2px", whiteSpace: "nowrap" }}>
                                            <button
                                                style={s.btnRegen}
                                                onClick={() => regenPrimitive(i)}
                                                title="Regenerate random value"
                                            >&#x21bb;</button>
                                            {prim.kind !== "Enumeration" && (
                                                <FakerConfigPopover
                                                    config={prim.fakerConfig}
                                                    typeName={primKindToTypeName(prim.kind)}
                                                    onChange={cfg => updatePrimitiveFakerConfig(i, cfg)}
                                                    s={s}
                                                />
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </>
            )}

            {/* ── Parameter mappings ──────────────────────────────────── */}
            {data.parameterMappings.length > 0 && (
                <>
                    <h2 style={s.h2} title="How variables map to the source microflow parameters">Parameter Mappings</h2>
                    <table style={s.table}>
                        <thead>
                            <tr>
                                <th style={{ ...s.th, width: "40%" }}>Parameter</th>
                                <th style={s.th}>Mapped to</th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.parameterMappings.map((pm, i) => (
                                <tr key={i}>
                                    <td style={s.td}>{pm.paramName}</td>
                                    <td style={s.td}><code style={{ fontSize: "12px" }}>{pm.variableExpression}</code></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </>
            )}

            {/* ── Arrangement variables ──────────────────────────────── */}
            {data.arrangeVariables && data.arrangeVariables.length > 0 && (
                <div style={{ marginBottom: "12px", padding: "8px 12px", background: theme === "Dark" ? "#1a2a3a" : "#f0f7ff", border: `1px solid ${theme === "Dark" ? "#2a4a6a" : "#b3d4fc"}`, borderRadius: "3px", fontSize: "12px" }}>
                    <strong style={{ color: theme === "Dark" ? "#6dc6f7" : "#0070c0" }}>Arrangement sub-microflow variables</strong>
                    <p style={{ ...s.muted, margin: "4px 0" }}>
                        These variables are set by SUB_ microflow calls and available in assertions:
                    </p>
                    <ul style={{ margin: "4px 0 0", paddingLeft: "20px" }}>
                        {data.arrangeVariables.map((v, i) => (
                            <li key={i}>
                                <code style={{ fontSize: "12px" }}>${v.name}</code>
                                <span style={{ ...s.muted, marginLeft: "8px" }}>from {v.source}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {/* ── Validation Feedback ──────────────────────────────────── */}
            {data.objects.length > 0 && (
                <div style={{ marginBottom: "12px" }}>
                    <label style={{ fontSize: "12px", display: "flex", alignItems: "center" }}>
                        <input
                            type="checkbox"
                            style={s.checkbox}
                            checked={data.useValidationFeedback}
                            onChange={e => updateField("useValidationFeedback", e.target.checked)}
                        />
                        <strong title="When enabled, adds a Java action call after the microflow to retrieve validation errors">Use validation feedback</strong>
                        <span style={{ ...s.muted, marginLeft: "8px" }}>
                            Calls JA_RetrieveErrorsForObject — use $ErrorList in assertions
                        </span>
                    </label>
                    {data.useValidationFeedback && (
                        <div style={{ ...s.muted, marginTop: "4px", paddingLeft: "20px" }}>
                            Available error lists in assertions:
                            {data.objects.map(obj => (
                                <span key={obj.variableName} style={{ ...s.tag, marginLeft: "4px" }}>
                                    $ErrorList_{obj.entityName}
                                </span>
                            ))}
                            <div style={{ marginTop: "4px" }}>
                                e.g. <code style={{ fontSize: "11px" }}>length($ErrorList_{data.objects[0]?.entityName}) = 0</code>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* ── Assertions ───────────────────────────────────────────── */}
            <h2 style={{ ...s.h2, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span>Assertions (UnitTesting.AssertUsingExpression)</span>
                <button style={s.btn} onClick={addAssertion}>+ Add assertion</button>
            </h2>
            {/* ── Assertion templates ──────────────────────────────── */}
            <AssertionTemplates returnTypeKind={data.returnTypeKind} s={s} onInsert={(expr, msg) => {
                setData(prev => ({
                    ...prev,
                    assertions: [...prev.assertions, { expression: expr, message: msg, stopOnFailure: false }],
                }));
            }} />
            {data.assertions.map((assertion, ai) => (
                <div key={ai} style={{ marginBottom: "12px", paddingLeft: data.assertions.length > 1 ? "8px" : "0", borderLeft: data.assertions.length > 1 ? `3px solid ${theme === "Dark" ? "#444" : "#ddd"}` : "none" }}>
                    {data.assertions.length > 1 && (
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "4px" }}>
                            <span style={{ ...s.muted, fontWeight: 600 }}>Assertion {ai + 1}</span>
                            <span>
                                <button style={s.btn} onClick={() => moveAssertion(ai, -1)} disabled={ai === 0} title="Move up">&#x25B2;</button>
                                <button style={s.btn} onClick={() => moveAssertion(ai, 1)} disabled={ai === data.assertions.length - 1} title="Move down">&#x25BC;</button>
                                <button style={{ ...s.btn, ...s.btnDanger }} onClick={() => removeAssertion(ai)}>Remove</button>
                            </span>
                        </div>
                    )}
                    <table style={s.table}>
                        <tbody>
                            <tr>
                                <td style={{ ...s.td, width: "120px", fontWeight: 600 }} title="A Mendix expression that must evaluate to true">Expression</td>
                                <td style={s.td}>
                                    <AutoTextArea
                                        style={s.textarea}
                                        errorStyle={s.inputError}
                                        value={assertion.expression}
                                        onChange={val => updateAssertion(ai, "expression", val)}
                                        placeholder="e.g. $Result != empty  or  $MyList[2]/Name = 'test'"
                                    />
                                </td>
                            </tr>
                            <tr>
                                <td style={{ ...s.td, fontWeight: 600 }} title="Message shown when the assertion fails (wrap in single quotes)">Failure message</td>
                                <td style={s.td}>
                                    <AutoTextArea
                                        style={s.textarea}
                                        errorStyle={s.inputError}
                                        value={assertion.message}
                                        onChange={val => updateAssertion(ai, "message", val)}
                                        placeholder="e.g. 'Expected result to not be empty'"
                                    />
                                </td>
                            </tr>
                            <tr>
                                <td style={{ ...s.td, fontWeight: 600 }} title="If true, test execution stops when this assertion fails">Stop on failure</td>
                                <td style={s.td}>
                                    <label style={{ fontSize: "12px", display: "flex", alignItems: "center" }}>
                                        <input
                                            type="checkbox"
                                            style={s.checkbox}
                                            checked={assertion.stopOnFailure}
                                            onChange={e => updateAssertion(ai, "stopOnFailure", e.target.checked)}
                                        />
                                        {assertion.stopOnFailure ? "Yes" : "No"}
                                    </label>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            ))}

            {/* ── Validation errors ─────────────────────────────────────── */}
            {hasErrors && (
                <div style={s.errorBox}>
                    <strong>Please fix the following errors:</strong>
                    <ul style={{ margin: "4px 0 0", paddingLeft: "20px" }}>
                        {errors.map((err, i) => <li key={i}>{err}</li>)}
                    </ul>
                </div>
            )}

            {/* ── Action buttons ────────────────────────────────────────── */}
            <div style={s.footer}>
                {data.editMode && (
                    <button
                        style={{ ...s.btnPrimary, ...(hasErrors || busy ? { opacity: 0.5, cursor: "not-allowed" } : {}) }}
                        onClick={handleSave}
                        disabled={busy || hasErrors}
                    >
                        {busy ? "Saving..." : "Save"}
                    </button>
                )}
                <button
                    style={{ ...(data.editMode ? s.btn : s.btnPrimary), ...(hasErrors || busy ? { opacity: 0.5, cursor: "not-allowed" } : {}) }}
                    onClick={handleCreate}
                    disabled={busy || hasErrors}
                >
                    {busy ? "Creating..." : "Save as new"}
                </button>
                <span style={s.muted}>
                    {data.editMode
                        ? `Save updates ${data.utName}`
                        : `Creates ${data.utName}`}
                </span>
            </div>
        </div>
    );
}

// ─── Entry point ────────────────────────────────────────────────────────────

export const component: IComponent = {
    async loaded(componentContext) {
        const studioPro = getStudioProApi(componentContext);
        const root = createRoot(document.getElementById("root")!);

        // Apply theme to document root for scrollbar styling
        const prefs = await studioPro.ui.preferences.getPreferences();
        document.documentElement.style.colorScheme = prefs.theme === "Dark" ? "dark" : "light";
        document.body.style.background = prefs.theme === "Dark" ? "#1e1e1e" : "#fff";
        document.body.style.margin = "0";
        const loadingStyles = getStyles(prefs.theme);
        root.render(
            <StrictMode>
                <div style={loadingStyles.container}>
                    <p style={loadingStyles.muted}>Analyzing microflow...</p>
                </div>
            </StrictMode>
        );

        let onCompletion: ((createdUtId?: string, createdUtName?: string) => void) | null = null;

        await studioPro.ui.messagePassing.addMessageHandler<MainToUiMessage>(async (info) => {
            if (info.message.type === "previewData") {
                const previewData = info.message.data;
                const theme = info.message.theme;

                const handleCreate = (data: TestPreviewData) => {
                    studioPro.ui.messagePassing.sendMessage<UiToMainMessage, void>({
                        type: "createMicroflows",
                        data,
                    });
                };

                const handleSave = (data: TestPreviewData) => {
                    studioPro.ui.messagePassing.sendMessage<UiToMainMessage, void>({
                        type: "saveExisting",
                        data,
                    });
                };

                root.render(
                    <StrictMode>
                        <TestPreview
                            initial={previewData}
                            theme={theme}
                            onCreateMicroflows={handleCreate}
                            onSaveExisting={handleSave}
                            onRegisterCompletion={(fn) => { onCompletion = fn; }}
                        />
                    </StrictMode>
                );
            } else if (info.message.type === "operationComplete") {
                if (onCompletion) onCompletion(info.message.createdUtId, info.message.createdUtName);
            }
        });

        await studioPro.ui.messagePassing.sendMessage<UiToMainMessage, void>({ type: "tabReady" });
    },
};
