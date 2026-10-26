import type { StudioProApi, Microflows, DataTypes } from "@mendix/extensions-api";
import { faker } from "@faker-js/faker";
import type {
    TestPreviewData, ObjectData, ListData, PrimitiveData,
    ParameterMapping, AttributeValue,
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

    const mxModule = await withTimeout(projectsApi.getModule(moduleName), 10000);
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
        assertExpression,
        assertMessage: `'Assertion failed for ${sourceMfQualifiedName}'`,
        returnTypeKind: returnType.kind,
        stopOnFailure: false,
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

    const mxModule = await projectsApi.getModule(moduleName);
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
    let assertExpression = "true";
    let assertMessage = `'Assertion failed'`;
    let stopOnFailure = false;
    let useValidationFeedback = false;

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

    for (const act of activities) {
        const action = act.action;
        if (!action) continue;

        if (action.$Type === "Microflows$CreateObjectAction") {
            const entity = action.entity ?? "";
            const [modName, entName] = entity.split(".");
            let attrs = await parseAttributeValues(safeArray(action.items), studioPro);

            // If no attributes were parsed from member changes, look up from domain model
            if (attrs.length === 0 && modName && entName) {
                const dmAttrs = await getEntityAttributes(studioPro, modName, entName, entity);
                await preloadEnumValues(studioPro, dmAttrs);
                attrs = dmAttrs.map(a => ({
                    name: a.name,
                    qualifiedName: a.qualifiedName,
                    typeName: a.typeName,
                    value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationName: a.enumerationName }),
                    enumerationName: a.enumerationName,
                    enumerationValues: a.enumerationName ? enumValueCache[a.enumerationName] : undefined,
                }));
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
            if (kind !== "Other" && kind !== "Void") {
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
                // Parse assert parameters
                const mappings = safeArray(call?.parameterMappings);
                for (const m of mappings) {
                    const param = (m.parameter ?? "") as string;
                    if (param.endsWith(".Expression")) assertExpression = m.argument ?? "true";
                    else if (param.endsWith(".FailureMessage")) assertMessage = m.argument ?? "";
                    else if (param.endsWith(".StopOnFailure")) stopOnFailure = (m.argument ?? "false") === "true";
                }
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
            templateAttrs = dmAttrs.map(a => ({
                name: a.name,
                qualifiedName: a.qualifiedName,
                typeName: a.typeName,
                value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationName: a.enumerationName }),
                enumerationName: a.enumerationName,
                enumerationValues: a.enumerationName ? enumValueCache[a.enumerationName] : undefined,
            }));

            // If there are items but they had empty attributes, enrich them too
            for (const item of items) {
                if (item.attributes.length === 0) {
                    item.attributes = templateAttrs.map(a => ({ ...a, value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationName: a.enumerationName }) }));
                }
            }
        }

        // If list has no items, add one default item
        if (items.length === 0 && templateAttrs.length > 0) {
            items.push({
                variableName: `New${entName}_1`,
                entityQualifiedName: entity,
                entityName: entName ?? "",
                attributes: templateAttrs.map(a => ({ ...a, value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationName: a.enumerationName }) })),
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

    return {
        testName,
        subName: `SUB_SetupTestData_${testName}`,
        utName: mfName,
        moduleName,
        sourceMfQualifiedName,
        containerId,
        objects,
        lists,
        primitives,
        parameterMappings,
        assertExpression,
        assertMessage,
        returnTypeKind: rtKind !== "Other" ? rtKind : returnTypeKind,
        stopOnFailure,
        useValidationFeedback,
        gherkinText: "",
        editMode: true,
        existingUtId: documentId,
    };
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
): Promise<void> {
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
    const a = await api.createElement<Microflows.ActionActivity>("Microflows$ActionActivity", {});
    a.action = action;
    a.relativeMiddlePoint = { x, y: Y };
    a.size = ACTIVITY_SIZE;
    a.autoGenerateCaption = true;
    mf.objectCollection.objects.push(a);
    return a;
}

async function flow(mf: LoadedMicroflow, origin: { $ID: string }, dest: { $ID: string }) {
    return mf.addSequenceFlow({
        originConnectionIndex: 1, originId: origin.$ID,
        destinationConnectionIndex: 3, destinationId: dest.$ID,
    });
}

async function end(api: MicroflowsApi, mf: LoadedMicroflow, x: number, returnValue: string) {
    const e = await api.createElement<Microflows.EndEvent>("Microflows$EndEvent", {});
    e.relativeMiddlePoint = { x, y: Y };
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
    await flow(mf, prev.ref, a);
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
        const cva = await api.createElement<Microflows.CreateVariableAction>("Microflows$CreateVariableAction", {});
        cva.variableName = prim.variableName;
        cva.initialValue = prim.value;
        const vt = await api.createElement<DataTypes.DataType>(kindToDataType(prim.kind) as DataTypes.DataType["$Type"], {});
        cva.variableType = vt;
        const va = await act(api, mf, cva, x.val);
        await flow(mf, prev.ref, va);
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
        await flow(mf, prev.ref, la);
        prev.ref = la;

        for (const item of list.items) {
            await buildCreateObject(api, mf, item, x, prev);

            x.val += STEP;
            const addAction = await api.createElement<Microflows.ChangeListAction>("Microflows$ChangeListAction", {});
            addAction.changeVariableName = list.variableName;
            addAction.value = `$${item.variableName}`;
            addAction.type = "Add";
            const aa = await act(api, mf, addAction, x.val);
            await flow(mf, prev.ref, aa);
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
    await flow(mf, prev.ref, callAct);
    prev.ref = callAct;

    // Annotation left-aligned above the first action showing which microflow is asserted
    const callAnnotation = await api.createElement<Microflows.Annotation>("Microflows$Annotation", {});
    const callCaption = `Asserting microflow: ${data.sourceMfQualifiedName}`;
    callAnnotation.caption = callCaption;
    const callAnnotationWidth = Math.max(200, callCaption.length * 7);
    const firstActionLeft = (START_X + STEP) - ACTIVITY_SIZE.width / 2;
    callAnnotation.relativeMiddlePoint = { x: firstActionLeft + callAnnotationWidth / 2, y: Y - 100 };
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

        const jaActivity = await api.createElement<Microflows.ActionActivity>("Microflows$ActionActivity", {});
        jaActivity.relativeMiddlePoint = { x: x.val, y: Y };
        jaActivity.size = ACTIVITY_SIZE;
        jaActivity.action = jaCall;
        jaActivity.autoGenerateCaption = true;
        mf.objectCollection.objects.push(jaActivity);

        await flow(mf, prev.ref, jaActivity);
        prev.ref = jaActivity;
    }

    // Assert — create all mappings first, then the call
    x.val += STEP;

    const nameMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
    nameMap.parameter = "UnitTesting.AssertUsingExpression.Name";
    nameMap.argument = `'${data.testName}'`;

    const valMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
    valMap.parameter = "UnitTesting.AssertUsingExpression.Expression";
    valMap.argument = data.assertExpression;

    const msgMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
    msgMap.parameter = "UnitTesting.AssertUsingExpression.FailureMessage";
    msgMap.argument = data.assertMessage;

    const stopMap = await api.createElement<Microflows.MicroflowCallParameterMapping>("Microflows$MicroflowCallParameterMapping", {});
    stopMap.parameter = "UnitTesting.AssertUsingExpression.StopOnFailure";
    stopMap.argument = data.stopOnFailure ? "true" : "false";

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
    await flow(mf, prev.ref, assertAct);
    prev.ref = assertAct;

    // Annotation above the assert activity showing the expression
    const annotation = await api.createElement<Microflows.Annotation>("Microflows$Annotation", {});
    const caption = `Assert: ${data.assertExpression}`;
    annotation.caption = caption;
    const annotationWidth = Math.max(200, caption.length * 7);
    annotation.relativeMiddlePoint = { x: x.val, y: Y - 100 };
    annotation.size = { width: annotationWidth, height: 40 };
    mf.objectCollection.objects.push(annotation);

    // Gherkin annotation (top-left, if provided)
    if (data.gherkinText.trim()) {
        const gherkinAnnotation = await api.createElement<Microflows.Annotation>("Microflows$Annotation", {});
        gherkinAnnotation.caption = data.gherkinText.trim();
        const lines = data.gherkinText.trim().split("\n").length;
        gherkinAnnotation.relativeMiddlePoint = { x: START_X + STEP, y: Y - 120 - (lines * 8) };
        gherkinAnnotation.size = { width: 350, height: Math.max(60, lines * 16 + 20) };
        mf.objectCollection.objects.push(gherkinAnnotation);
    }

    // End event
    x.val += STEP;
    const endEvent = await end(api, mf, x.val, "true");
    const rt = await api.createElement<DataTypes.BooleanType>("DataTypes$BooleanType", {});
    mf.microflowReturnType = rt;
    await flow(mf, prev.ref, endEvent);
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
    return attrs.map(attr => ({
        name: attr.name,
        qualifiedName: attr.qualifiedName,
        typeName: attr.typeName,
        value: randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationName: attr.enumerationName }),
        enumerationName: attr.enumerationName,
        enumerationValues: attr.enumerationName ? enumValueCache[attr.enumerationName] : undefined,
    }));
}

function regenerateAttributeValue(attr: AttributeValue): string | null {
    return randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationName: attr.enumerationName });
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
    };
    return map[kind] ?? "DataTypes$StringType";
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

// ─── Faker field patterns & generators ──────────────────────────────────────

const STRING_FIELD_PATTERNS: Array<{ pattern: RegExp; generate: () => string }> = [
    // EN + NL + DE + FR + ES + IT
    { pattern: /^(full_?name|display_?name|person_?name|voornaam_?achternaam|nombre_?completo|nom_?complet|nome_?completo|vollst[aä]ndiger_?name)$/i, generate: () => faker.person.fullName() },
    { pattern: /^(first_?name|given_?name|voornaam|vorname|pr[eé]nom|nombre|nome)$/i,            generate: () => faker.person.firstName() },
    { pattern: /^(last_?name|surname|family_?name|achternaam|nachname|nom_?de_?famille|apellido|cognome)$/i, generate: () => faker.person.lastName() },
    { pattern: /^(prefix|title|salutation|aanhef|anrede|civilit[eé]|tratamiento|titolo)$/i,      generate: () => faker.person.prefix() },
    { pattern: /^(suffix)$/i,                                      generate: () => faker.person.suffix() },
    { pattern: /^(job_?title|function_?title|functie|berufsbezeichnung|titre_?du_?poste|puesto|qualifica)$/i, generate: () => faker.person.jobTitle() },
    { pattern: /e_?mail|correo/i,                                  generate: () => faker.internet.email() },
    { pattern: /phone|telefoon|mobile|mobiel|fax|telefon|t[eé]l[eé]phone|tel[eé]fono|cellulare|handy|portable|m[oó]vil/i, generate: () => faker.phone.number() },
    { pattern: /^(website|homepage|web|url|sitio_?web|site_?web|sito_?web|webseite)$/i, generate: () => faker.internet.url() },
    { pattern: /^(street|straat|street_?name|address_?line_?1|stra[sß]e|rue|calle|via)$/i, generate: () => faker.location.street() },
    { pattern: /^(house_?number|number|huisnummer|nr|hausnummer|num[eé]ro|n[uú]mero)$/i, generate: () => String(faker.number.int({ min: 1, max: 999 })) },
    { pattern: /^(city|stad|plaats|town|stadt|ort|ville|ciudad|citt[aà])$/i, generate: () => faker.location.city() },
    { pattern: /^(state|province|provincie|bundesland|r[eé]gion|provincia|regione)$/i, generate: () => faker.location.state() },
    { pattern: /^(country|land|pays|pa[ií]s|paese)$/i,            generate: () => faker.location.country() },
    { pattern: /^(country_?code|land_?code|code_?pays|c[oó]digo_?pa[ií]s|codice_?paese)$/i, generate: () => faker.location.countryCode() },
    { pattern: /zip|postal|postcode|postleitzahl|plz|code_?postal|c[oó]digo_?postal|codice_?postale|cap$/i, generate: () => faker.location.zipCode() },
    { pattern: /address|adres|adresse|direcci[oó]n|indirizzo/i,   generate: () => faker.location.streetAddress() },
    { pattern: /^(latitude|lat|breitengrad|latitud|latitudine)$/i, generate: () => String(faker.location.latitude()) },
    { pattern: /^(longitude|lng|lon|l[aä]ngengrad|longitud|longitudine)$/i, generate: () => String(faker.location.longitude()) },
    { pattern: /company|bedrijf|organi[sz]ation|unternehmen|firma|entreprise|soci[eé]t[eé]|empresa|azienda|societ[aà]/i, generate: () => faker.company.name() },
    { pattern: /department|afdeling|abteilung|d[eé]partement|departamento|dipartimento|reparto/i, generate: () => faker.commerce.department() },
    { pattern: /user_?name|login|benutzername|nom_?d_?utilisateur|nombre_?de_?usuario|nome_?utente/i, generate: () => faker.internet.username() },
    { pattern: /password|wachtwoord|passwort|kennwort|mot_?de_?passe|contrase[nñ]a|parola_?d_?ordine/i, generate: () => faker.internet.password({ length: 12 }) },
    { pattern: /avatar|profile_?image|photo|foto|profilbild/i,    generate: () => faker.image.avatar() },
    { pattern: /ip_?address|ip$/i,                                 generate: () => faker.internet.ip() },
    { pattern: /^(uuid|guid|external_?id|reference_?id)$/i,       generate: () => faker.string.uuid() },
    { pattern: /^(token|api_?key|secret)$/i,                      generate: () => faker.string.alphanumeric(32) },
    { pattern: /^(price|amount|bedrag|total|subtotal|preis|betrag|prix|montant|precio|importe|prezzo|importo)$/i, generate: () => faker.commerce.price() },
    { pattern: /product_?name|artikel|produktname|nom_?du_?produit|nombre_?del_?producto|nome_?del_?prodotto/i, generate: () => faker.commerce.productName() },
    { pattern: /^(iban)$/i,                                        generate: () => faker.finance.iban() },
    { pattern: /^(bic|swift)$/i,                                   generate: () => faker.finance.bic() },
    { pattern: /currency|w[aä]hrung|devise|moneda|valuta/i,        generate: () => faker.finance.currencyCode() },
    { pattern: /account_?number|rekening|kontonummer|num[eé]ro_?de_?compte|n[uú]mero_?de_?cuenta|numero_?di_?conto/i, generate: () => faker.finance.accountNumber() },
    { pattern: /^(description|omschrijving|summary|samenvatting|bio|about|beschreibung|zusammenfassung|r[eé]sum[eé]|descripci[oó]n|resumen|descrizione|riepilogo)$/i, generate: () => faker.lorem.sentence() },
    { pattern: /^(note|notes|opmerking|remark|comment|toelichting|anmerkung|bemerkung|kommentar|remarque|commentaire|nota|comentario|observaci[oó]n|annotazione|commento)$/i, generate: () => faker.lorem.sentences(2) },
    { pattern: /^(body|content|text|tekst|message|bericht|inhalt|nachricht|contenu|mensaje|contenido|contenuto|messaggio|testo)$/i, generate: () => faker.lorem.paragraph() },
    { pattern: /^(subject|onderwerp|headline|heading|titel|betreff|[uü]berschrift|objet|sujet|asunto|oggetto|titolo)$/i, generate: () => faker.lorem.sentence({ min: 3, max: 6 }) },
    { pattern: /^(label|tag|categor|etikett|[eé]tiquette|etiqueta|etichetta)/i, generate: () => faker.word.noun() },
    { pattern: /^(color|colour|kleur|farbe|couleur|colou?r|colore)$/i, generate: () => faker.color.human() },
    { pattern: /^(code|sku|barcode|article_?code|artikelcode|artikelnummer|c[oó]digo_?art[ií]culo|codice_?articolo)$/i, generate: () => faker.string.alphanumeric(8).toUpperCase() },
    { pattern: /file_?name|bestandsnaam|dateiname|nom_?du_?fichier|nombre_?del_?archivo|nome_?del_?file/i, generate: () => faker.system.fileName() },
    { pattern: /mime_?type|content_?type/i,                        generate: () => faker.system.mimeType() },
    { pattern: /file_?path|directory|dateipfad|verzeichnis|chemin|ruta|percorso/i, generate: () => faker.system.filePath() },
    { pattern: /extension|file_?ext/i,                             generate: () => faker.system.fileExt() },
];

function fakerStringForField(fieldName: string): string {
    for (const { pattern, generate } of STRING_FIELD_PATTERNS) {
        if (pattern.test(fieldName)) return generate();
    }
    if (/name/i.test(fieldName)) return faker.person.fullName();
    return `${fieldName}_${faker.string.alphanumeric(6)}`;
}

// ─── Date/time field patterns ───────────────────────────────────────────────
// Values stay relative to [%CurrentDateTime%] so generated tests keep making
// sense as time passes, instead of drifting past a hardcoded date.

function offset(fn: "addYears" | "addDays" | "addHours", min: number, max: number): string {
    return `${fn}([%CurrentDateTime%], ${faker.number.int({ min, max })})`;
}

// EN + NL + DE + FR + ES + IT. Appointment-like names come before end-date
// names so German "Termin" is not caught by French "terminé".
const DATETIME_FIELD_PATTERNS: Array<{ pattern: RegExp; generate: () => string }> = [
    { pattern: /birth|dob$|geboorte|geburt|naissance|nacimiento|nascita/i,
      generate: () => offset("addYears", -80, -18) },
    { pattern: /appoint|schedul|meeting|planned|planning|afspraak|gepland|termin$|rendez|cita$|appuntamento|deliver|levering|liefer|livraison|entrega|consegna/i,
      generate: () => offset("addDays", 1, 60) },
    { pattern: /expir|due|deadline|valid_?until|vervaldatum|verloop|verfall|f[aä]llig|[eé]ch[eé]ance|vencimiento|scadenza/i,
      generate: () => offset("addDays", 1, 365) },
    { pattern: /modif|chang|updat|gewijzigd|bijgewerkt|[aä]nder|aktualis|cambio|aggiorn|last_?login|last_?seen|laatste|letzte|dernier/i,
      generate: () => offset("addHours", -72, -1) },
    { pattern: /creat|registr|registered|aangemaakt|erstell|angelegt|cr[eé]ation|creaci[oó]n|creazione/i,
      generate: () => offset("addDays", -365, -1) },
    { pattern: /^(end|closed?|complet|finish)|einddatum|afgerond|abschluss|^ende|termina|termin[eé]/i,
      generate: () => offset("addDays", -30, 0) },
    { pattern: /^(start|begin)|startdat|ingangsdatum|^beginn|d[eé]but|inicio|inizio/i,
      generate: () => offset("addDays", -30, 30) },
];

function randomDateTimeExpression(fieldName: string): string {
    for (const { pattern, generate } of DATETIME_FIELD_PATTERNS) {
        if (pattern.test(fieldName)) return generate();
    }
    return offset("addDays", -365, 365);
}

function escapeMendixString(value: string): string {
    return value.replace(/'/g, "''");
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

function randomValueExpression(attr: { name: string; typeName: string; enumerationName?: string }): string | null {
    switch (attr.typeName) {
        case "DomainModels$StringAttributeType":
            return `'${escapeMendixString(fakerStringForField(attr.name))}'`;
        case "DomainModels$IntegerAttributeType":
        case "DomainModels$LongAttributeType":
            return String(faker.number.int({ min: 1, max: 99999 }));
        case "DomainModels$AutoNumberAttributeType":
            return null;
        case "DomainModels$DecimalAttributeType":
            return faker.number.float({ min: 0.01, max: 9999.99, fractionDigits: 2 }).toFixed(2);
        case "DomainModels$BooleanAttributeType":
            return String(faker.datatype.boolean());
        case "DomainModels$DateTimeAttributeType":
            return randomDateTimeExpression(attr.name);
        case "DomainModels$HashedStringAttributeType":
            return `'${escapeMendixString(faker.internet.password({ length: 12 }))}'`;
        case "DomainModels$EnumerationAttributeType": {
            if (attr.enumerationName) {
                const values = enumValueCache[attr.enumerationName];
                if (values && values.length > 0) {
                    return values[Math.floor(Math.random() * values.length)];
                }
            }
            return null;
        }
        case "DomainModels$BinaryAttributeType":
            return null;
        default:
            return null;
    }
}

function randomPrimitiveExpression(kind: string, fieldName = ""): string {
    switch (kind) {
        case "Boolean":  return String(faker.datatype.boolean());
        case "Integer":  return String(faker.number.int({ min: 1, max: 99999 }));
        case "Decimal":  return faker.number.float({ min: 0.01, max: 9999.99, fractionDigits: 2 }).toFixed(2);
        case "String":   return `'${escapeMendixString(faker.lorem.word())}'`;
        case "DateTime": return randomDateTimeExpression(fieldName);
        default:         return "''";
    }
}
