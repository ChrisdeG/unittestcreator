import type { StudioProApi, Microflows, DataTypes } from "@mendix/extensions-api";
import { randomValueExpression, randomPrimitiveExpression } from "../shared/faker-values";
import type {
    TestPreviewData, ObjectData, ListData, PrimitiveData,
    ParameterMapping, AttributeValue, ParameterChange,
} from "../shared/types";

// ─── Internal types ─────────────────────────────────────────────────────────

interface ParameterInfo {
    name: string;
    kind: "Object" | "List" | "Boolean" | "Integer" | "Decimal" | "String" | "DateTime" | "Enumeration" | "Void" | "Other";
    entityQualifiedName?: string;
    moduleName?: string;
    entityName?: string;
    enumerationName?: string;
    attributes?: InternalAttrInfo[];
}

interface InternalAttrInfo {
    name: string;
    qualifiedName: string;
    typeName: string;
    enumerationName?: string;
}

interface ReturnTypeInfo {
    kind: ParameterInfo["kind"];
    entityQualifiedName?: string;
}

type MicroflowsApi = StudioProApi["app"]["model"]["microflows"];
type LoadedMicroflow = Awaited<ReturnType<MicroflowsApi["addMicroflow"]>>;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return Promise.race([
        promise,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error("Timeout")), ms)),
    ]);
}

/** Safely read an array-like SDK property that may be a proxy */
function safeArray(value: any): any[] {
    if (!value) return [];
    // Try native Array check
    if (Array.isArray(value)) return value;
    // Try Array.from (works for iterables)
    try {
        const arr = Array.from(value);
        if (arr.length > 0) return arr;
    } catch { /* ignore */ }
    // Try manual index-based reading (for proxy objects with length)
    if (typeof value.length === "number") {
        const result: any[] = [];
        for (let i = 0; i < value.length; i++) {
            result.push(value[i]);
        }
        if (result.length > 0) return result;
    }
    // Try spread
    try {
        const arr = [...value];
        if (arr.length > 0) return arr;
    } catch { /* ignore */ }
    return [];
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 1: Analyze microflow → produce TestPreviewData for the UI
// ═════════════════════════════════════════════════════════════════════════════

export type AnalyzeError = "no-input-output" | "show-page";

export async function analyzeForPreview(
    studioPro: StudioProApi,
    documentId: string
): Promise<TestPreviewData | AnalyzeError | null> {
    clearCaches();
    const microflowsApi = studioPro.app.model.microflows;
    const projectsApi = studioPro.app.model.projects;

    const sourceMicroflows = await withTimeout(microflowsApi.loadAll(u => u.$ID === documentId, 1), 10000);
    const sourceMf = sourceMicroflows[0];
    if (!sourceMf) return null;

    const allUnitsInfo = await withTimeout(microflowsApi.getUnitsInfo(), 10000);
    const mfInfo = allUnitsInfo.find(u => u.$ID === documentId);
    const moduleName = mfInfo?.moduleName ?? "";
    const mfName = mfInfo?.name ?? "UnknownMicroflow";

    const modulesApi = studioPro.app.model.modules;
    const mxModule = await withTimeout(modulesApi.getModule(moduleName), 10000);
    if (!mxModule) return null;

    // Read parameters from objectCollection
    const allObjects = safeArray(sourceMf.objectCollection?.objects);

    // Check for Show Page actions — microflows with UI actions are not suitable for unit testing
    const activities = allObjects.filter(
        (obj: any) => obj.$Type === "Microflows$ActionActivity"
    );
    const hasShowPage = activities.some(
        (act: any) => act.action?.$Type === "Microflows$ShowPageAction"
    );
    if (hasShowPage) return "show-page";

    const parameterObjects = allObjects.filter(
        (obj: any) => obj.$Type === "Microflows$MicroflowParameterObject"
    );

    // Preload only the domain models referenced by the microflow's parameters (in parallel)
    const paramEntityModules = new Set<string>();
    for (const paramObj of parameterObjects) {
        const dt = paramObj.variableType;
        if (dt?.$Type === "DataTypes$ObjectType" || dt?.$Type === "DataTypes$ListType") {
            const modName = String(dt.entity ?? "").split(".")[0];
            if (modName) paramEntityModules.add(modName);
        }
    }
    await Promise.all([...paramEntityModules].map(m => loadDomainModel(studioPro, m)));

    const params: ParameterInfo[] = [];
    for (const paramObj of parameterObjects) {
        const info = await analyzeParameter(
            { name: paramObj.name, parameterType: paramObj.variableType },
            studioPro
        );
        params.push(info);
    }

    const returnType = classifyDataType(sourceMf.microflowReturnType);

    if (params.length === 0 && returnType.kind === "Void") return "no-input-output";

    const containerId = await getOrCreateFolder(projectsApi, mxModule.$ID, "UnitTests");
    const sourceMfQualifiedName = `${moduleName}.${mfName}`;

    const existingNames = new Set(
        allUnitsInfo.filter(u => u.moduleName === moduleName).map(u => u.name)
    );

    const subName = claimUniqueName(`SUB_SetupTestData_${mfName}`, existingNames);
    const utName = claimUniqueName(`UT_${mfName}`, existingNames);

    // Preload enum values for all entity attributes
    const allAttrs = params.flatMap(p => p.attributes ?? []);
    await preloadEnumValues(studioPro, allAttrs);

    // Build preview data structures
    const objects: ObjectData[] = [];
    const lists: ListData[] = [];
    const primitives: PrimitiveData[] = [];
    const parameterMappings: ParameterMapping[] = [];

    for (const param of params) {
        if (param.kind === "Object" && param.entityQualifiedName && param.entityName) {
            const attrs = generateAttributeValues(param.attributes ?? []);
            const varName = `New${param.entityName}`;
            objects.push({
                variableName: varName,
                entityQualifiedName: param.entityQualifiedName,
                entityName: param.entityName,
                attributes: attrs,
            });
            parameterMappings.push({ paramName: param.name, variableExpression: `$${varName}` });

        } else if (param.kind === "List" && param.entityQualifiedName && param.entityName) {
            const templateAttrs = generateAttributeValues(param.attributes ?? []);
            const listVarName = `New${param.entityName}List`;
            const items: ObjectData[] = [];
            for (let i = 1; i <= 2; i++) {
                items.push({
                    variableName: `New${param.entityName}_${i}`,
                    entityQualifiedName: param.entityQualifiedName,
                    entityName: param.entityName,
                    attributes: generateAttributeValues(param.attributes ?? []),
                });
            }
            lists.push({
                variableName: listVarName,
                entityQualifiedName: param.entityQualifiedName,
                entityName: param.entityName,
                items,
                templateAttributes: templateAttrs,
            });
            parameterMappings.push({ paramName: param.name, variableExpression: `$${listVarName}` });

        } else if (param.kind === "Enumeration" && param.enumerationName) {
            if (!enumValueCache[param.enumerationName]) {
                await preloadEnumValues(studioPro, [{ typeName: "DomainModels$EnumerationAttributeType", enumerationName: param.enumerationName }]);
            }
            const enumValues = enumValueCache[param.enumerationName] ?? [];
            const varName = `Test${capitalize(param.name)}`;
            const value = enumValues.length > 0
                ? enumValues[Math.floor(Math.random() * enumValues.length)]
                : "empty";
            primitives.push({
                variableName: varName,
                kind: "Enumeration",
                value,
                enumerationName: param.enumerationName,
                enumerationValues: enumValues,
            });
            parameterMappings.push({ paramName: param.name, variableExpression: `$${varName}` });

        } else if (param.kind !== "Other" && param.kind !== "Void" && param.kind !== "Enumeration") {
            const primKind = param.kind as PrimitiveData["kind"];
            const varName = `Test${capitalize(param.name)}`;
            primitives.push({
                variableName: varName,
                kind: primKind,
                value: randomPrimitiveExpression(primKind, param.name),
            });
            parameterMappings.push({ paramName: param.name, variableExpression: `$${varName}` });
        }
    }

    const assertExpression = buildAssertExpression(returnType);

    return {
        testName: mfName,
        subName,
        utName,
        moduleName,
        sourceMfQualifiedName,
        containerId,
        objects,
        lists,
        primitives,
        parameterMappings,
        assertions: [{
            expression: assertExpression,
            message: `'Assertion failed for ${sourceMfQualifiedName}'`,
            stopOnFailure: false,
        }],
        returnTypeKind: returnType.kind,
        useValidationFeedback: false,
        gherkinText: "",
        editMode: false,
    };
}

/** Generate a new random ObjectData for adding items to a list */
export function generateRandomListItem(
    entityQualifiedName: string,
    entityName: string,
    templateAttributes: AttributeValue[],
    itemIndex: number
): ObjectData {
    const attrs: AttributeValue[] = templateAttributes.map(ta => ({
        ...ta,
        value: regenerateAttributeValue(ta),
    }));
    return {
        variableName: `New${entityName}_${itemIndex}`,
        entityQualifiedName,
        entityName,
        attributes: attrs,
    };
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 1b: Parse an existing UT microflow back into TestPreviewData
// ═════════════════════════════════════════════════════════════════════════════

export async function parseExistingUtMicroflow(
    studioPro: StudioProApi,
    documentId: string
): Promise<TestPreviewData | null> {
    clearCaches();
    const microflowsApi = studioPro.app.model.microflows;
    const projectsApi = studioPro.app.model.projects;

    const loaded = await microflowsApi.loadAll(u => u.$ID === documentId, 1);
    const mf = loaded[0];
    if (!mf) return null;

    const allUnitsInfo = await microflowsApi.getUnitsInfo();
    const mfInfo = allUnitsInfo.find(u => u.$ID === documentId);
    const moduleName = mfInfo?.moduleName ?? "";
    const mfName = mfInfo?.name ?? "";

    const modulesApi = studioPro.app.model.modules;
    const mxModule = await modulesApi.getModule(moduleName);
    if (!mxModule) return null;
    const containerId = await getOrCreateFolder(projectsApi, mxModule.$ID, "UnitTests");

    // Strip UT_/TEST_ prefix to get the test name
    const testName = mfName.replace(/^(UT_|TEST_)/i, "");

    const allObjects = safeArray(mf.objectCollection?.objects);
    const activities = allObjects.filter((o: any) => o.$Type === "Microflows$ActionActivity");

    const objects: ObjectData[] = [];
    const lists: ListData[] = [];
    const primitives: PrimitiveData[] = [];
    const parameterMappings: ParameterMapping[] = [];
    let sourceMfQualifiedName = "";
    let returnTypeKind = "Void";
    let useValidationFeedback = false;
    let testNameFromAssert = "";
    const assertions: import("../shared/types").AssertionEntry[] = [];

    // Track which variable names are added to lists (so we can separate list items from standalone objects)
    const listItemVarNames = new Set<string>();
    const listVarEntities: Record<string, string> = {}; // listVarName → entity

    // First pass: identify lists and their items, and collect entity modules referenced by the microflow
    const referencedModules = new Set<string>();
    for (const act of activities) {
        const action = act.action;
        if (!action) continue;

        if (action.$Type === "Microflows$CreateListAction") {
            listVarEntities[action.outputVariableName] = action.entity ?? "";
        }
        if (action.$Type === "Microflows$ChangeListAction" && action.type === "Add") {
            const itemVar = (action.value ?? "").replace(/^\$/, "");
            listItemVarNames.add(itemVar);
        }
        if (action.$Type === "Microflows$CreateObjectAction" || action.$Type === "Microflows$CreateListAction") {
            const modName = String(action.entity ?? "").split(".")[0];
            if (modName) referencedModules.add(modName);
        }
    }

    // Preload only the domain models the microflow actually uses (in parallel)
    await Promise.all([...referencedModules].map(m => loadDomainModel(studioPro, m)));

    // Second pass: build data structures
    const listItemsByList: Record<string, ObjectData[]> = {};
    const createdObjects: Record<string, ObjectData> = {};
    // Track list index extraction activities for reverse-substitution
    // rangeOutputVar → { sourceList, offset }
    const rangeVars: Record<string, { sourceList: string; offset: number }> = {};
    // headOutputVar → { sourceList, index (1-based) }
    const headVars: Record<string, { sourceList: string; index: number }> = {};

    for (const act of activities) {
        const action = act.action;
        if (!action) continue;

        if (action.$Type === "Microflows$ListOperationAction") {
            const op = action.operation;
            const outputVar: string = action.outputVariableName ?? "";
            if (op?.$Type === "Microflows$ListRange") {
                const offset = parseInt(String(op.customRange?.offsetExpression ?? "0"), 10);
                rangeVars[outputVar] = { sourceList: op.listVariableName ?? "", offset };
            }
            if (op?.$Type === "Microflows$Head") {
                const listVar: string = op.listVariableName ?? "";
                if (rangeVars[listVar]) {
                    headVars[outputVar] = { sourceList: rangeVars[listVar].sourceList, index: rangeVars[listVar].offset + 1 };
                } else {
                    headVars[outputVar] = { sourceList: listVar, index: 1 };
                }
            }
        }

        if (action.$Type === "Microflows$CreateObjectAction") {
            const entity = action.entity ?? "";
            const [modName, entName] = entity.split(".");
            let attrs = await parseAttributeValues(safeArray(action.items), studioPro);

            // If no attributes were parsed from member changes, look up from domain model
            if (attrs.length === 0 && modName && entName) {
                const dmAttrs = await getEntityAttributes(studioPro, modName, entName, entity);
                await preloadEnumValues(studioPro, dmAttrs);
                attrs = dmAttrs.map(a => {
                    const enumerationValues = a.enumerationName ? enumValueCache[a.enumerationName] : undefined;
                    return {
                        name: a.name,
                        qualifiedName: a.qualifiedName,
                        typeName: a.typeName,
                        value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues }),
                        enumerationName: a.enumerationName,
                        enumerationValues,
                    };
                });
            }

            const objData: ObjectData = {
                variableName: action.outputVariableName ?? "",
                entityQualifiedName: entity,
                entityName: entName ?? "",
                attributes: attrs,
            };
            createdObjects[objData.variableName] = objData;

            if (listItemVarNames.has(objData.variableName)) {
                // Will be assigned to a list later
            } else {
                objects.push(objData);
            }
        }

        if (action.$Type === "Microflows$CreateListAction") {
            listItemsByList[action.outputVariableName] = [];
        }

        if (action.$Type === "Microflows$ChangeListAction" && action.type === "Add") {
            const listVar = action.changeVariableName ?? "";
            const itemVar = (action.value ?? "").replace(/^\$/, "");
            if (listItemsByList[listVar] && createdObjects[itemVar]) {
                listItemsByList[listVar].push(createdObjects[itemVar]);
            }
        }

        if (action.$Type === "Microflows$CreateVariableAction") {
            const varType = action.variableType?.$Type ?? "";
            const kind = dataTypeToKind(varType);
            if (kind === "Enumeration") {
                const enumName: string = (action.variableType as any)?.enumeration ?? "";
                if (enumName) {
                    await preloadEnumValues(studioPro, [{ typeName: "DomainModels$EnumerationAttributeType", enumerationName: enumName }]);
                }
                const enumValues = enumName ? (enumValueCache[enumName] ?? []) : [];
                primitives.push({
                    variableName: action.variableName ?? "",
                    kind: "Enumeration",
                    value: action.initialValue ?? "",
                    enumerationName: enumName,
                    enumerationValues: enumValues,
                });
            } else if (kind !== "Other" && kind !== "Void") {
                primitives.push({
                    variableName: action.variableName ?? "",
                    kind: kind as PrimitiveData["kind"],
                    value: action.initialValue ?? "",
                });
            }
        }

        if (action.$Type === "Microflows$JavaActionCallAction"
            && action.javaAction === "UnittestCreator.JA_RetrieveErrorsForObject") {
            useValidationFeedback = true;
        }

        if (action.$Type === "Microflows$MicroflowCallAction") {
            const call = action.microflowCall;
            const calledMf = call?.microflow ?? "";

            if (calledMf === "UnitTesting.AssertUsingExpression") {
                const mappings = safeArray(call?.parameterMappings);
                let expr = "true", msg = "'Assertion failed'", stop = false;
                for (const m of mappings) {
                    const param = (m.parameter ?? "") as string;
                    if (param.endsWith(".Expression")) expr = m.argument ?? "true";
                    else if (param.endsWith(".FailureMessage")) msg = m.argument ?? "";
                    else if (param.endsWith(".StopOnFailure")) stop = (m.argument ?? "false") === "true";
                    else if (param.endsWith(".Name")) {
                        const raw = m.argument ?? "";
                        if (!testNameFromAssert) {
                            testNameFromAssert = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1) : raw;
                        }
                    }
                }
                // Reverse-substitute head variables back to $List.at(N) syntax
                for (const [headVar, info] of Object.entries(headVars)) {
                    const varRef = `$${headVar}/`;
                    const replacement = `$${info.sourceList}.at(${info.index}).`;
                    if (expr.includes(varRef)) expr = expr.split(varRef).join(replacement);
                    if (msg.includes(varRef)) msg = msg.split(varRef).join(replacement);
                    // Also handle bare $headVar (no attribute access)
                    const bareRef = `$${headVar}`;
                    const bareReplacement = `$${info.sourceList}.at(${info.index})`;
                    if (expr.includes(bareRef)) expr = expr.split(bareRef).join(bareReplacement);
                    if (msg.includes(bareRef)) msg = msg.split(bareRef).join(bareReplacement);
                }
                assertions.push({ expression: expr, message: msg, stopOnFailure: stop });
            } else if (calledMf !== "") {
                // This is the call to the source microflow
                sourceMfQualifiedName = calledMf;
                if (action.useReturnVariable) {
                    returnTypeKind = "Object"; // We don't know the exact type, but non-void
                }
                const mappings = safeArray(call?.parameterMappings);
                for (const m of mappings) {
                    const paramQualified = (m.parameter ?? "") as string;
                    const paramName = paramQualified.split(".").pop() ?? "";
                    parameterMappings.push({
                        paramName,
                        variableExpression: m.argument ?? "",
                    });
                }
            }
        }
    }

    // Build list data — look up entity attributes from domain model if items are empty
    for (const [listVar, items] of Object.entries(listItemsByList)) {
        const entity = listVarEntities[listVar] ?? "";
        const [modName, entName] = entity.split(".");

        // Get template attributes: from first item, or from domain model lookup
        let templateAttrs: AttributeValue[] = items.length > 0
            ? items[0].attributes.map(a => ({ ...a }))
            : [];

        // If no items or items have no attributes, look up from domain model
        if (templateAttrs.length === 0 && modName && entName) {
            const dmAttrs = await getEntityAttributes(studioPro, modName, entName, entity);
            await preloadEnumValues(studioPro, dmAttrs);
            templateAttrs = dmAttrs.map(a => {
                const enumerationValues = a.enumerationName ? enumValueCache[a.enumerationName] : undefined;
                return {
                    name: a.name,
                    qualifiedName: a.qualifiedName,
                    typeName: a.typeName,
                    value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues }),
                    enumerationName: a.enumerationName,
                    enumerationValues,
                };
            });

            // If there are items but they had empty attributes, enrich them too
            for (const item of items) {
                if (item.attributes.length === 0) {
                    item.attributes = templateAttrs.map(a => ({ ...a, value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues: a.enumerationValues }) }));
                }
            }
        }

        // If list has no items, add one default item
        if (items.length === 0 && templateAttrs.length > 0) {
            items.push({
                variableName: `New${entName}_1`,
                entityQualifiedName: entity,
                entityName: entName ?? "",
                attributes: templateAttrs.map(a => ({ ...a, value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues: a.enumerationValues }) })),
            });
        }

        lists.push({
            variableName: listVar,
            entityQualifiedName: entity,
            entityName: entName ?? "",
            items,
            templateAttributes: templateAttrs,
        });
    }

    // Determine return type from the microflow's own return type
    const rtKind = dataTypeToKind(mf.microflowReturnType?.$Type ?? "");

    // Ensure at least one assertion entry
    if (assertions.length === 0) {
        assertions.push({ expression: "true", message: "'Assertion failed'", stopOnFailure: false });
    }

    // Detect parameter changes in the source microflow
    const parameterChanges = sourceMfQualifiedName
        ? await detectParameterChanges(studioPro, sourceMfQualifiedName, parameterMappings)
        : [];

    // Detect arrangement sub-microflow calls (SUB_ prefixed calls that return variables)
    const arrangeVariables = detectArrangeVariables(activities);

    // Restore faker configs from annotation
    const annotations = allObjects.filter((o: any) => o.$Type === "Microflows$Annotation");
    let fakerMeta: FakerConfigMeta | null = null;
    for (const ann of annotations) {
        const caption: string = ann.caption ?? "";
        if (caption.startsWith("__FAKER_CONFIG__")) {
            try {
                fakerMeta = JSON.parse(caption.slice("__FAKER_CONFIG__".length));
            } catch { /* ignore malformed */ }
            break;
        }
    }

    const result: TestPreviewData = {
        testName: testNameFromAssert || testName,
        subName: `SUB_SetupTestData_${testName}`,
        utName: mfName,
        moduleName,
        sourceMfQualifiedName,
        containerId,
        objects,
        lists,
        primitives,
        parameterMappings,
        assertions,
        returnTypeKind: rtKind !== "Other" ? rtKind : returnTypeKind,
        useValidationFeedback,
        gherkinText: "",
        editMode: true,
        existingUtId: documentId,
        parameterChanges: parameterChanges.length > 0 ? parameterChanges : undefined,
        arrangeVariables: arrangeVariables.length > 0 ? arrangeVariables : undefined,
    };

    if (fakerMeta) applyFakerConfigs(result, fakerMeta);

    return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 1c: Detect parameter changes in the source microflow
// ═════════════════════════════════════════════════════════════════════════════

async function detectParameterChanges(
    studioPro: StudioProApi,
    sourceMfQualifiedName: string,
    existingMappings: ParameterMapping[]
): Promise<ParameterChange[]> {
    try {
        const [modName, mfName] = sourceMfQualifiedName.split(".");
        if (!modName || !mfName) return [];

        const microflowsApi = studioPro.app.model.microflows;
        const allUnitsInfo = await withTimeout(microflowsApi.getUnitsInfo(), 5000);
        const mfInfo = allUnitsInfo.find(u => u.moduleName === modName && u.name === mfName);
        if (!mfInfo) return [];

        const sourceMfs = await withTimeout(microflowsApi.loadAll(u => u.$ID === mfInfo.$ID, 1), 5000);
        const sourceMf = sourceMfs[0];
        if (!sourceMf) return [];

        const allObjects = safeArray(sourceMf.objectCollection?.objects);
        const parameterObjects = allObjects.filter(
            (obj: any) => obj.$Type === "Microflows$MicroflowParameterObject"
        );

        const currentParams = new Map<string, any>();
        for (const p of parameterObjects) {
            currentParams.set(p.name as string, p);
        }
        const existingParamNames = new Set(existingMappings.map(m => m.paramName));

        const changes: ParameterChange[] = [];

        // Added parameters
        for (const [paramName, paramObj] of currentParams) {
            if (existingParamNames.has(paramName)) continue;

            const info = await analyzeParameter(
                { name: paramName, parameterType: paramObj.variableType },
                studioPro
            );

            const change: ParameterChange = { type: "added", paramName };

            if (info.kind === "Object" && info.entityQualifiedName && info.entityName) {
                await preloadEnumValues(studioPro, info.attributes ?? []);
                const attrs = generateAttributeValues(info.attributes ?? []);
                const varName = `New${info.entityName}`;
                change.addedObject = {
                    variableName: varName,
                    entityQualifiedName: info.entityQualifiedName,
                    entityName: info.entityName,
                    attributes: attrs,
                };
                change.addedMapping = { paramName, variableExpression: `$${varName}` };
            } else if (info.kind === "List" && info.entityQualifiedName && info.entityName) {
                await preloadEnumValues(studioPro, info.attributes ?? []);
                const templateAttrs = generateAttributeValues(info.attributes ?? []);
                const listVarName = `New${info.entityName}List`;
                const items: ObjectData[] = [{
                    variableName: `New${info.entityName}_1`,
                    entityQualifiedName: info.entityQualifiedName,
                    entityName: info.entityName,
                    attributes: generateAttributeValues(info.attributes ?? []),
                }];
                change.addedList = {
                    variableName: listVarName,
                    entityQualifiedName: info.entityQualifiedName,
                    entityName: info.entityName,
                    items,
                    templateAttributes: templateAttrs,
                };
                change.addedMapping = { paramName, variableExpression: `$${listVarName}` };
            } else if (info.kind === "Enumeration" && info.enumerationName) {
                if (!enumValueCache[info.enumerationName]) {
                    await preloadEnumValues(studioPro, [{ typeName: "DomainModels$EnumerationAttributeType", enumerationName: info.enumerationName }]);
                }
                const enumValues = enumValueCache[info.enumerationName] ?? [];
                const varName = `Test${capitalize(paramName)}`;
                change.addedPrimitive = {
                    variableName: varName,
                    kind: "Enumeration",
                    value: enumValues.length > 0 ? enumValues[Math.floor(Math.random() * enumValues.length)] : "empty",
                    enumerationName: info.enumerationName,
                    enumerationValues: enumValues,
                };
                change.addedMapping = { paramName, variableExpression: `$${varName}` };
            } else if (info.kind !== "Other" && info.kind !== "Void" && info.kind !== "Enumeration") {
                const primKind = info.kind as PrimitiveData["kind"];
                const varName = `Test${capitalize(paramName)}`;
                change.addedPrimitive = {
                    variableName: varName,
                    kind: primKind,
                    value: randomPrimitiveExpression(primKind, paramName),
                };
                change.addedMapping = { paramName, variableExpression: `$${varName}` };
            }

            changes.push(change);
        }

        // Removed parameters
        for (const mapping of existingMappings) {
            if (!currentParams.has(mapping.paramName)) {
                changes.push({ type: "removed", paramName: mapping.paramName });
            }
        }

        return changes;
    } catch {
        return [];
    }
}

function detectArrangeVariables(activities: any[]): Array<{ name: string; source: string }> {
    const result: Array<{ name: string; source: string }> = [];
    for (const act of activities) {
        const action = act.action;
        if (!action || action.$Type !== "Microflows$MicroflowCallAction") continue;
        const calledMf: string = action.microflowCall?.microflow ?? "";
        if (!calledMf) continue;
        const mfShort = calledMf.split(".").pop() ?? "";
        if (!/^SUB_/i.test(mfShort)) continue;
        if (calledMf === "UnitTesting.AssertUsingExpression") continue;
        if (action.useReturnVariable && action.outputVariableName) {
            result.push({ name: action.outputVariableName, source: calledMf });
        }
    }
    return result;
}

async function parseAttributeValues(
    items: any[],
    studioPro: StudioProApi
): Promise<AttributeValue[]> {
    const result: AttributeValue[] = [];
    // Build a type + enum lookup from the domain model (cache per entity)
    const typeCache: Record<string, Record<string, { typeName: string; enumName?: string }>> = {};

    for (const item of items) {
        if (item.$Type !== "Microflows$MemberChange" || !item.attribute) continue;

        const qualifiedName: string = item.attribute ?? "";
        const parts = qualifiedName.split(".");
        // Format: Module.Entity.Attribute
        if (parts.length < 3) continue;
        const modName = parts[0];
        const entName = parts[1];
        const attrName = parts.slice(2).join(".");
        const entityKey = `${modName}.${entName}`;

        // Lookup attribute type from domain model (cached)
        if (!typeCache[entityKey]) {
            typeCache[entityKey] = {};
            try {
                const dm = await withTimeout(
                    studioPro.app.model.domainModels.getDomainModel(modName),
                    5000
                );
                if (dm) {
                    const entity = dm.entities.find(e => e.name === entName);
                    if (entity) {
                        for (const attr of entity.attributes) {
                            const enumName = attr.type.$Type === "DomainModels$EnumerationAttributeType"
                                ? (attr.type as any).enumeration : undefined;
                            typeCache[entityKey][attr.name] = { typeName: attr.type.$Type, enumName };
                        }
                    }
                }
            } catch { /* ignore */ }
        }

        const cached = typeCache[entityKey][attrName];
        const enumName = cached?.enumName;

        // Preload enum values if needed
        if (enumName) {
            await preloadEnumValues(studioPro, [{ typeName: "DomainModels$EnumerationAttributeType", enumerationName: enumName }]);
        }

        result.push({
            name: attrName,
            qualifiedName,
            typeName: cached?.typeName ?? "",
            value: item.value ?? null,
            enumerationName: enumName,
            enumerationValues: enumName ? enumValueCache[enumName] : undefined,
        });
    }
    return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 2: Build actual microflows from (possibly edited) TestPreviewData
// ═════════════════════════════════════════════════════════════════════════════

export async function buildMicroflows(
    studioPro: StudioProApi,
    data: TestPreviewData
): Promise<{ id: string; name: string }> {
    const api = studioPro.app.model.microflows;

    // Ensure unique name
    const allUnitsInfo = await api.getUnitsInfo();
    const existingNames = new Set(
        allUnitsInfo.filter(u => u.moduleName === data.moduleName).map(u => u.name)
    );
    const utName = claimUniqueName(data.utName, existingNames);

    const utMf = await api.addMicroflow(data.containerId, { name: utName });
    await buildUtMicroflow(api, utMf, data);
    await api.save(utMf);

    await studioPro.ui.messageBoxes.show(
        "info",
        `Unit test microflow created: ${utName}`
    );

    return { id: utMf.$ID, name: utName };
}

export async function saveExistingUtMicroflow(
    studioPro: StudioProApi,
    data: TestPreviewData
): Promise<void> {
    const api = studioPro.app.model.microflows;

    if (!data.existingUtId) {
        throw new Error("No existing UT microflow ID");
    }

    // Delete the existing UT microflow and recreate it with updated data
    await api.deleteUnit(data.existingUtId);

    const utMf = await api.addMicroflow(data.containerId, { name: data.utName });
    await buildUtMicroflow(api, utMf, data);
    await api.save(utMf);

    await studioPro.ui.messageBoxes.show(
        "info",
        `Unit test microflow updated: ${data.utName}`
    );
}

// ─── Layout constants ───────────────────────────────────────────────────────

const Y = 200;
const START_X = 100;
const STEP = 200;
const ACTIVITY_SIZE = { width: 120, height: 60 };

// ─── Microflow helpers ──────────────────────────────────────────────────────

function cleanupDefaults(mf: LoadedMicroflow) {
    if (mf.flows.length > 0) mf.flows.pop();
    const startEvent = mf.objectCollection.objects[0];
    mf.objectCollection.objects.pop();
    return startEvent;
}

async function act(api: MicroflowsApi, mf: LoadedMicroflow, action: any, x: number) {
    const a = await api.createElement<Microflows.ActionActivity>("Microflows$ActionActivity", { x, y: Y });
    a.action = action;
    a.size = ACTIVITY_SIZE;
    a.autoGenerateCaption = true;
    mf.objectCollection.objects.push(a);
    return a;
}

async function flow(api: MicroflowsApi, mf: LoadedMicroflow, origin: { $ID: string }, dest: { $ID: string }) {
    const sf = await api.createElement<Microflows.SequenceFlow>("Microflows$SequenceFlow", {
        originConnectionSide: "Right", originId: origin.$ID,
        destinationConnectionSide: "Left", destinationId: dest.$ID,
    });
    mf.flows.push(sf);
    return sf;
}

async function end(api: MicroflowsApi, mf: LoadedMicroflow, x: number, returnValue: string) {
    const e = await api.createElement<Microflows.EndEvent>("Microflows$EndEvent", { x, y: Y });
    e.returnValue = returnValue;
    mf.objectCollection.objects.push(e);
    return e;
}

// ─── Build: create object action from ObjectData ────────────────────────────

async function buildCreateObject(
    api: MicroflowsApi, mf: LoadedMicroflow, obj: ObjectData,
    x: { val: number }, prev: { ref: any }
): Promise<void> {
    x.val += STEP;
    const ca = await api.createElement<Microflows.CreateObjectAction>("Microflows$CreateObjectAction", {});
    ca.entity = obj.entityQualifiedName;
    ca.outputVariableName = obj.variableName;
    ca.commit = "No";
    ca.refreshInClient = false;

    for (const attr of obj.attributes) {
        if (attr.value !== null) {
            const mc = await api.createElement<Microflows.MemberChange>("Microflows$MemberChange", {});
            mc.type = "Set";
            mc.association = "";
            mc.attribute = attr.qualifiedName;
            mc.value = attr.value;
            ca.items.push(mc);
        }
    }

    const a = await act(api, mf, ca, x.val);
    await flow(api, mf, prev.ref, a);
    prev.ref = a;
}

// ─── Build UT_ microflow ────────────────────────────────────────────────────

async function buildUtMicroflow(api: MicroflowsApi, mf: LoadedMicroflow, data: TestPreviewData): Promise<void> {
    const startEvent = cleanupDefaults(mf);
    const x = { val: START_X };
    const prev = { ref: startEvent };

    // Primitives first: object/list attribute expressions may reference these variables
    for (const prim of data.primitives) {
        x.val += STEP;
        const creationVarType = kindToCreationVarType(prim.kind);
        const cva = await api.createElement<Microflows.CreateVariableAction>("Microflows$CreateVariableAction", {
            variableName: prim.variableName,
            initialValue: prim.value ?? undefined,
            variableType: creationVarType,
        });
        if (prim.kind === "Enumeration" && prim.enumerationName) {
            const enumType = await api.createElement<DataTypes.EnumerationType>("DataTypes$EnumerationType", {
                enumeration: prim.enumerationName,
            });
            cva.variableType = enumType;
        }
        const va = await act(api, mf, cva, x.val);
        await flow(api, mf, prev.ref, va);
        prev.ref = va;
    }

    // Create objects inline
    for (const obj of data.objects) {
        await buildCreateObject(api, mf, obj, x, prev);
    }

    // Create lists inline
    for (const list of data.lists) {
        x.val += STEP;
        const cla = await api.createElement<Microflows.CreateListAction>("Microflows$CreateListAction", {});
        cla.entity = list.entityQualifiedName;
        cla.outputVariableName = list.variableName;
        const la = await act(api, mf, cla, x.val);
        await flow(api, mf, prev.ref, la);
        prev.ref = la;

        for (const item of list.items) {
            await buildCreateObject(api, mf, item, x, prev);

            x.val += STEP;
            const addAction = await api.createElement<Microflows.ChangeListAction>("Microflows$ChangeListAction", {});
            addAction.changeVariableName = list.variableName;
            addAction.value = `$${item.variableName}`;
            addAction.type = "Add";
            const aa = await act(api, mf, addAction, x.val);
            await flow(api, mf, prev.ref, aa);
            prev.ref = aa;
        }
    }

    // Call original microflow — create all mappings first, then the call
    x.val += STEP;

    const sourceMappings = [];
    for (const pm of data.parameterMappings) {
        const mapping = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
        mapping.parameter = `${data.sourceMfQualifiedName}.${pm.paramName}`;
        mapping.argument = pm.variableExpression;
        sourceMappings.push(mapping);
    }

    const mfCall = await api.createElement<Microflows.MicroflowCall>("Microflows$MicroflowCall", {});
    mfCall.microflow = data.sourceMfQualifiedName;
    for (const m of sourceMappings) mfCall.parameterMappings.push(m);

    const callAction = await api.createElement<Microflows.MicroflowCallAction>("Microflows$MicroflowCallAction", {});
    callAction.microflowCall = mfCall;
    const hasReturn = data.returnTypeKind !== "Void" && data.returnTypeKind !== "Other";
    callAction.useReturnVariable = hasReturn;
    callAction.outputVariableName = hasReturn ? "Result" : "";

    const callAct = await act(api, mf, callAction, x.val);
    await flow(api, mf, prev.ref, callAct);
    prev.ref = callAct;

    // Annotation left-aligned above the first action showing which microflow is asserted
    const callCaption = `Asserting microflow: ${data.sourceMfQualifiedName}`;
    const callAnnotationWidth = Math.max(200, callCaption.length * 7);
    const firstActionLeft = (START_X + STEP) - ACTIVITY_SIZE.width / 2;
    const callAnnotation = await api.createElement<Microflows.Annotation>("Microflows$Annotation", {
        caption: callCaption,
        x: firstActionLeft + callAnnotationWidth / 2,
        y: Y - 100,
    });
    callAnnotation.size = { width: callAnnotationWidth, height: 40 };
    mf.objectCollection.objects.push(callAnnotation);

    // Validation feedback — single call to JA_RetrieveErrorsForObject for the first object (before assert)
    if (data.useValidationFeedback && data.objects.length > 0) {
        const obj = data.objects[0];
        x.val += STEP;

        const paramValue = await api.createElement<Microflows.BasicCodeActionParameterValue>("Microflows$BasicCodeActionParameterValue", {});
        paramValue.argument = `$${obj.variableName}`;

        const paramMapping = await api.createElement<Microflows.JavaActionParameterMapping>("Microflows$JavaActionParameterMapping", {});
        paramMapping.parameter = "UnittestCreator.JA_RetrieveErrorsForObject.MxObject";
        paramMapping.parameterValue = paramValue;
 
        const jaCall = await api.createElement<Microflows.JavaActionCallAction>("Microflows$JavaActionCallAction", {});
        jaCall.javaAction = "UnittestCreator.JA_RetrieveErrorsForObject";
        jaCall.parameterMappings.push(paramMapping);
        jaCall.useReturnVariable = true;
        jaCall.outputVariableName = `ErrorList_${obj.entityName}`;

        const jaActivity = await api.createElement<Microflows.ActionActivity>("Microflows$ActionActivity", { x: x.val, y: Y });
        jaActivity.size = ACTIVITY_SIZE;
        jaActivity.action = jaCall;
        jaActivity.autoGenerateCaption = true;
        mf.objectCollection.objects.push(jaActivity);

        await flow(api, mf, prev.ref, jaActivity);
        prev.ref = jaActivity;
    }

    // Assertions — one AssertUsingExpression call per entry
    // Track list index expansions across all assertions so the same $Var[N] reuses its activity
    const listIndexEmitted = new Map<string, string>();
    const usedVarNames = new Set<string>([
        ...data.objects.map(o => o.variableName),
        ...data.lists.flatMap(l => [l.variableName, ...l.items.map(i => i.variableName)]),
        ...data.primitives.map(p => p.variableName),
        ...(hasReturn ? ["Result"] : []),
    ]);

    for (let ai = 0; ai < data.assertions.length; ai++) {
        const assertion = data.assertions[ai];

        // Expand $List[N] references into ListRange + Head activities
        const { refs, rewritten } = extractListIndexRefs(assertion.expression, listIndexEmitted, usedVarNames);
        if (refs.length > 0) {
            await emitListIndexActivities(api, mf, refs, x, prev);
        }
        const resolvedExpression = rewritten;

        x.val += STEP;

        const assertName = data.assertions.length === 1
            ? `'${data.testName}'`
            : `'${data.testName} - Assertion ${ai + 1}'`;

        const nameMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
        nameMap.parameter = "UnitTesting.AssertUsingExpression.Name";
        nameMap.argument = assertName;

        const valMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
        valMap.parameter = "UnitTesting.AssertUsingExpression.Expression";
        valMap.argument = resolvedExpression;

        const msgMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
        msgMap.parameter = "UnitTesting.AssertUsingExpression.FailureMessage";
        msgMap.argument = assertion.message;

        const stopMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
        stopMap.parameter = "UnitTesting.AssertUsingExpression.StopOnFailure";
        stopMap.argument = assertion.stopOnFailure ? "true" : "false";

        const assertCall = await api.createElement<Microflows.MicroflowCall>("Microflows$MicroflowCall", {});
        assertCall.microflow = "UnitTesting.AssertUsingExpression";
        assertCall.parameterMappings.push(nameMap);
        assertCall.parameterMappings.push(valMap);
        assertCall.parameterMappings.push(msgMap);
        assertCall.parameterMappings.push(stopMap);

        const assertAction = await api.createElement<Microflows.MicroflowCallAction>("Microflows$MicroflowCallAction", {});
        assertAction.microflowCall = assertCall;
        assertAction.useReturnVariable = false;
        assertAction.outputVariableName = "";

        const assertAct = await act(api, mf, assertAction, x.val);
        await flow(api, mf, prev.ref, assertAct);
        prev.ref = assertAct;

        const caption = `Assert ${ai + 1}: ${assertion.expression}`;
        const annotationWidth = Math.max(200, caption.length * 7);
        const annotation = await api.createElement<Microflows.Annotation>("Microflows$Annotation", {
            caption,
            x: x.val,
            y: Y - 100,
        });
        annotation.size = { width: annotationWidth, height: 40 };
        mf.objectCollection.objects.push(annotation);
    }

    // Gherkin annotation (top-left, if provided)
    if (data.gherkinText.trim()) {
        const gherkinLines = data.gherkinText.trim().split("\n").length;
        const gherkinAnnotation = await api.createElement<Microflows.Annotation>("Microflows$Annotation", {
            caption: data.gherkinText.trim(),
            x: START_X + STEP,
            y: Y - 120 - (gherkinLines * 8),
        });
        gherkinAnnotation.size = { width: 350, height: Math.max(60, gherkinLines * 16 + 20) };
        mf.objectCollection.objects.push(gherkinAnnotation);
    }

    // Faker config annotation (hidden, bottom-right, stores config for round-tripping)
    const fakerMeta = collectFakerConfigs(data);
    if (fakerMeta) {
        const metaCaption = `__FAKER_CONFIG__${JSON.stringify(fakerMeta)}`;
        const metaAnnotation = await api.createElement<Microflows.Annotation>("Microflows$Annotation", {
            caption: metaCaption,
            x: x.val + STEP,
            y: Y + 200,
        });
        metaAnnotation.size = { width: 10, height: 10 };
        mf.objectCollection.objects.push(metaAnnotation);
    }

    // End event
    x.val += STEP;
    const endEvent = await end(api, mf, x.val, "true");
    const rt = await api.createElement<DataTypes.BooleanType>("DataTypes$BooleanType", {});
    mf.microflowReturnType = rt;
    await flow(api, mf, prev.ref, endEvent);
}

// ═════════════════════════════════════════════════════════════════════════════
// List index expansion: $Var[N]/Attr → ListRange + Head activities
// ═════════════════════════════════════════════════════════════════════════════

interface ListIndexRef {
    listVar: string;
    index: number;
    outputVar: string;
    rangeVar?: string;
}

function extractListIndexRefs(
    expression: string,
    emitted: Map<string, string>,
    usedVarNames: Set<string>
): { refs: ListIndexRef[]; rewritten: string } {
    const refs: ListIndexRef[] = [];

    // Matches: $Var[N], $Var.at(N)
    // Followed optionally by / or . for attribute access (kept in output)
    const pattern = /\$([A-Za-z_]\w*)(?:\[(\d+)\]|\.at\((\d+)\))([./])?/g;

    const rewritten = expression.replace(
        pattern,
        (_match, varName: string, bracketIdx: string | undefined, dotAtIdx: string | undefined, separator: string | undefined) => {
            const idxStr = bracketIdx ?? dotAtIdx;
            if (!idxStr) return _match;

            const key = `${varName}[${idxStr}]`;
            if (emitted.has(key)) return `$${emitted.get(key)!}${separator === "." ? "/" : separator ?? ""}`;

            const idx = Math.max(1, parseInt(idxStr, 10));
            let outputVar = `${varName}_Item${idx}`;
            while (usedVarNames.has(outputVar)) outputVar += "_";
            usedVarNames.add(outputVar);

            let rangeVar: string | undefined;
            if (idx > 1) {
                rangeVar = `${varName}_Range${idx}`;
                while (usedVarNames.has(rangeVar)) rangeVar += "_";
                usedVarNames.add(rangeVar);
            }

            emitted.set(key, outputVar);
            refs.push({ listVar: varName, index: idx, outputVar, rangeVar });
            // Normalise .attribute to /attribute (Mendix path syntax)
            return `$${outputVar}${separator === "." ? "/" : separator ?? ""}`;
        }
    );

    return { refs, rewritten };
}

async function emitListIndexActivities(
    api: MicroflowsApi,
    mf: LoadedMicroflow,
    refs: ListIndexRef[],
    x: { val: number },
    prev: { ref: any }
): Promise<void> {
    for (const ref of refs) {
        if (ref.index > 1 && ref.rangeVar) {
            x.val += STEP;
            const customRange = await api.createElement<Microflows.CustomRange>("Microflows$CustomRange", {});
            customRange.limitExpression = "1";
            customRange.offsetExpression = String(ref.index - 1);

            const rangeOp = await api.createElement<Microflows.ListRange>("Microflows$ListRange", {});
            rangeOp.listVariableName = ref.listVar;
            rangeOp.customRange = customRange;

            const rangeAction = await api.createElement<Microflows.ListOperationAction>("Microflows$ListOperationAction", {});
            rangeAction.operation = rangeOp;
            rangeAction.outputVariableName = ref.rangeVar;

            const rangeAct = await act(api, mf, rangeAction, x.val);
            await flow(api, mf, prev.ref, rangeAct);
            prev.ref = rangeAct;
        }

        x.val += STEP;
        const headOp = await api.createElement<Microflows.Head>("Microflows$Head", {});
        headOp.listVariableName = ref.rangeVar ?? ref.listVar;

        const headAction = await api.createElement<Microflows.ListOperationAction>("Microflows$ListOperationAction", {});
        headAction.operation = headOp;
        headAction.outputVariableName = ref.outputVar;

        const headAct = await act(api, mf, headAction, x.val);
        await flow(api, mf, prev.ref, headAct);
        prev.ref = headAct;
    }
}

// ═════════════════════════════════════════════════════════════════════════════
// Faker config round-tripping
// ═════════════════════════════════════════════════════════════════════════════

import type { FakerConfig } from "../shared/types";

interface FakerConfigMeta {
    objects?: Record<string, Record<string, FakerConfig>>;
    lists?: Record<string, Record<string, FakerConfig>>;
    primitives?: Record<string, FakerConfig>;
}

function collectFakerConfigs(data: TestPreviewData): FakerConfigMeta | null {
    const meta: FakerConfigMeta = {};
    let hasAny = false;

    for (const obj of data.objects) {
        for (const attr of obj.attributes) {
            if (attr.fakerConfig) {
                if (!meta.objects) meta.objects = {};
                if (!meta.objects[obj.variableName]) meta.objects[obj.variableName] = {};
                meta.objects[obj.variableName][attr.name] = attr.fakerConfig;
                hasAny = true;
            }
        }
    }
    for (const list of data.lists) {
        for (const item of list.items) {
            for (const attr of item.attributes) {
                if (attr.fakerConfig) {
                    if (!meta.lists) meta.lists = {};
                    if (!meta.lists[list.variableName]) meta.lists[list.variableName] = {};
                    meta.lists[list.variableName][attr.name] = attr.fakerConfig;
                    hasAny = true;
                }
            }
        }
    }
    for (const prim of data.primitives) {
        if (prim.fakerConfig) {
            if (!meta.primitives) meta.primitives = {};
            meta.primitives[prim.variableName] = prim.fakerConfig;
            hasAny = true;
        }
    }

    return hasAny ? meta : null;
}

function applyFakerConfigs(data: TestPreviewData, meta: FakerConfigMeta): void {
    if (meta.objects) {
        for (const obj of data.objects) {
            const objCfg = meta.objects[obj.variableName];
            if (!objCfg) continue;
            for (const attr of obj.attributes) {
                if (objCfg[attr.name]) attr.fakerConfig = objCfg[attr.name];
            }
        }
    }
    if (meta.lists) {
        for (const list of data.lists) {
            const listCfg = meta.lists[list.variableName];
            if (!listCfg) continue;
            for (const item of list.items) {
                for (const attr of item.attributes) {
                    if (listCfg[attr.name]) attr.fakerConfig = listCfg[attr.name];
                }
            }
        }
    }
    if (meta.primitives) {
        for (const prim of data.primitives) {
            if (meta.primitives[prim.variableName]) prim.fakerConfig = meta.primitives[prim.variableName];
        }
    }
}

// ═════════════════════════════════════════════════════════════════════════════
// Helpers
// ═════════════════════════════════════════════════════════════════════════════

async function analyzeParameter(
    param: { name: string; parameterType: { $Type: string; [key: string]: any } },
    studioPro: StudioProApi
): Promise<ParameterInfo> {
    const dt = param.parameterType;
    const base: ParameterInfo = { name: param.name, kind: "Other" };

    if (dt.$Type === "DataTypes$ObjectType" || dt.$Type === "DataTypes$ListType") {
        const entityQualified: string = (dt as any).entity;
        const [modName, entName] = entityQualified.split(".");
        base.kind = dt.$Type === "DataTypes$ObjectType" ? "Object" : "List";
        base.entityQualifiedName = entityQualified;
        base.moduleName = modName;
        base.entityName = entName;
        base.attributes = await getEntityAttributes(studioPro, modName, entName, entityQualified);
    } else {
        base.kind = dataTypeToKind(dt.$Type);
        if (dt.$Type === "DataTypes$EnumerationType") {
            base.enumerationName = (dt as any).enumeration;
        }
    }
    return base;
}

function classifyDataType(dt: { $Type: string; [key: string]: any }): ReturnTypeInfo {
    if (dt.$Type === "DataTypes$ObjectType" || dt.$Type === "DataTypes$ListType") {
        return {
            kind: dt.$Type === "DataTypes$ObjectType" ? "Object" : "List",
            entityQualifiedName: (dt as any).entity,
        };
    }
    return { kind: dataTypeToKind(dt.$Type) };
}

function dataTypeToKind(typeName: string): ParameterInfo["kind"] {
    const map: Record<string, ParameterInfo["kind"]> = {
        "DataTypes$BooleanType": "Boolean",
        "DataTypes$IntegerType": "Integer",
        "DataTypes$DecimalType": "Decimal",
        "DataTypes$FloatType": "Decimal",
        "DataTypes$StringType": "String",
        "DataTypes$DateTimeType": "DateTime",
        "DataTypes$EnumerationType": "Enumeration",
        "DataTypes$VoidType": "Void",
    };
    return map[typeName] ?? "Other";
}

// Cache so each module's domain model is loaded at most once per analysis run
const domainModelCache = new Map<string, Promise<any>>();

function loadDomainModel(studioPro: StudioProApi, moduleName: string): Promise<any> {
    let p = domainModelCache.get(moduleName);
    if (!p) {
        p = withTimeout(studioPro.app.model.domainModels.getDomainModel(moduleName), 30000)
            .catch(() => null);
        domainModelCache.set(moduleName, p);
    }
    return p;
}

async function getEntityAttributes(
    studioPro: StudioProApi,
    moduleName: string,
    entityName: string,
    entityQualified: string
): Promise<InternalAttrInfo[]> {
    const dm = await loadDomainModel(studioPro, moduleName);
    if (!dm) return [];
    const entity = dm.entities.find((e: any) => e.name === entityName);
    if (!entity) return [];
    return entity.attributes.map((attr: any) => ({
        name: attr.name,
        qualifiedName: `${entityQualified}.${attr.name}`,
        typeName: attr.type.$Type,
        enumerationName: attr.type.$Type === "DomainModels$EnumerationAttributeType"
            ? (attr.type as any).enumeration : undefined,
    }));
}


function generateAttributeValues(attrs: InternalAttrInfo[]): AttributeValue[] {
    return attrs.map(attr => {
        const enumerationValues = attr.enumerationName ? enumValueCache[attr.enumerationName] : undefined;
        return {
            name: attr.name,
            qualifiedName: attr.qualifiedName,
            typeName: attr.typeName,
            value: randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationValues }),
            enumerationName: attr.enumerationName,
            enumerationValues,
        };
    });
}

function regenerateAttributeValue(attr: AttributeValue): string | null {
    return randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationValues: attr.enumerationValues });
}

async function getOrCreateFolder(
    projectsApi: StudioProApi["app"]["model"]["projects"],
    moduleId: string,
    folderName: string
): Promise<string> {
    const existing = await projectsApi.getFolder(moduleId, folderName);
    if (existing) return existing.$ID;
    const created = await projectsApi.addFolder(moduleId, folderName);
    return created.$ID;
}

function buildAssertExpression(returnType: ReturnTypeInfo): string {
    switch (returnType.kind) {
        case "Boolean": return "$Result";
        case "Object": return "$Result != empty";
        case "List": return "length($Result) > 0";
        case "String": return "$Result != ''";
        case "Integer":
        case "Decimal": return "$Result != empty";
        case "Void":
        default: return "true";
    }
}

function kindToDataType(kind: string): string {
    const map: Record<string, string> = {
        "Boolean": "DataTypes$BooleanType",
        "Integer": "DataTypes$IntegerType",
        "Decimal": "DataTypes$DecimalType",
        "String": "DataTypes$StringType",
        "DateTime": "DataTypes$DateTimeType",
        "Enumeration": "DataTypes$EnumerationType",
    };
    return map[kind] ?? "DataTypes$StringType";
}

type CreateVarType = NonNullable<NonNullable<Microflows.CreateVariableAction["$CreationOptions"]>["variableType"]>;

function kindToCreationVarType(kind: string): CreateVarType {
    const map: Record<string, CreateVarType> = {
        "Boolean": "Boolean",
        "Integer": "Integer",
        "Decimal": "Decimal",
        "String": "String",
        "DateTime": "DateTime",
    };
    return map[kind] ?? "String";
}

function capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function claimUniqueName(baseName: string, existingNames: Set<string | undefined>): string {
    if (!existingNames.has(baseName)) {
        existingNames.add(baseName);
        return baseName;
    }
    let suffix = 2;
    while (existingNames.has(`${baseName}_${suffix}`)) suffix++;
    const uniqueName = `${baseName}_${suffix}`;
    existingNames.add(uniqueName);
    return uniqueName;
}

// ─── Enumeration value cache ────────────────────────────────────────────────
// Maps "Module.EnumName" → ["Module.EnumName.Value1", "Module.EnumName.Value2", ...]
const enumValueCache: Record<string, string[]> = {};

function clearCaches(): void {
    domainModelCache.clear();
    Object.keys(enumValueCache).forEach(k => delete enumValueCache[k]);
}

async function preloadEnumValues(
    studioPro: StudioProApi,
    attrs: Array<{ typeName: string; enumerationName?: string }>
): Promise<void> {
    const enumsToLoad = new Set<string>();
    for (const attr of attrs) {
        if (attr.typeName === "DomainModels$EnumerationAttributeType" && attr.enumerationName) {
            if (!enumValueCache[attr.enumerationName]) {
                enumsToLoad.add(attr.enumerationName);
            }
        }
    }
    if (enumsToLoad.size === 0) return;

    const enumsApi = studioPro.app.model.enumerations;
    await Promise.all([...enumsToLoad].map(async (enumQualified) => {
        try {
            const allEnums = await withTimeout(
                enumsApi.loadAll(u => u.name === enumQualified.split(".").pop(), 5),
                5000
            );
            for (const enumDoc of allEnums) {
                const values = safeArray(enumDoc.values);
                if (values.length > 0) {
                    const moduleName = enumQualified.split(".")[0];
                    const enumName = enumQualified.split(".").pop() ?? "";
                    enumValueCache[enumQualified] = values.map(
                        (v: any) => `${moduleName}.${enumName}.${v.name}`
                    );
                }
            }
        } catch { /* timeout or error — skip */ }
    }));
}

