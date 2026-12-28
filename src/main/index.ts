import { IComponent, getStudioProApi } from "@mendix/extensions-api";
import { analyzeForPreview, buildMicroflows, parseExistingUtMicroflow, saveExistingUtMicroflow, type AnalyzeError } from "./test-generator";
import type { MainToUiMessage, UiToMainMessage, TestPreviewData } from "../shared/types";
import iconSvg from "../../ut-icon.svg";

const TAB_ICON = `data:image/svg+xml;utf8,${encodeURIComponent(iconSvg)}`;

let pendingPreview: { data: TestPreviewData; theme: "Light" | "Dark" } | null = null;

export const component: IComponent = {
    async loaded(componentContext) {
        const studioPro = getStudioProApi(componentContext);

        async function handleOperation(
            operation: () => Promise<void>,
            errorPrefix: string
        ): Promise<void> {
            try {
                await operation();
                await studioPro.ui.messagePassing.sendMessage<MainToUiMessage, void>({ type: "operationComplete", success: true });
            } catch (error) {
                const text = error instanceof Error ? error.message : String(error);
                await studioPro.ui.messageBoxes.show("error", `${errorPrefix}: ${text}`);
                await studioPro.ui.messagePassing.sendMessage<MainToUiMessage, void>({ type: "operationComplete", success: false });
            }
        }

        await studioPro.ui.messagePassing.addMessageHandler<UiToMainMessage>(async (info) => {
            const msg = info.message;

            if (msg.type === "tabReady") {
                if (pendingPreview) {
                    await studioPro.ui.messagePassing.sendMessage<MainToUiMessage, void>({
                        type: "previewData",
                        data: pendingPreview.data,
                        theme: pendingPreview.theme,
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
                    await studioPro.ui.messagePassing.sendMessage<MainToUiMessage, void>({ type: "operationComplete", success: false });
                    return;
                }
                try {
                    const result = await buildMicroflows(studioPro, msg.data);
                    await studioPro.ui.messagePassing.sendMessage<MainToUiMessage, void>({
                        type: "operationComplete",
                        success: true,
                        createdUtId: result.id,
                        createdUtName: result.name,
                    });
                } catch (error) {
                    const text = error instanceof Error ? error.message : String(error);
                    await studioPro.ui.messageBoxes.show("error", `Failed to create microflows: ${text}`);
                    await studioPro.ui.messagePassing.sendMessage<MainToUiMessage, void>({ type: "operationComplete", success: false });
                }
            } else if (msg.type === "saveExisting") {
                await handleOperation(
                    () => saveExistingUtMicroflow(studioPro, msg.data),
                    "Failed to save unit test"
                );
            }
        });

        // Context menu: Generate Unit Test (on any microflow)
        await studioPro.ui.appExplorer.addContextMenu(
            {
                menuId: "unittestcreator.GenerateUnitTest",
                caption: "Generate Unit Test",
                action: async (context) => {
                    try {
                        // Already a unit test — edit it instead of generating a new one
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
                },
            },
            "Microflows$Microflow"
        );

        // Context menu: Edit Unit Test (on existing UT/TEST microflows)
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
                                `"${mfName}" is not a unit test microflow.\nOnly microflows starting with UT_ or TEST_ can be edited.`
                            );
                            return;
                        }

                        await openExistingUnitTest(studioPro, context.documentId);
                    } catch (error) {
                        const text = error instanceof Error ? error.message : String(error);
                        await studioPro.ui.messageBoxes.show("error", `Failed to edit unit test: ${text}`);
                    }
                },
            },
            "Microflows$Microflow"
        );
    },
};

type StudioPro = ReturnType<typeof getStudioProApi>;

function isUnitTestName(name: string): boolean {
    return name.startsWith("UT_") || name.startsWith("TEST_");
}

async function getMicroflowName(studioPro: StudioPro, documentId: string): Promise<string> {
    const allUnitsInfo = await studioPro.app.model.microflows.getUnitsInfo();
    return allUnitsInfo.find(u => u.$ID === documentId)?.name ?? "";
}

async function openExistingUnitTest(studioPro: StudioPro, documentId: string): Promise<void> {
    const preview = await parseExistingUtMicroflow(studioPro, documentId);
    if (!preview) {
        await studioPro.ui.messageBoxes.show("error", "Could not parse the unit test microflow.");
        return;
    }
    await openPreviewTab(studioPro, preview);
}

async function openPreviewTab(studioPro: StudioPro, preview: TestPreviewData): Promise<void> {
    const prefs = await studioPro.ui.preferences.getPreferences();
    pendingPreview = { data: preview, theme: prefs.theme };

    studioPro.ui.tabs.open(
        { title: `UT: ${preview.testName}` },
        {
            componentName: "extension/unittestcreator",
            uiEntrypoint: "tab",
        }
    );
}
