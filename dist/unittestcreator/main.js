import {
  era,
  randomPrimitiveExpression,
  randomValueExpression
} from "./chunk-4JIWWKSL.js";

// src/main/test-generator.ts
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), ms))
  ]);
}
function safeArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const arr = Array.from(value);
    if (arr.length > 0) return arr;
  } catch {
  }
  if (typeof value.length === "number") {
    const result = [];
    for (let i = 0; i < value.length; i++) {
      result.push(value[i]);
    }
    if (result.length > 0) return result;
  }
  try {
    const arr = [...value];
    if (arr.length > 0) return arr;
  } catch {
  }
  return [];
}
async function analyzeForPreview(studioPro, documentId) {
  clearCaches();
  const microflowsApi = studioPro.app.model.microflows;
  const projectsApi = studioPro.app.model.projects;
  const sourceMicroflows = await withTimeout(microflowsApi.loadAll((u) => u.$ID === documentId, 1), 1e4);
  const sourceMf = sourceMicroflows[0];
  if (!sourceMf) return null;
  const allUnitsInfo = await withTimeout(microflowsApi.getUnitsInfo(), 1e4);
  const mfInfo = allUnitsInfo.find((u) => u.$ID === documentId);
  const moduleName = mfInfo?.moduleName ?? "";
  const mfName = mfInfo?.name ?? "UnknownMicroflow";
  const modulesApi = studioPro.app.model.modules;
  const mxModule = await withTimeout(modulesApi.getModule(moduleName), 1e4);
  if (!mxModule) return null;
  const allObjects = safeArray(sourceMf.objectCollection?.objects);
  const activities = allObjects.filter(
    (obj) => obj.$Type === "Microflows$ActionActivity"
  );
  const hasShowPage = activities.some(
    (act2) => act2.action?.$Type === "Microflows$ShowPageAction"
  );
  if (hasShowPage) return "show-page";
  const parameterObjects = allObjects.filter(
    (obj) => obj.$Type === "Microflows$MicroflowParameterObject"
  );
  const paramEntityModules = /* @__PURE__ */ new Set();
  for (const paramObj of parameterObjects) {
    const dt = paramObj.variableType;
    if (dt?.$Type === "DataTypes$ObjectType" || dt?.$Type === "DataTypes$ListType") {
      const modName = String(dt.entity ?? "").split(".")[0];
      if (modName) paramEntityModules.add(modName);
    }
  }
  await Promise.all([...paramEntityModules].map((m) => loadDomainModel(studioPro, m)));
  const params = [];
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
    allUnitsInfo.filter((u) => u.moduleName === moduleName).map((u) => u.name)
  );
  const subName = claimUniqueName(`SUB_SetupTestData_${mfName}`, existingNames);
  const utName = claimUniqueName(`UT_${mfName}`, existingNames);
  const allAttrs = params.flatMap((p) => p.attributes ?? []);
  await preloadEnumValues(studioPro, allAttrs);
  const objects = [];
  const lists = [];
  const primitives = [];
  const parameterMappings = [];
  for (const param of params) {
    if (param.kind === "Object" && param.entityQualifiedName && param.entityName) {
      const attrs = generateAttributeValues(param.attributes ?? []);
      const varName = `New${param.entityName}`;
      objects.push({
        variableName: varName,
        entityQualifiedName: param.entityQualifiedName,
        entityName: param.entityName,
        attributes: attrs
      });
      parameterMappings.push({ paramName: param.name, variableExpression: `$${varName}` });
    } else if (param.kind === "List" && param.entityQualifiedName && param.entityName) {
      const templateAttrs = generateAttributeValues(param.attributes ?? []);
      const listVarName = `New${param.entityName}List`;
      const items = [];
      for (let i = 1; i <= 2; i++) {
        items.push({
          variableName: `New${param.entityName}_${i}`,
          entityQualifiedName: param.entityQualifiedName,
          entityName: param.entityName,
          attributes: generateAttributeValues(param.attributes ?? [])
        });
      }
      lists.push({
        variableName: listVarName,
        entityQualifiedName: param.entityQualifiedName,
        entityName: param.entityName,
        items,
        templateAttributes: templateAttrs
      });
      parameterMappings.push({ paramName: param.name, variableExpression: `$${listVarName}` });
    } else if (param.kind === "Enumeration" && param.enumerationName) {
      if (!enumValueCache[param.enumerationName]) {
        await preloadEnumValues(studioPro, [{ typeName: "DomainModels$EnumerationAttributeType", enumerationName: param.enumerationName }]);
      }
      const enumValues = enumValueCache[param.enumerationName] ?? [];
      const varName = `Test${capitalize(param.name)}`;
      const value = enumValues.length > 0 ? enumValues[Math.floor(Math.random() * enumValues.length)] : "empty";
      primitives.push({
        variableName: varName,
        kind: "Enumeration",
        value,
        enumerationName: param.enumerationName,
        enumerationValues: enumValues
      });
      parameterMappings.push({ paramName: param.name, variableExpression: `$${varName}` });
    } else if (param.kind !== "Other" && param.kind !== "Void" && param.kind !== "Enumeration") {
      const primKind = param.kind;
      const varName = `Test${capitalize(param.name)}`;
      primitives.push({
        variableName: varName,
        kind: primKind,
        value: randomPrimitiveExpression(primKind, param.name)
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
      stopOnFailure: false
    }],
    returnTypeKind: returnType.kind,
    useValidationFeedback: false,
    gherkinText: "",
    editMode: false
  };
}
async function parseExistingUtMicroflow(studioPro, documentId) {
  clearCaches();
  const microflowsApi = studioPro.app.model.microflows;
  const projectsApi = studioPro.app.model.projects;
  const loaded = await microflowsApi.loadAll((u) => u.$ID === documentId, 1);
  const mf = loaded[0];
  if (!mf) return null;
  const allUnitsInfo = await microflowsApi.getUnitsInfo();
  const mfInfo = allUnitsInfo.find((u) => u.$ID === documentId);
  const moduleName = mfInfo?.moduleName ?? "";
  const mfName = mfInfo?.name ?? "";
  const modulesApi = studioPro.app.model.modules;
  const mxModule = await modulesApi.getModule(moduleName);
  if (!mxModule) return null;
  const containerId = await getOrCreateFolder(projectsApi, mxModule.$ID, "UnitTests");
  const testName = mfName.replace(/^(UT_|TEST_)/i, "");
  const allObjects = safeArray(mf.objectCollection?.objects);
  const activities = allObjects.filter((o) => o.$Type === "Microflows$ActionActivity");
  const objects = [];
  const lists = [];
  const primitives = [];
  const parameterMappings = [];
  let sourceMfQualifiedName = "";
  let returnTypeKind = "Void";
  let useValidationFeedback = false;
  let testNameFromAssert = "";
  const assertions = [];
  const listItemVarNames = /* @__PURE__ */ new Set();
  const listVarEntities = {};
  const referencedModules = /* @__PURE__ */ new Set();
  for (const act2 of activities) {
    const action = act2.action;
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
  await Promise.all([...referencedModules].map((m) => loadDomainModel(studioPro, m)));
  const listItemsByList = {};
  const createdObjects = {};
  const rangeVars = {};
  const headVars = {};
  for (const act2 of activities) {
    const action = act2.action;
    if (!action) continue;
    if (action.$Type === "Microflows$ListOperationAction") {
      const op = action.operation;
      const outputVar = action.outputVariableName ?? "";
      if (op?.$Type === "Microflows$ListRange") {
        const offset = parseInt(String(op.customRange?.offsetExpression ?? "0"), 10);
        rangeVars[outputVar] = { sourceList: op.listVariableName ?? "", offset };
      }
      if (op?.$Type === "Microflows$Head") {
        const listVar = op.listVariableName ?? "";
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
      if (attrs.length === 0 && modName && entName) {
        const dmAttrs = await getEntityAttributes(studioPro, modName, entName, entity);
        await preloadEnumValues(studioPro, dmAttrs);
        attrs = dmAttrs.map((a) => {
          const enumerationValues = a.enumerationName ? enumValueCache[a.enumerationName] : void 0;
          return {
            name: a.name,
            qualifiedName: a.qualifiedName,
            typeName: a.typeName,
            value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues }),
            enumerationName: a.enumerationName,
            enumerationValues
          };
        });
      }
      const objData = {
        variableName: action.outputVariableName ?? "",
        entityQualifiedName: entity,
        entityName: entName ?? "",
        attributes: attrs
      };
      createdObjects[objData.variableName] = objData;
      if (listItemVarNames.has(objData.variableName)) {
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
        const enumName = action.variableType?.enumeration ?? "";
        if (enumName) {
          await preloadEnumValues(studioPro, [{ typeName: "DomainModels$EnumerationAttributeType", enumerationName: enumName }]);
        }
        const enumValues = enumName ? enumValueCache[enumName] ?? [] : [];
        primitives.push({
          variableName: action.variableName ?? "",
          kind: "Enumeration",
          value: action.initialValue ?? "",
          enumerationName: enumName,
          enumerationValues: enumValues
        });
      } else if (kind !== "Other" && kind !== "Void") {
        primitives.push({
          variableName: action.variableName ?? "",
          kind,
          value: action.initialValue ?? ""
        });
      }
    }
    if (action.$Type === "Microflows$JavaActionCallAction" && action.javaAction === "UnittestCreator.JA_RetrieveErrorsForObject") {
      useValidationFeedback = true;
    }
    if (action.$Type === "Microflows$MicroflowCallAction") {
      const call = action.microflowCall;
      const calledMf = call?.microflow ?? "";
      if (calledMf === "UnitTesting.AssertUsingExpression") {
        const mappings = safeArray(call?.parameterMappings);
        let expr = "true", msg = "'Assertion failed'", stop = false;
        for (const m of mappings) {
          const param = m.parameter ?? "";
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
        for (const [headVar, info] of Object.entries(headVars)) {
          const varRef = `$${headVar}/`;
          const replacement = `$${info.sourceList}.at(${info.index}).`;
          if (expr.includes(varRef)) expr = expr.split(varRef).join(replacement);
          if (msg.includes(varRef)) msg = msg.split(varRef).join(replacement);
          const bareRef = `$${headVar}`;
          const bareReplacement = `$${info.sourceList}.at(${info.index})`;
          if (expr.includes(bareRef)) expr = expr.split(bareRef).join(bareReplacement);
          if (msg.includes(bareRef)) msg = msg.split(bareRef).join(bareReplacement);
        }
        assertions.push({ expression: expr, message: msg, stopOnFailure: stop });
      } else if (calledMf !== "") {
        sourceMfQualifiedName = calledMf;
        if (action.useReturnVariable) {
          returnTypeKind = "Object";
        }
        const mappings = safeArray(call?.parameterMappings);
        for (const m of mappings) {
          const paramQualified = m.parameter ?? "";
          const paramName = paramQualified.split(".").pop() ?? "";
          parameterMappings.push({
            paramName,
            variableExpression: m.argument ?? ""
          });
        }
      }
    }
  }
  for (const [listVar, items] of Object.entries(listItemsByList)) {
    const entity = listVarEntities[listVar] ?? "";
    const [modName, entName] = entity.split(".");
    let templateAttrs = items.length > 0 ? items[0].attributes.map((a) => ({ ...a })) : [];
    if (templateAttrs.length === 0 && modName && entName) {
      const dmAttrs = await getEntityAttributes(studioPro, modName, entName, entity);
      await preloadEnumValues(studioPro, dmAttrs);
      templateAttrs = dmAttrs.map((a) => {
        const enumerationValues = a.enumerationName ? enumValueCache[a.enumerationName] : void 0;
        return {
          name: a.name,
          qualifiedName: a.qualifiedName,
          typeName: a.typeName,
          value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues }),
          enumerationName: a.enumerationName,
          enumerationValues
        };
      });
      for (const item of items) {
        if (item.attributes.length === 0) {
          item.attributes = templateAttrs.map((a) => ({ ...a, value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues: a.enumerationValues }) }));
        }
      }
    }
    if (items.length === 0 && templateAttrs.length > 0) {
      items.push({
        variableName: `New${entName}_1`,
        entityQualifiedName: entity,
        entityName: entName ?? "",
        attributes: templateAttrs.map((a) => ({ ...a, value: randomValueExpression({ name: a.name, typeName: a.typeName, enumerationValues: a.enumerationValues }) }))
      });
    }
    lists.push({
      variableName: listVar,
      entityQualifiedName: entity,
      entityName: entName ?? "",
      items,
      templateAttributes: templateAttrs
    });
  }
  const rtKind = dataTypeToKind(mf.microflowReturnType?.$Type ?? "");
  if (assertions.length === 0) {
    assertions.push({ expression: "true", message: "'Assertion failed'", stopOnFailure: false });
  }
  const parameterChanges = sourceMfQualifiedName ? await detectParameterChanges(studioPro, sourceMfQualifiedName, parameterMappings) : [];
  const arrangeVariables = detectArrangeVariables(activities);
  const annotations = allObjects.filter((o) => o.$Type === "Microflows$Annotation");
  let fakerMeta = null;
  for (const ann of annotations) {
    const caption = ann.caption ?? "";
    if (caption.startsWith("__FAKER_CONFIG__")) {
      try {
        fakerMeta = JSON.parse(caption.slice("__FAKER_CONFIG__".length));
      } catch {
      }
      break;
    }
  }
  const result = {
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
    parameterChanges: parameterChanges.length > 0 ? parameterChanges : void 0,
    arrangeVariables: arrangeVariables.length > 0 ? arrangeVariables : void 0
  };
  if (fakerMeta) applyFakerConfigs(result, fakerMeta);
  return result;
}
async function detectParameterChanges(studioPro, sourceMfQualifiedName, existingMappings) {
  try {
    const [modName, mfName] = sourceMfQualifiedName.split(".");
    if (!modName || !mfName) return [];
    const microflowsApi = studioPro.app.model.microflows;
    const allUnitsInfo = await withTimeout(microflowsApi.getUnitsInfo(), 5e3);
    const mfInfo = allUnitsInfo.find((u) => u.moduleName === modName && u.name === mfName);
    if (!mfInfo) return [];
    const sourceMfs = await withTimeout(microflowsApi.loadAll((u) => u.$ID === mfInfo.$ID, 1), 5e3);
    const sourceMf = sourceMfs[0];
    if (!sourceMf) return [];
    const allObjects = safeArray(sourceMf.objectCollection?.objects);
    const parameterObjects = allObjects.filter(
      (obj) => obj.$Type === "Microflows$MicroflowParameterObject"
    );
    const currentParams = /* @__PURE__ */ new Map();
    for (const p of parameterObjects) {
      currentParams.set(p.name, p);
    }
    const existingParamNames = new Set(existingMappings.map((m) => m.paramName));
    const changes = [];
    for (const [paramName, paramObj] of currentParams) {
      if (existingParamNames.has(paramName)) continue;
      const info = await analyzeParameter(
        { name: paramName, parameterType: paramObj.variableType },
        studioPro
      );
      const change = { type: "added", paramName };
      if (info.kind === "Object" && info.entityQualifiedName && info.entityName) {
        await preloadEnumValues(studioPro, info.attributes ?? []);
        const attrs = generateAttributeValues(info.attributes ?? []);
        const varName = `New${info.entityName}`;
        change.addedObject = {
          variableName: varName,
          entityQualifiedName: info.entityQualifiedName,
          entityName: info.entityName,
          attributes: attrs
        };
        change.addedMapping = { paramName, variableExpression: `$${varName}` };
      } else if (info.kind === "List" && info.entityQualifiedName && info.entityName) {
        await preloadEnumValues(studioPro, info.attributes ?? []);
        const templateAttrs = generateAttributeValues(info.attributes ?? []);
        const listVarName = `New${info.entityName}List`;
        const items = [{
          variableName: `New${info.entityName}_1`,
          entityQualifiedName: info.entityQualifiedName,
          entityName: info.entityName,
          attributes: generateAttributeValues(info.attributes ?? [])
        }];
        change.addedList = {
          variableName: listVarName,
          entityQualifiedName: info.entityQualifiedName,
          entityName: info.entityName,
          items,
          templateAttributes: templateAttrs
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
          enumerationValues: enumValues
        };
        change.addedMapping = { paramName, variableExpression: `$${varName}` };
      } else if (info.kind !== "Other" && info.kind !== "Void" && info.kind !== "Enumeration") {
        const primKind = info.kind;
        const varName = `Test${capitalize(paramName)}`;
        change.addedPrimitive = {
          variableName: varName,
          kind: primKind,
          value: randomPrimitiveExpression(primKind, paramName)
        };
        change.addedMapping = { paramName, variableExpression: `$${varName}` };
      }
      changes.push(change);
    }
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
function detectArrangeVariables(activities) {
  const result = [];
  for (const act2 of activities) {
    const action = act2.action;
    if (!action || action.$Type !== "Microflows$MicroflowCallAction") continue;
    const calledMf = action.microflowCall?.microflow ?? "";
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
async function parseAttributeValues(items, studioPro) {
  const result = [];
  const typeCache = {};
  for (const item of items) {
    if (item.$Type !== "Microflows$MemberChange" || !item.attribute) continue;
    const qualifiedName = item.attribute ?? "";
    const parts = qualifiedName.split(".");
    if (parts.length < 3) continue;
    const modName = parts[0];
    const entName = parts[1];
    const attrName = parts.slice(2).join(".");
    const entityKey = `${modName}.${entName}`;
    if (!typeCache[entityKey]) {
      typeCache[entityKey] = {};
      try {
        const dm = await withTimeout(
          studioPro.app.model.domainModels.getDomainModel(modName),
          5e3
        );
        if (dm) {
          const entity = dm.entities.find((e) => e.name === entName);
          if (entity) {
            for (const attr of entity.attributes) {
              const enumName2 = attr.type.$Type === "DomainModels$EnumerationAttributeType" ? attr.type.enumeration : void 0;
              typeCache[entityKey][attr.name] = { typeName: attr.type.$Type, enumName: enumName2 };
            }
          }
        }
      } catch {
      }
    }
    const cached = typeCache[entityKey][attrName];
    const enumName = cached?.enumName;
    if (enumName) {
      await preloadEnumValues(studioPro, [{ typeName: "DomainModels$EnumerationAttributeType", enumerationName: enumName }]);
    }
    result.push({
      name: attrName,
      qualifiedName,
      typeName: cached?.typeName ?? "",
      value: item.value ?? null,
      enumerationName: enumName,
      enumerationValues: enumName ? enumValueCache[enumName] : void 0
    });
  }
  return result;
}
async function buildMicroflows(studioPro, data) {
  const api = studioPro.app.model.microflows;
  const allUnitsInfo = await api.getUnitsInfo();
  const existingNames = new Set(
    allUnitsInfo.filter((u) => u.moduleName === data.moduleName).map((u) => u.name)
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
async function saveExistingUtMicroflow(studioPro, data) {
  const api = studioPro.app.model.microflows;
  if (!data.existingUtId) {
    throw new Error("No existing UT microflow ID");
  }
  await api.deleteUnit(data.existingUtId);
  const utMf = await api.addMicroflow(data.containerId, { name: data.utName });
  await buildUtMicroflow(api, utMf, data);
  await api.save(utMf);
  await studioPro.ui.messageBoxes.show(
    "info",
    `Unit test microflow updated: ${data.utName}`
  );
}
var Y = 200;
var START_X = 100;
var STEP = 200;
var ACTIVITY_SIZE = { width: 120, height: 60 };
function cleanupDefaults(mf) {
  if (mf.flows.length > 0) mf.flows.pop();
  const startEvent = mf.objectCollection.objects[0];
  mf.objectCollection.objects.pop();
  return startEvent;
}
async function act(api, mf, action, x) {
  const a = await api.createElement("Microflows$ActionActivity", {});
  a.action = action;
  a.relativeMiddlePoint = { x, y: Y };
  a.size = ACTIVITY_SIZE;
  a.autoGenerateCaption = true;
  mf.objectCollection.objects.push(a);
  return a;
}
async function flow(api, mf, origin, dest) {
  const sf = await api.createElement("Microflows$SequenceFlow", {
    originConnectionIndex: 1,
    originId: origin.$ID,
    destinationConnectionIndex: 3,
    destinationId: dest.$ID
  });
  mf.flows.push(sf);
  return sf;
}
async function end(api, mf, x, returnValue) {
  const e = await api.createElement("Microflows$EndEvent", {});
  e.relativeMiddlePoint = { x, y: Y };
  e.returnValue = returnValue;
  mf.objectCollection.objects.push(e);
  return e;
}
async function buildCreateObject(api, mf, obj, x, prev) {
  x.val += STEP;
  const ca = await api.createElement("Microflows$CreateObjectAction", {});
  ca.entity = obj.entityQualifiedName;
  ca.outputVariableName = obj.variableName;
  ca.commit = "No";
  ca.refreshInClient = false;
  for (const attr of obj.attributes) {
    if (attr.value !== null) {
      const mc = await api.createElement("Microflows$MemberChange", {});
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
async function buildUtMicroflow(api, mf, data) {
  const startEvent = cleanupDefaults(mf);
  const x = { val: START_X };
  const prev = { ref: startEvent };
  for (const prim of data.primitives) {
    x.val += STEP;
    const cva = await api.createElement("Microflows$CreateVariableAction", {});
    cva.variableName = prim.variableName;
    cva.initialValue = prim.value;
    const vt = await api.createElement(kindToDataType(prim.kind), {});
    if (prim.kind === "Enumeration" && prim.enumerationName) {
      vt.enumeration = prim.enumerationName;
    }
    cva.variableType = vt;
    const va = await act(api, mf, cva, x.val);
    await flow(api, mf, prev.ref, va);
    prev.ref = va;
  }
  for (const obj of data.objects) {
    await buildCreateObject(api, mf, obj, x, prev);
  }
  for (const list of data.lists) {
    x.val += STEP;
    const cla = await api.createElement("Microflows$CreateListAction", {});
    cla.entity = list.entityQualifiedName;
    cla.outputVariableName = list.variableName;
    const la = await act(api, mf, cla, x.val);
    await flow(api, mf, prev.ref, la);
    prev.ref = la;
    for (const item of list.items) {
      await buildCreateObject(api, mf, item, x, prev);
      x.val += STEP;
      const addAction = await api.createElement("Microflows$ChangeListAction", {});
      addAction.changeVariableName = list.variableName;
      addAction.value = `$${item.variableName}`;
      addAction.type = "Add";
      const aa = await act(api, mf, addAction, x.val);
      await flow(api, mf, prev.ref, aa);
      prev.ref = aa;
    }
  }
  x.val += STEP;
  const sourceMappings = [];
  for (const pm of data.parameterMappings) {
    const mapping = await api.createElement("Microflows$MicroflowCallParameterMapping", {});
    mapping.parameter = `${data.sourceMfQualifiedName}.${pm.paramName}`;
    mapping.argument = pm.variableExpression;
    sourceMappings.push(mapping);
  }
  const mfCall = await api.createElement("Microflows$MicroflowCall", {});
  mfCall.microflow = data.sourceMfQualifiedName;
  for (const m of sourceMappings) mfCall.parameterMappings.push(m);
  const callAction = await api.createElement("Microflows$MicroflowCallAction", {});
  callAction.microflowCall = mfCall;
  const hasReturn = data.returnTypeKind !== "Void" && data.returnTypeKind !== "Other";
  callAction.useReturnVariable = hasReturn;
  callAction.outputVariableName = hasReturn ? "Result" : "";
  const callAct = await act(api, mf, callAction, x.val);
  await flow(api, mf, prev.ref, callAct);
  prev.ref = callAct;
  const callCaption = `Asserting microflow: ${data.sourceMfQualifiedName}`;
  const callAnnotation = await api.createElement("Microflows$Annotation", { caption: callCaption });
  const callAnnotationWidth = Math.max(200, callCaption.length * 7);
  const firstActionLeft = START_X + STEP - ACTIVITY_SIZE.width / 2;
  callAnnotation.relativeMiddlePoint = { x: firstActionLeft + callAnnotationWidth / 2, y: Y - 100 };
  callAnnotation.size = { width: callAnnotationWidth, height: 40 };
  mf.objectCollection.objects.push(callAnnotation);
  if (data.useValidationFeedback && data.objects.length > 0) {
    const obj = data.objects[0];
    x.val += STEP;
    const paramValue = await api.createElement("Microflows$BasicCodeActionParameterValue", {});
    paramValue.argument = `$${obj.variableName}`;
    const paramMapping = await api.createElement("Microflows$JavaActionParameterMapping", {});
    paramMapping.parameter = "UnittestCreator.JA_RetrieveErrorsForObject.MxObject";
    paramMapping.parameterValue = paramValue;
    const jaCall = await api.createElement("Microflows$JavaActionCallAction", {});
    jaCall.javaAction = "UnittestCreator.JA_RetrieveErrorsForObject";
    jaCall.parameterMappings.push(paramMapping);
    jaCall.useReturnVariable = true;
    jaCall.outputVariableName = `ErrorList_${obj.entityName}`;
    const jaActivity = await api.createElement("Microflows$ActionActivity", {});
    jaActivity.relativeMiddlePoint = { x: x.val, y: Y };
    jaActivity.size = ACTIVITY_SIZE;
    jaActivity.action = jaCall;
    jaActivity.autoGenerateCaption = true;
    mf.objectCollection.objects.push(jaActivity);
    await flow(api, mf, prev.ref, jaActivity);
    prev.ref = jaActivity;
  }
  const listIndexEmitted = /* @__PURE__ */ new Map();
  const usedVarNames = /* @__PURE__ */ new Set([
    ...data.objects.map((o) => o.variableName),
    ...data.lists.flatMap((l) => [l.variableName, ...l.items.map((i) => i.variableName)]),
    ...data.primitives.map((p) => p.variableName),
    ...hasReturn ? ["Result"] : []
  ]);
  for (let ai = 0; ai < data.assertions.length; ai++) {
    const assertion = data.assertions[ai];
    const { refs, rewritten } = extractListIndexRefs(assertion.expression, listIndexEmitted, usedVarNames);
    if (refs.length > 0) {
      await emitListIndexActivities(api, mf, refs, x, prev);
    }
    const resolvedExpression = rewritten;
    x.val += STEP;
    const assertName = data.assertions.length === 1 ? `'${data.testName}'` : `'${data.testName} - Assertion ${ai + 1}'`;
    const nameMap = await api.createElement("Microflows$MicroflowCallParameterMapping", {});
    nameMap.parameter = "UnitTesting.AssertUsingExpression.Name";
    nameMap.argument = assertName;
    const valMap = await api.createElement("Microflows$MicroflowCallParameterMapping", {});
    valMap.parameter = "UnitTesting.AssertUsingExpression.Expression";
    valMap.argument = resolvedExpression;
    const msgMap = await api.createElement("Microflows$MicroflowCallParameterMapping", {});
    msgMap.parameter = "UnitTesting.AssertUsingExpression.FailureMessage";
    msgMap.argument = assertion.message;
    const stopMap = await api.createElement("Microflows$MicroflowCallParameterMapping", {});
    stopMap.parameter = "UnitTesting.AssertUsingExpression.StopOnFailure";
    stopMap.argument = assertion.stopOnFailure ? "true" : "false";
    const assertCall = await api.createElement("Microflows$MicroflowCall", {});
    assertCall.microflow = "UnitTesting.AssertUsingExpression";
    assertCall.parameterMappings.push(nameMap);
    assertCall.parameterMappings.push(valMap);
    assertCall.parameterMappings.push(msgMap);
    assertCall.parameterMappings.push(stopMap);
    const assertAction = await api.createElement("Microflows$MicroflowCallAction", {});
    assertAction.microflowCall = assertCall;
    assertAction.useReturnVariable = false;
    assertAction.outputVariableName = "";
    const assertAct = await act(api, mf, assertAction, x.val);
    await flow(api, mf, prev.ref, assertAct);
    prev.ref = assertAct;
    const caption = `Assert ${ai + 1}: ${assertion.expression}`;
    const annotation = await api.createElement("Microflows$Annotation", { caption });
    const annotationWidth = Math.max(200, caption.length * 7);
    annotation.relativeMiddlePoint = { x: x.val, y: Y - 100 };
    annotation.size = { width: annotationWidth, height: 40 };
    mf.objectCollection.objects.push(annotation);
  }
  if (data.gherkinText.trim()) {
    const gherkinAnnotation = await api.createElement("Microflows$Annotation", { caption: data.gherkinText.trim() });
    const lines = data.gherkinText.trim().split("\n").length;
    gherkinAnnotation.relativeMiddlePoint = { x: START_X + STEP, y: Y - 120 - lines * 8 };
    gherkinAnnotation.size = { width: 350, height: Math.max(60, lines * 16 + 20) };
    mf.objectCollection.objects.push(gherkinAnnotation);
  }
  const fakerMeta = collectFakerConfigs(data);
  if (fakerMeta) {
    const metaCaption = `__FAKER_CONFIG__${JSON.stringify(fakerMeta)}`;
    const metaAnnotation = await api.createElement("Microflows$Annotation", { caption: metaCaption });
    metaAnnotation.relativeMiddlePoint = { x: x.val + STEP, y: Y + 200 };
    metaAnnotation.size = { width: 10, height: 10 };
    mf.objectCollection.objects.push(metaAnnotation);
  }
  x.val += STEP;
  const endEvent = await end(api, mf, x.val, "true");
  const rt = await api.createElement("DataTypes$BooleanType", {});
  mf.microflowReturnType = rt;
  await flow(api, mf, prev.ref, endEvent);
}
function extractListIndexRefs(expression, emitted, usedVarNames) {
  const refs = [];
  const pattern = /\$([A-Za-z_]\w*)(?:\[(\d+)\]|\.at\((\d+)\))([./])?/g;
  const rewritten = expression.replace(
    pattern,
    (_match, varName, bracketIdx, dotAtIdx, separator) => {
      const idxStr = bracketIdx ?? dotAtIdx;
      if (!idxStr) return _match;
      const key = `${varName}[${idxStr}]`;
      if (emitted.has(key)) return `$${emitted.get(key)}${separator === "." ? "/" : separator ?? ""}`;
      const idx = Math.max(1, parseInt(idxStr, 10));
      let outputVar = `${varName}_Item${idx}`;
      while (usedVarNames.has(outputVar)) outputVar += "_";
      usedVarNames.add(outputVar);
      let rangeVar;
      if (idx > 1) {
        rangeVar = `${varName}_Range${idx}`;
        while (usedVarNames.has(rangeVar)) rangeVar += "_";
        usedVarNames.add(rangeVar);
      }
      emitted.set(key, outputVar);
      refs.push({ listVar: varName, index: idx, outputVar, rangeVar });
      return `$${outputVar}${separator === "." ? "/" : separator ?? ""}`;
    }
  );
  return { refs, rewritten };
}
async function emitListIndexActivities(api, mf, refs, x, prev) {
  for (const ref of refs) {
    if (ref.index > 1 && ref.rangeVar) {
      x.val += STEP;
      const customRange = await api.createElement("Microflows$CustomRange", {});
      customRange.limitExpression = "1";
      customRange.offsetExpression = String(ref.index - 1);
      const rangeOp = await api.createElement("Microflows$ListRange", {});
      rangeOp.listVariableName = ref.listVar;
      rangeOp.customRange = customRange;
      const rangeAction = await api.createElement("Microflows$ListOperationAction", {});
      rangeAction.operation = rangeOp;
      rangeAction.outputVariableName = ref.rangeVar;
      const rangeAct = await act(api, mf, rangeAction, x.val);
      await flow(api, mf, prev.ref, rangeAct);
      prev.ref = rangeAct;
    }
    x.val += STEP;
    const headOp = await api.createElement("Microflows$Head", {});
    headOp.listVariableName = ref.rangeVar ?? ref.listVar;
    const headAction = await api.createElement("Microflows$ListOperationAction", {});
    headAction.operation = headOp;
    headAction.outputVariableName = ref.outputVar;
    const headAct = await act(api, mf, headAction, x.val);
    await flow(api, mf, prev.ref, headAct);
    prev.ref = headAct;
  }
}
function collectFakerConfigs(data) {
  const meta = {};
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
function applyFakerConfigs(data, meta) {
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
async function analyzeParameter(param, studioPro) {
  const dt = param.parameterType;
  const base = { name: param.name, kind: "Other" };
  if (dt.$Type === "DataTypes$ObjectType" || dt.$Type === "DataTypes$ListType") {
    const entityQualified = dt.entity;
    const [modName, entName] = entityQualified.split(".");
    base.kind = dt.$Type === "DataTypes$ObjectType" ? "Object" : "List";
    base.entityQualifiedName = entityQualified;
    base.moduleName = modName;
    base.entityName = entName;
    base.attributes = await getEntityAttributes(studioPro, modName, entName, entityQualified);
  } else {
    base.kind = dataTypeToKind(dt.$Type);
    if (dt.$Type === "DataTypes$EnumerationType") {
      base.enumerationName = dt.enumeration;
    }
  }
  return base;
}
function classifyDataType(dt) {
  if (dt.$Type === "DataTypes$ObjectType" || dt.$Type === "DataTypes$ListType") {
    return {
      kind: dt.$Type === "DataTypes$ObjectType" ? "Object" : "List",
      entityQualifiedName: dt.entity
    };
  }
  return { kind: dataTypeToKind(dt.$Type) };
}
function dataTypeToKind(typeName) {
  const map = {
    "DataTypes$BooleanType": "Boolean",
    "DataTypes$IntegerType": "Integer",
    "DataTypes$DecimalType": "Decimal",
    "DataTypes$FloatType": "Decimal",
    "DataTypes$StringType": "String",
    "DataTypes$DateTimeType": "DateTime",
    "DataTypes$EnumerationType": "Enumeration",
    "DataTypes$VoidType": "Void"
  };
  return map[typeName] ?? "Other";
}
var domainModelCache = /* @__PURE__ */ new Map();
function loadDomainModel(studioPro, moduleName) {
  let p = domainModelCache.get(moduleName);
  if (!p) {
    p = withTimeout(studioPro.app.model.domainModels.getDomainModel(moduleName), 3e4).catch(() => null);
    domainModelCache.set(moduleName, p);
  }
  return p;
}
async function getEntityAttributes(studioPro, moduleName, entityName, entityQualified) {
  const dm = await loadDomainModel(studioPro, moduleName);
  if (!dm) return [];
  const entity = dm.entities.find((e) => e.name === entityName);
  if (!entity) return [];
  return entity.attributes.map((attr) => ({
    name: attr.name,
    qualifiedName: `${entityQualified}.${attr.name}`,
    typeName: attr.type.$Type,
    enumerationName: attr.type.$Type === "DomainModels$EnumerationAttributeType" ? attr.type.enumeration : void 0
  }));
}
function generateAttributeValues(attrs) {
  return attrs.map((attr) => {
    const enumerationValues = attr.enumerationName ? enumValueCache[attr.enumerationName] : void 0;
    return {
      name: attr.name,
      qualifiedName: attr.qualifiedName,
      typeName: attr.typeName,
      value: randomValueExpression({ name: attr.name, typeName: attr.typeName, enumerationValues }),
      enumerationName: attr.enumerationName,
      enumerationValues
    };
  });
}
async function getOrCreateFolder(projectsApi, moduleId, folderName) {
  const existing = await projectsApi.getFolder(moduleId, folderName);
  if (existing) return existing.$ID;
  const created = await projectsApi.addFolder(moduleId, folderName);
  return created.$ID;
}
function buildAssertExpression(returnType) {
  switch (returnType.kind) {
    case "Boolean":
      return "$Result";
    case "Object":
      return "$Result != empty";
    case "List":
      return "length($Result) > 0";
    case "String":
      return "$Result != ''";
    case "Integer":
    case "Decimal":
      return "$Result != empty";
    case "Void":
    default:
      return "true";
  }
}
function kindToDataType(kind) {
  const map = {
    "Boolean": "DataTypes$BooleanType",
    "Integer": "DataTypes$IntegerType",
    "Decimal": "DataTypes$DecimalType",
    "String": "DataTypes$StringType",
    "DateTime": "DataTypes$DateTimeType",
    "Enumeration": "DataTypes$EnumerationType"
  };
  return map[kind] ?? "DataTypes$StringType";
}
function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function claimUniqueName(baseName, existingNames) {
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
var enumValueCache = {};
function clearCaches() {
  domainModelCache.clear();
  Object.keys(enumValueCache).forEach((k) => delete enumValueCache[k]);
}
async function preloadEnumValues(studioPro, attrs) {
  const enumsToLoad = /* @__PURE__ */ new Set();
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
        enumsApi.loadAll((u) => u.name === enumQualified.split(".").pop(), 5),
        5e3
      );
      for (const enumDoc of allEnums) {
        const values = safeArray(enumDoc.values);
        if (values.length > 0) {
          const moduleName = enumQualified.split(".")[0];
          const enumName = enumQualified.split(".").pop() ?? "";
          enumValueCache[enumQualified] = values.map(
            (v) => `${moduleName}.${enumName}.${v.name}`
          );
        }
      }
    } catch {
    }
  }));
}

// ut-icon.svg
var ut_icon_default = '<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path fill="currentColor" d="M3 2h10v12H3V2zm1 1v10h8V3H4zm2 2h4v1H6V5zm0 2.5l1.5 1.5L11 5.5l-.7-.7-2.8 2.8-.8-.8-.7.7z"/></svg>\n';

// src/main/index.ts
var TAB_ICON = `data:image/svg+xml;utf8,${encodeURIComponent(ut_icon_default)}`;
var pendingPreview = null;
var component = {
  async loaded(componentContext) {
    const studioPro = era(componentContext);
    async function handleOperation(operation, errorPrefix) {
      try {
        await operation();
        await studioPro.ui.messagePassing.sendMessage({ type: "operationComplete", success: true });
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        await studioPro.ui.messageBoxes.show("error", `${errorPrefix}: ${text}`);
        await studioPro.ui.messagePassing.sendMessage({ type: "operationComplete", success: false });
      }
    }
    await studioPro.ui.messagePassing.addMessageHandler(async (info) => {
      const msg = info.message;
      if (msg.type === "tabReady") {
        if (pendingPreview) {
          await studioPro.ui.messagePassing.sendMessage({
            type: "previewData",
            data: pendingPreview.data,
            theme: pendingPreview.theme
          });
          pendingPreview = null;
        }
      } else if (msg.type === "createMicroflows") {
        const unitTestingModule = await studioPro.app.model.modules.getModule("UnitTesting");
        if (!unitTestingModule) {
          await studioPro.ui.messageBoxes.show(
            "warning",
            "The 'Unit Testing' module from the Marketplace is not present in this app.\nInstall it before creating a unit test, otherwise the assertion call will be invalid."
          );
          await studioPro.ui.messagePassing.sendMessage({ type: "operationComplete", success: false });
          return;
        }
        try {
          const result = await buildMicroflows(studioPro, msg.data);
          await studioPro.ui.messagePassing.sendMessage({
            type: "operationComplete",
            success: true,
            createdUtId: result.id,
            createdUtName: result.name
          });
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          await studioPro.ui.messageBoxes.show("error", `Failed to create microflows: ${text}`);
          await studioPro.ui.messagePassing.sendMessage({ type: "operationComplete", success: false });
        }
      } else if (msg.type === "saveExisting") {
        await handleOperation(
          () => saveExistingUtMicroflow(studioPro, msg.data),
          "Failed to save unit test"
        );
      }
    });
    await studioPro.ui.appExplorer.addContextMenu(
      {
        menuId: "unittestcreator.GenerateUnitTest",
        caption: "Generate Unit Test",
        action: async (context) => {
          try {
            if (isUnitTestName(await getMicroflowName(studioPro, context.documentId))) {
              await openExistingUnitTest(studioPro, context.documentId);
              return;
            }
            const preview = await analyzeForPreview(studioPro, context.documentId);
            if (preview === "show-page") {
              await studioPro.ui.messageBoxes.show("warning", "This microflow contains a 'Show Page' action. A unit test is not applicable.");
              return;
            }
            if (preview === "no-input-output") {
              await studioPro.ui.messageBoxes.show("warning", "This microflow has no input parameters and no return value. A unit test is not applicable.");
              return;
            }
            if (!preview) {
              await studioPro.ui.messageBoxes.show("error", "Could not analyze the selected microflow.");
              return;
            }
            await openPreviewTab(studioPro, preview);
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            await studioPro.ui.messageBoxes.show("error", `Failed to generate unit test: ${text}`);
          }
        }
      },
      "Microflows$Microflow"
    );
    await studioPro.ui.appExplorer.addContextMenu(
      {
        menuId: "unittestcreator.EditUnitTest",
        caption: "Edit Unit Test",
        action: async (context) => {
          try {
            const mfName = await getMicroflowName(studioPro, context.documentId);
            if (!isUnitTestName(mfName)) {
              await studioPro.ui.messageBoxes.show(
                "warning",
                `"${mfName}" is not a unit test microflow.
Only microflows starting with UT_ or TEST_ can be edited.`
              );
              return;
            }
            await openExistingUnitTest(studioPro, context.documentId);
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            await studioPro.ui.messageBoxes.show("error", `Failed to edit unit test: ${text}`);
          }
        }
      },
      "Microflows$Microflow"
    );
  }
};
function isUnitTestName(name) {
  return name.startsWith("UT_") || name.startsWith("TEST_");
}
async function getMicroflowName(studioPro, documentId) {
  const allUnitsInfo = await studioPro.app.model.microflows.getUnitsInfo();
  return allUnitsInfo.find((u) => u.$ID === documentId)?.name ?? "";
}
async function openExistingUnitTest(studioPro, documentId) {
  const preview = await parseExistingUtMicroflow(studioPro, documentId);
  if (!preview) {
    await studioPro.ui.messageBoxes.show("error", "Could not parse the unit test microflow.");
    return;
  }
  await openPreviewTab(studioPro, preview);
}
async function openPreviewTab(studioPro, preview) {
  const prefs = await studioPro.ui.preferences.getPreferences();
  pendingPreview = { data: preview, theme: prefs.theme };
  studioPro.ui.tabs.open(
    { title: `UT: ${preview.testName}` },
    {
      componentName: "extension/unittestcreator",
      uiEntrypoint: "tab"
    }
  );
}
export {
  component
};
//# sourceMappingURL=main.js.map
