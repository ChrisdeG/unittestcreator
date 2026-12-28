// ─── Shared types between main and UI entry points ──────────────────────────

export interface FakerConfig {
    stringLength?: number;
    minValue?: number;
    maxValue?: number;
    fractionDigits?: number;
}

export interface AttributeValue {
    name: string;
    qualifiedName: string;       // "Module.Entity.Attribute"
    typeName: string;            // e.g. "DomainModels$StringAttributeType"
    value: string | null;        // Mendix expression or null if not settable
    enumerationName?: string;
    /** Available enum values for dropdown, e.g. ["Module.Enum.Value1", "Module.Enum.Value2"] */
    enumerationValues?: string[];
    fakerConfig?: FakerConfig;
}

export interface ObjectData {
    variableName: string;        // e.g. "NewCustomer"
    entityQualifiedName: string; // e.g. "MyModule.Customer"
    entityName: string;          // e.g. "Customer"
    attributes: AttributeValue[];
}

export interface ListData {
    variableName: string;        // e.g. "NewCustomerList"
    entityQualifiedName: string;
    entityName: string;
    items: ObjectData[];         // The objects in the list
    /** Template attributes for adding new random items */
    templateAttributes: AttributeValue[];
}

export interface PrimitiveData {
    variableName: string;
    kind: "Boolean" | "Integer" | "Decimal" | "String" | "DateTime" | "Enumeration";
    value: string;               // Mendix expression
    fakerConfig?: FakerConfig;
    enumerationName?: string;    // e.g. "MyModule.Enum_YesNo"
    enumerationValues?: string[]; // e.g. ["MyModule.Enum_YesNo.Yes", ...]
}

export interface ParameterMapping {
    paramName: string;
    variableExpression: string;  // e.g. "$NewCustomer"
}

export interface AssertionEntry {
    expression: string;
    message: string;
    stopOnFailure: boolean;
}

export interface ParameterChange {
    type: "added" | "removed";
    paramName: string;
    addedObject?: ObjectData;
    addedList?: ListData;
    addedPrimitive?: PrimitiveData;
    addedMapping?: ParameterMapping;
}

export interface TestPreviewData {
    testName: string;
    subName: string;
    utName: string;
    moduleName: string;
    sourceMfQualifiedName: string;
    containerId: string;
    objects: ObjectData[];
    lists: ListData[];
    primitives: PrimitiveData[];
    parameterMappings: ParameterMapping[];
    assertions: AssertionEntry[];
    returnTypeKind: string;
    /** Use validation feedback: call JA_RetrieveErrorsForObject after microflow */
    useValidationFeedback: boolean;
    /** Gherkin feature text (optional, stored as annotation) */
    gherkinText: string;
    /** Edit mode: true when editing an existing UT microflow */
    editMode: boolean;
    /** ID of the existing UT microflow (only set in edit mode) */
    existingUtId?: string;
    /** Detected changes in source microflow parameters (edit mode only) */
    parameterChanges?: ParameterChange[];
    /** Variables returned from arrangement sub-microflows (edit mode only) */
    arrangeVariables?: Array<{ name: string; source: string }>;
}

// ─── Messages between main ↔ UI ─────────────────────────────────────────────

export type MainToUiMessage =
    | { type: "previewData"; data: TestPreviewData; theme: "Light" | "Dark" }
    | { type: "operationComplete"; success: boolean; createdUtId?: string; createdUtName?: string };

export type UiToMainMessage =
    | { type: "createMicroflows"; data: TestPreviewData }
    | { type: "saveExisting"; data: TestPreviewData }
    | { type: "addListItem"; listVariableName: string; entityQualifiedName: string; entityName: string; templateAttributes: AttributeValue[]; itemIndex: number }
    | { type: "tabReady" };
