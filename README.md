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




