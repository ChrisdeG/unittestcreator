# Unit Test Creator for Mendix Studio Pro

A Studio Pro extension that generates unit test microflows from any testable microflow. Right-click a microflow, preview the generated test data, tweak values and assertions, and create a ready-to-run `UT_` microflow in one click.

## Features

- **Automatic test data generation** -- Analyzes microflow parameters (objects, lists, primitives) and generates realistic fake data using field-name heuristics (e.g. `Email` gets an email address, `City` gets a city name).
- **Enumeration support** -- Detects enumeration attributes and presents them as dropdowns with their actual values.
- **Editable preview** -- Opens a tab in Studio Pro where you can review and modify all generated values, variable names, and the assertion expression before creating the microflow.
- **Gherkin / BDD support** -- Write Given/When/Then scenarios and apply them to automatically set attribute values and build assertion expressions.
- **Validation feedback** -- Optionally adds a call to `JA_RetrieveErrorsForObject` so you can assert on validation messages.
- **Edit existing tests** -- Right-click any `UT_` or `TEST_` microflow to reopen it in the editor, modify values, and save.
- **Smart validation** -- Blocks unit test generation for microflows that contain a Show Page action or have neither input parameters nor a return value.

## Generated microflow structure

The created `UT_` microflow follows the UnitTesting module convention:

1. **Create variables** -- Primitive parameters (String, Integer, Boolean, etc.)
2. **Create objects** -- Entity parameters with attributes set to the previewed values
3. **Create lists** -- List parameters with one or more items
4. **Call source microflow** -- Passes all parameters, captures the return value
5. **Assert** -- Calls `UnitTesting.AssertUsingExpression` with the configured expression
6. **Return `true`** -- Boolean return type for the UnitTesting framework

## Prerequisites

- Mendix Studio Pro with Extensions API support (v0.7.0+)
- The [UnitTesting](https://marketplace.mendix.com/link/component/390) module in your project

## Getting started

```bash
npm install
npm run build
```

For development with watch mode:

```bash
npm run build:dev
```

The build output goes to `dist/unittestcreator/` which can be loaded as a Studio Pro extension.

## Usage

1. Right-click any microflow in the App Explorer
2. Select **Generate Unit Test**
3. Review and edit the generated test data in the preview tab
4. Click **Save as new** to create the `UT_` microflow

To edit an existing unit test, right-click a `UT_` or `TEST_` microflow and select **Edit Unit Test**.

## Project structure

```
src/
  main/
    index.ts            -- Extension entry point, context menus, message handling
    test-generator.ts   -- Microflow analysis, test data generation, microflow building
  ui/
    index.tsx           -- React-based preview/editor tab
  shared/
    types.ts            -- Shared TypeScript interfaces
    gherkin.ts          -- Gherkin parser and applicator
```

## License

MIT

## TODO

{
  "findings": [
    {
      "file": "src/main/test-generator.ts",
      "line": 586,
      "category": "correctness",
      "summary": "saveExistingUtMicroflow deletes the existing UT microflow before the replacement is built, so any failure afterwards permanently loses the user's test",
      "failure_scenario": "User edits an existing UT and clicks Save; deleteUnit succeeds, then addMicroflow/buildUtMicroflow/save throws (e.g. utName renamed to an existing name, or any SDK error) → error dialog shown, but the original UT microflow is already gone with no recovery",
      "short_summary": "Save deletes old UT before rebuild — data loss on error",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/main/test-generator.ts",
      "line": 463,
      "category": "correctness",
      "summary": "parseExistingUtMicroflow derives returnTypeKind from the UT microflow's own return type (always Boolean) instead of the source microflow's, discarding the useReturnVariable inference",
      "failure_scenario": "Edit a UT whose source microflow returns Void: mf.microflowReturnType is the UT's own BooleanType → rtKind='Boolean' always wins → on re-save, buildUtMicroflow sets useReturnVariable=true and outputVariableName='Result' on a call to a void microflow, producing an invalid microflow",
      "short_summary": "Edit mode reads UT's Boolean return type, not source's",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/main/test-generator.ts",
      "line": 157,
      "category": "correctness",
      "summary": "Object/list variable names derive only from the entity name, so two parameters of the same entity produce duplicate output variable names",
      "failure_scenario": "Source microflow has parameters Sender (MyModule.Customer) and Receiver (MyModule.Customer): both get variableName 'NewCustomer' → generated UT has two CreateObject actions with the same output variable (invalid model) and both params bound to one object",
      "short_summary": "Same-entity params collide on variable name",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/main/test-generator.ts",
      "line": 187,
      "category": "correctness",
      "summary": "Enumeration- and 'Other'-typed microflow parameters are silently skipped, so the generated call omits required parameter mappings",
      "failure_scenario": "Source microflow has an Enumeration parameter 'Status': no variable and no ParameterMapping is created → generated MicroflowCall is missing the Status argument → UT microflow has a consistency error the user is never warned about",
      "short_summary": "Enum/Other params silently dropped from call mapping",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/ui/index.tsx",
      "line": 282,
      "category": "correctness",
      "summary": "addListItem names new items by items.length+1, which collides with surviving item names after a delete, and clones template values verbatim despite the 'random data' label",
      "failure_scenario": "List has items _1 and _2; user deletes _1 then clicks add → newIndex = 2 → two items both named 'NewEntity_2' → two CreateObject actions with the same output variable and an ambiguous ChangeList Add; added items also carry identical attribute values, contradicting the '+ Add extra random data' button",
      "short_summary": "List item names collide after delete; values not random",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/shared/gherkin.ts",
      "line": 167,
      "category": "correctness",
      "summary": "Gherkin-derived string values are interpolated into Mendix string literals without escaping single quotes",
      "failure_scenario": "Step 'Given a customer with last name \"O'Brien\"' → attr.value becomes 'O'Brien' → invalid Mendix expression in the MemberChange; same at lines 203 and 224 for Then-step assertions → generated microflow fails consistency checks",
      "short_summary": "Gherkin values not quote-escaped in expressions",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/main/test-generator.ts",
      "line": 1073,
      "category": "correctness",
      "summary": "preloadEnumValues looks up enumerations by unqualified name only, so a same-named enum in another module can populate the cache with wrong qualified values",
      "failure_scenario": "Project has ModuleA.Status and ModuleB.Status; preloading 'ModuleA.Status' loads up to 5 enum docs named 'Status' and the last doc wins, prefixing ModuleB's value names with 'ModuleA.Status.' → generated expression references a non-existent enum value and the dropdown offers invalid options",
      "short_summary": "Enum lookup by unqualified name — cross-module mixups",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/main/index.ts",
      "line": 139,
      "category": "correctness",
      "summary": "pendingPreview is a single module-level slot consumed on tabReady, so a second preview request before the first tab signals ready swallows or swaps the data, and a reused tab never re-sends tabReady",
      "failure_scenario": "User right-clicks microflow A then quickly microflow B (or tabs.open reuses the already-open preview tab, which never resends tabReady): B's data overwrites A's pending slot → a tab renders the wrong test or stays stuck on 'Analyzing microflow...' forever",
      "short_summary": "Single pendingPreview slot races on quick double-open",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/main/test-generator.ts",
      "line": 141,
      "category": "simplification",
      "summary": "Dead SUB_SetupTestData machinery: subName is claimed and stored but no SUB microflow is ever built; generateRandomListItem and the addListItem message variant are never referenced",
      "failure_scenario": "claimUniqueName('SUB_SetupTestData_...') reserves a name that shifts the UT name's uniqueness suffix for no reason; TestPreviewData.subName (types.ts:42), generateRandomListItem (test-generator.ts:223) and the addListItem message (types.ts:74) are unreachable code that misleads maintainers",
      "short_summary": "Dead SUB_/addListItem/generateRandomListItem code",
      "verdict": "CONFIRMED"
    },
    {
      "file": "src/main/test-generator.ts",
      "line": 511,
      "category": "efficiency",
      "summary": "parseAttributeValues fetches domain models with its own per-call typeCache instead of reusing the module-level loadDomainModel promise cache",
      "failure_scenario": "Editing a UT whose CreateObject actions span N entities re-issues getDomainModel calls that loadDomainModel already caches for the same run — duplicate I/O against the Studio Pro model API and a second, divergent caching implementation to maintain",
      "short_summary": "Duplicate domain-model cache in parseAttributeValues",
      "verdict": "CONFIRMED"
    }
  ]
}
