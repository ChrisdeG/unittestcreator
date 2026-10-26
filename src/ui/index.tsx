import React, { StrictMode, useState, useCallback, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { IComponent, getStudioProApi } from "@mendix/extensions-api";
import type {
    TestPreviewData, ObjectData,
    MainToUiMessage, UiToMainMessage, AttributeValue,
} from "../shared/types";
import { parseGherkin, applyGherkinToPreview } from "../shared/gherkin";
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
            // Accept Mendix date tokens and expressions
            return null;
        default:
            // Unknown type or empty typeName (from parsed microflows) — no validation
            return null;
    }
}

function validatePrimitiveValue(value: string, kind: string): string | null {
    if (value.trim() === "") return "Value is required";
    if (isMendixExpression(value)) return null;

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
        default:
            return null;
    }
}

function validateRequired(value: string, label: string): string | null {
    return value.trim() === "" ? `${label} is required` : null;
}

function collectErrors(data: TestPreviewData): string[] {
    const errors: string[] = [];

    const r1 = validateRequired(data.testName, "Test name");
    if (r1) errors.push(r1);
    const r2 = validateRequired(data.utName, "Unit test name");
    if (r2) errors.push(r2);
    const r3 = validateRequired(data.assertExpression, "Assert expression");
    if (r3) errors.push(r3);
    const r4 = validateRequired(data.assertMessage, "FailureMessage");
    if (r4) errors.push(r4);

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

// ─── Attribute table for an object ──────────────────────────────────────────

function AttributeTable({ attributes, onChange, s }: {
    attributes: AttributeValue[];
    onChange: (idx: number, newValue: string) => void;
    s: ReturnType<typeof getStyles>;
}) {
    const settable = attributes.filter(a => a.value !== null);
    if (settable.length === 0) return <p style={s.muted}>No settable attributes</p>;

    return (
        <table style={s.table}>
            <thead>
                <tr>
                    <th style={{ ...s.th, width: "30%" }}>Attribute</th>
                    <th style={{ ...s.th, width: "20%" }}>Type</th>
                    <th style={s.th}>Value</th>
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
                                        <option value="empty"></option>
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

// ─── Main preview component ─────────────────────────────────────────────────

function TestPreview({ initial, theme, onCreateMicroflows, onSaveExisting, onRegisterReset }: {
    initial: TestPreviewData;
    theme: Theme;
    onCreateMicroflows: (data: TestPreviewData) => void;
    onSaveExisting: (data: TestPreviewData) => void;
    onRegisterReset: (fn: () => void) => void;
}) {
    const s = useMemo(() => getStyles(theme), [theme]);
    const [data, setData] = useState<TestPreviewData>(initial);
    const [busy, setBusy] = useState(false);

    // Register the reset callback so main can reset busy state on completion
    React.useEffect(() => {
        onRegisterReset(() => setBusy(false));
    }, [onRegisterReset]);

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
            // Generate new item from template with fresh random values
            const newAttrs: AttributeValue[] = list.templateAttributes.map(ta => ({ ...ta }));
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

    const updateField = useCallback(<K extends keyof TestPreviewData>(key: K, value: TestPreviewData[K]) => {
        setData(prev => ({ ...prev, [key]: value }));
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
                        <td style={{ ...s.td, width: "120px", fontWeight: 600 }}>Test name</td>
                        <td style={s.td}>
                            <input style={{ ...s.input, ...(data.testName.trim() === "" ? s.inputError : {}) }}
                                value={data.testName}
                                onChange={e => updateField("testName", e.target.value)} />
                        </td>
                    </tr>
                    <tr>
                        <td style={{ ...s.td, fontWeight: 600 }}>Unit test</td>
                        <td style={s.td}>
                            <input style={{ ...s.input, ...(data.utName.trim() === "" ? s.inputError : {}) }}
                                value={data.utName}
                                onChange={e => updateField("utName", e.target.value)} />
                        </td>
                    </tr>
                </tbody>
            </table>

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
                    <h2 style={s.h2}>
                        Object: <strong>{obj.entityName}</strong>
                        <span style={{ ...s.muted, marginLeft: "8px" }}>${obj.variableName}</span>
                    </h2>
                    <AttributeTable s={s}
                        attributes={obj.attributes}
                        onChange={(attrIdx, val) => updateObject(objIdx, attrIdx, val)}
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
                    <h2 style={s.h2}>Variables</h2>
                    <table style={s.table}>
                        <thead>
                            <tr>
                                <th style={{ ...s.th, width: "30%" }}>Variable</th>
                                <th style={{ ...s.th, width: "20%" }}>Type</th>
                                <th style={s.th}>Value</th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.primitives.map((prim, i) => {
                                const err = validatePrimitiveValue(prim.value, prim.kind);
                                return (
                                    <tr key={i}>
                                        <td style={s.td}>${prim.variableName}</td>
                                        <td style={s.td}><span style={s.tag}>{prim.kind}</span></td>
                                        <td style={s.td}>
                                            {prim.kind === "DateTime" ? (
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
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </>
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
                        <strong>Use validation feedback</strong>
                        <span style={{ ...s.muted, marginLeft: "8px" }}>
                            Calls JA_RetrieveErrorsForObject per object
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

            {/* ── Assertion ────────────────────────────────────────────── */}
            <h2 style={s.h2}>Assertion (UnitTesting.AssertUsingExpression)</h2>
            <table style={s.table}>
                <tbody>
                    <tr>
                        <td style={{ ...s.td, width: "120px", fontWeight: 600 }}>Expression</td>
                        <td style={s.td}>
                            <input
                                style={{ ...s.input, ...(data.assertExpression.trim() === "" ? s.inputError : {}) }}
                                value={data.assertExpression}
                                onChange={e => updateField("assertExpression", e.target.value)}
                            />
                        </td>
                    </tr>
                    <tr>
                        <td style={{ ...s.td, fontWeight: 600 }}>Failure message</td>
                        <td style={s.td}>
                            <input
                                style={{ ...s.input, ...(data.assertMessage.trim() === "" ? s.inputError : {}) }}
                                value={data.assertMessage}
                                onChange={e => updateField("assertMessage", e.target.value)}
                            />
                        </td>
                    </tr>
                    <tr>
                        <td style={{ ...s.td, fontWeight: 600 }}>Stop on failure</td>
                        <td style={s.td}>
                            <label style={{ fontSize: "12px", display: "flex", alignItems: "center" }}>
                                <input
                                    type="checkbox"
                                    style={s.checkbox}
                                    checked={data.stopOnFailure}
                                    onChange={e => updateField("stopOnFailure", e.target.checked)}
                                />
                                {data.stopOnFailure ? "Yes" : "No"}
                            </label>
                        </td>
                    </tr>
                </tbody>
            </table>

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

        // Track a resetBusy callback so we can reset the button state on completion
        let resetBusy: (() => void) | null = null;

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
                            onRegisterReset={(fn) => { resetBusy = fn; }}
                        />
                    </StrictMode>
                );
            } else if (info.message.type === "operationComplete") {
                if (resetBusy) resetBusy();
            }
        });

        await studioPro.ui.messagePassing.sendMessage<UiToMainMessage, void>({ type: "tabReady" });
    },
};
