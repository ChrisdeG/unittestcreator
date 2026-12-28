import type { TestPreviewData, ObjectData, AttributeValue } from "./types";

// ─── Gherkin parser ─────────────────────────────────────────────────────────

export interface GherkinStep {
    keyword: "Given" | "When" | "Then" | "And";
    resolvedKeyword: "Given" | "When" | "Then"; // "And" resolved to its parent
    text: string;
}

export interface ParsedGherkin {
    feature: string;
    scenario: string;
    steps: GherkinStep[];
}

export function parseGherkin(text: string): ParsedGherkin {
    const lines = text.split("\n").map(l => l.trim()).filter(l => l.length > 0);
    let feature = "";
    let scenario = "";
    const steps: GherkinStep[] = [];
    let lastKeyword: "Given" | "When" | "Then" = "Given";

    for (const line of lines) {
        const featureMatch = line.match(/^Feature:\s*(.+)/i);
        if (featureMatch) { feature = featureMatch[1].trim(); continue; }

        const scenarioMatch = line.match(/^Scenario:\s*(.+)/i);
        if (scenarioMatch) { scenario = scenarioMatch[1].trim(); continue; }

        const stepMatch = line.match(/^(Given|When|Then|And)\s+(.+)/i);
        if (stepMatch) {
            const keyword = capitalize(stepMatch[1]) as GherkinStep["keyword"];
            const stepText = stepMatch[2].trim();

            if (keyword === "And") {
                steps.push({ keyword: "And", resolvedKeyword: lastKeyword, text: stepText });
            } else {
                const resolved = keyword as "Given" | "When" | "Then";
                lastKeyword = resolved;
                steps.push({ keyword: resolved, resolvedKeyword: resolved, text: stepText });
            }
        }
    }

    return { feature, scenario, steps };
}

function capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

// ─── Apply Gherkin to TestPreviewData ───────────────────────────────────────

export function applyGherkinToPreview(
    parsed: ParsedGherkin,
    data: TestPreviewData
): TestPreviewData {
    const updated = { ...data };

    // Use scenario name as test name if available
    if (parsed.scenario) {
        updated.testName = parsed.scenario.replace(/\s+/g, "_");
    }

    // Process Given steps → try to match attribute values
    const givenSteps = parsed.steps.filter(s => s.resolvedKeyword === "Given");
    for (const step of givenSteps) {
        applyGivenStep(step.text, updated);
    }

    // Process Then steps → build assertion entries (one per step)
    const thenSteps = parsed.steps.filter(s => s.resolvedKeyword === "Then");
    if (thenSteps.length > 0) {
        const scenarioLabel = parsed.scenario || parsed.feature;
        const newAssertions: typeof updated.assertions = [];
        for (const step of thenSteps) {
            const expr = buildAssertFromThen(step.text, updated);
            if (expr) {
                newAssertions.push({
                    expression: expr,
                    message: `'${scenarioLabel}: ${step.text}'`,
                    stopOnFailure: false,
                });
            }
        }
        if (newAssertions.length > 0) {
            updated.assertions = newAssertions;
        }
    }

    return updated;
}

// ─── Given step matching ────────────────────────────────────────────────────

function applyGivenStep(text: string, data: TestPreviewData): void {
    // Extract quoted strings and numbers from the step
    // e.g. 'a customer with membership level "Premium"' → attr match
    // e.g. 'an order with subtotal 100.00' → attr match

    // Pattern: "a/an <entity> with <attribute> <value>"
    const withPattern = /(?:a|an)\s+(\w+)\s+with\s+(\w[\w\s]*?)\s+(?:"([^"]+)"|(\d+(?:\.\d+)?))\s*$/i;
    const withMatch = text.match(withPattern);
    if (withMatch) {
        const entityHint = withMatch[1].toLowerCase();
        const attrHint = withMatch[2].trim().toLowerCase().replace(/\s+/g, "");
        const stringVal = withMatch[3];
        const numVal = withMatch[4];

        // Try to find matching object or list item
        const allObjects = [
            ...data.objects,
            ...data.lists.flatMap(l => l.items),
        ];

        for (const obj of allObjects) {
            if (!obj.entityName.toLowerCase().includes(entityHint)) continue;
            matchAndSetAttribute(obj.attributes, attrHint, stringVal, numVal);
            return;
        }
    }

    // Pattern: "<attribute> <value>" or "<attribute> is <value>"
    const simplePattern = /(\w[\w\s]*?)\s+(?:is\s+)?(?:"([^"]+)"|(\d+(?:\.\d+)?))\s*$/i;
    const simpleMatch = text.match(simplePattern);
    if (simpleMatch) {
        const attrHint = simpleMatch[1].trim().toLowerCase().replace(/\s+/g, "");
        const stringVal = simpleMatch[2];
        const numVal = simpleMatch[3];

        const allObjects = [
            ...data.objects,
            ...data.lists.flatMap(l => l.items),
        ];

        for (const obj of allObjects) {
            if (matchAndSetAttribute(obj.attributes, attrHint, stringVal, numVal)) return;
        }

        // Also try primitives
        for (const prim of data.primitives) {
            if (prim.variableName.toLowerCase().includes(attrHint)) {
                if (stringVal !== undefined) prim.value = `'${stringVal}'`;
                else if (numVal !== undefined) prim.value = numVal;
                return;
            }
        }
    }
}

function matchAndSetAttribute(
    attrs: AttributeValue[],
    attrHint: string,
    stringVal: string | undefined,
    numVal: string | undefined
): boolean {
    for (const attr of attrs) {
        if (attr.value === null) continue;
        const attrLower = attr.name.toLowerCase().replace(/[_\s]/g, "");
        if (!attrLower.includes(attrHint) && !attrHint.includes(attrLower)) continue;

        if (stringVal !== undefined) {
            // Check if it's an enum value
            if (attr.enumerationValues && attr.enumerationValues.length > 0) {
                const match = attr.enumerationValues.find(
                    ev => ev.split(".").pop()?.toLowerCase() === stringVal.toLowerCase()
                );
                if (match) { attr.value = match; return true; }
            }
            attr.value = `'${stringVal}'`;
            return true;
        }
        if (numVal !== undefined) {
            attr.value = numVal;
            return true;
        }
    }
    return false;
}

// ─── Then step → assertion ──────────────────────────────────────────────────

function buildAssertFromThen(text: string, data: TestPreviewData): string | null {
    // Pattern: "<thing> should be <value>"
    const shouldBePattern = /(\w[\w\s]*?)\s+should\s+be\s+(?:"([^"]+)"|(\d+(?:\.\d+)?)|(true|false|empty))\s*$/i;
    const shouldBeMatch = text.match(shouldBePattern);
    if (shouldBeMatch) {
        const thingHint = shouldBeMatch[1].trim().toLowerCase().replace(/\s+/g, "");
        const stringVal = shouldBeMatch[2];
        const numVal = shouldBeMatch[3];
        const keyword = shouldBeMatch[4];

        // Try to find a matching variable
        const varName = findVariable(thingHint, data);

        if (keyword) {
            const kw = keyword.toLowerCase();
            if (kw === "true") return varName ? `$${varName} = true` : "true";
            if (kw === "false") return varName ? `$${varName} = false` : "false";
            if (kw === "empty") return varName ? `$${varName} = empty` : "empty";
        }
        if (numVal !== undefined) {
            return varName ? `$${varName} = ${numVal}` : `$Result = ${numVal}`;
        }
        if (stringVal !== undefined) {
            return varName ? `$${varName} = '${stringVal}'` : `$Result = '${stringVal}'`;
        }
    }

    // Pattern: "<thing> should not be empty"
    const notEmptyPattern = /(\w[\w\s]*?)\s+should\s+not\s+be\s+empty/i;
    const notEmptyMatch = text.match(notEmptyPattern);
    if (notEmptyMatch) {
        const thingHint = notEmptyMatch[1].trim().toLowerCase().replace(/\s+/g, "");
        const varName = findVariable(thingHint, data);
        return varName ? `$${varName} != empty` : "$Result != empty";
    }

    // Pattern: "<thing> should contain <value>"
    const containsPattern = /(\w[\w\s]*?)\s+should\s+contain\s+(?:"([^"]+)"|(\d+))/i;
    const containsMatch = text.match(containsPattern);
    if (containsMatch) {
        const thingHint = containsMatch[1].trim().toLowerCase().replace(/\s+/g, "");
        const stringVal = containsMatch[2];
        const varName = findVariable(thingHint, data);
        if (stringVal && varName) {
            return `contains($${varName}, '${stringVal}')`;
        }
    }

    // Pattern: "<thing> should be greater than <number>"
    const gtPattern = /(\w[\w\s]*?)\s+should\s+be\s+greater\s+than\s+(\d+(?:\.\d+)?)/i;
    const gtMatch = text.match(gtPattern);
    if (gtMatch) {
        const thingHint = gtMatch[1].trim().toLowerCase().replace(/\s+/g, "");
        const num = gtMatch[2];
        const varName = findVariable(thingHint, data);
        return varName ? `$${varName} > ${num}` : `$Result > ${num}`;
    }

    // Pattern: "the result should be <value>" / "result is <value>"
    const resultPattern = /(?:the\s+)?result\s+(?:should\s+be|is)\s+(?:"([^"]+)"|(\d+(?:\.\d+)?)|(true|false|empty))/i;
    const resultMatch = text.match(resultPattern);
    if (resultMatch) {
        if (resultMatch[1]) return `$Result = '${resultMatch[1]}'`;
        if (resultMatch[2]) return `$Result = ${resultMatch[2]}`;
        if (resultMatch[3]) {
            const kw = resultMatch[3].toLowerCase();
            if (kw === "empty") return "$Result = empty";
            return `$Result = ${kw}`;
        }
    }

    return null;
}

function findVariable(hint: string, data: TestPreviewData): string | null {
    // Check if "result" is mentioned
    if (hint === "result" || hint === "theresult" || hint === "returnvalue") return "Result";

    // Search objects
    for (const obj of data.objects) {
        if (obj.variableName.toLowerCase().includes(hint) || obj.entityName.toLowerCase().includes(hint)) {
            return obj.variableName;
        }
    }
    // Search lists
    for (const list of data.lists) {
        if (list.variableName.toLowerCase().includes(hint) || list.entityName.toLowerCase().includes(hint)) {
            return list.variableName;
        }
    }
    // Search primitives
    for (const prim of data.primitives) {
        if (prim.variableName.toLowerCase().includes(hint)) {
            return prim.variableName;
        }
    }
    return null;
}
