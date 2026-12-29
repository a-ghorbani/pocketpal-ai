/**
 * Reusable model actions for E2E tests
 *
 * Provides download-and-load flow that can be shared across specs,
 * so each feature test doesn't need to duplicate model setup logic.
 */

import {ChatPage} from '../pages/ChatPage';
import {DrawerPage} from '../pages/DrawerPage';
import {ModelsPage} from '../pages/ModelsPage';
import {HFSearchSheet} from '../pages/HFSearchSheet';
import {ModelDetailsSheet} from '../pages/ModelDetailsSheet';
import {Selectors, byTestId} from './selectors';
import {Gestures} from './gestures';
import {readTimingText} from './element-text';
import {TIMEOUTS, ModelTestConfig, ModelQuantVariant} from '../fixtures/models';

declare const browser: WebdriverIO.Browser;

/**
 * Wait for a model's card to appear on the Models screen after a download.
 *
 * Fails fast on the app's download-error dialog: once that is up the download
 * is over, so waiting out the remaining minutes only buys a timeout that names
 * the wrong thing.
 */
export async function waitForModelDownloaded(
  downloadFile: string,
  timeout: number = TIMEOUTS.download,
): Promise<void> {
  const cardSelector = Selectors.modelCard.cardContainer(downloadFile);
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    if (
      await browser
        .$(cardSelector)
        .isDisplayed()
        .catch(() => false)
    ) {
      return;
    }
    if (
      await browser
        .$(byTestId('download-error-dialog'))
        .isDisplayed()
        .catch(() => false)
    ) {
      const reason = await browser
        .$(byTestId('error-message-text'))
        .getText()
        .catch(() => 'unknown');
      throw new Error(`Download failed for ${downloadFile}: ${reason}`);
    }
    await browser.pause(1000);
  }
  throw new Error(
    `Model card for ${downloadFile} did not appear within ${timeout}ms`,
  );
}

const isShown = async (selector: string): Promise<boolean> => {
  try {
    const element = browser.$(selector);
    return (await element.isExisting()) && (await element.isDisplayed());
  } catch {
    return false;
  }
};

/**
 * After a load tap, answers what the app asks before loading: the memory
 * sheet (after a short probe) with Continue anyway, the multimodal device
 * Alert with Continue. Returns once the chat opens or a load error shows, or
 * at the timeout.
 */
export async function dismissPerformanceWarningIfPresent(
  timeout = 30000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (
      (await isShown(Selectors.chat.input)) ||
      (await isShown(Selectors.common.errorSnackbar))
    ) {
      return;
    }
    for (const answer of [
      Selectors.memorySheet.continueButton,
      Selectors.alert.continueButton,
    ]) {
      if (await isShown(answer)) {
        console.log(`Load prompt detected, tapping ${answer}`);
        await browser.$(answer).click();
        await browser.pause(500);
      }
    }
    await browser.pause(500);
  }
}

/**
 * Dismiss the "Give this chat more room" sheet (IncreaseContextSheet, #763) if
 * it is open over the chat. With a pal active the pal-load-hint snackbar can
 * auto-pop ("This pal tends to need more room…"); its "More room" action opens
 * this sheet, which then overlays the chat and stalls the inference-wait path
 * (talent-tool-use times out on `ai-message`). Taps Cancel to close it without
 * changing the context size. No-op when the sheet is absent.
 */
export async function dismissContextRoomSheetIfPresent(): Promise<void> {
  try {
    const cancelButton = browser.$(Selectors.contextBanner.sheetCancel);
    const exists = await cancelButton.isExisting();
    if (exists) {
      const isDisplayed = await cancelButton.isDisplayed();
      if (isDisplayed) {
        console.log('Increase-context sheet detected, tapping Cancel...');
        await cancelButton.click();
        await browser.pause(500);
      }
    }
  } catch {
    // No sheet appeared - just continue
  }
}

/**
 * Wait for the first AI message bubble to appear, dismissing the "Give this
 * chat more room" sheet on each poll. With a pal that needs more room than the
 * current context, that sheet can surface over the chat right after sending and
 * block the AI bubble from being seen — a plain waitForExist then times out
 * (talent-tool-use, #764). Polling + dismissing clears the overlay so the
 * bubble becomes visible.
 */
export async function waitForAiMessage(
  maxWaitMs = 60000,
  pollIntervalMs = 1000,
): Promise<void> {
  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitMs) {
    await dismissContextRoomSheetIfPresent();
    const aiMessage = browser.$(Selectors.chat.aiMessage);
    if (await aiMessage.isExisting().catch(() => false)) {
      return;
    }
    await browser.pause(pollIntervalMs);
  }
  throw new Error('AI message did not appear within timeout');
}

/**
 * Expand a downloaded model card and switch its Vision toggle off. No-op when
 * the card exposes no vision row (non-multimodal model) or the toggle already
 * reads off.
 */
async function disableVisionOnCard(filename: string): Promise<void> {
  const card = browser.$(Selectors.modelCard.cardContainer(filename));
  // `.//`-scoped so Android evaluates the child query against THIS card —
  // an absolute testID XPath is document-global and can expand a sibling.
  const expand = (browser as any).isAndroid
    ? card.$('.//*[contains(@resource-id, "expand-details-button")]')
    : card.$('~expand-details-button');
  await expand.waitForExist({timeout: 10000});
  await expand.click();
  await browser.pause(600);

  // The switch carries its own testID: RN view-flattening turns the row
  // container into a leaf in the a11y tree, so a child query under the row
  // can never match. Scroll BEFORE concluding it is absent — an off-screen
  // toggle also reads as not existing, and skipping then silently leaves
  // vision ON (the failure this helper exists to prevent).
  const visionSwitch = browser.$(byTestId('vision-toggle-switch'));
  const reachable = await Gestures.scrollToElement(
    byTestId('vision-toggle-switch'),
    5,
  );
  if (!reachable && !(await visionSwitch.isExisting().catch(() => false))) {
    console.log(`[disableVision] no vision toggle on ${filename}; skipping`);
    return;
  }
  // Android exposes `checked`, iOS `value` ("1"/"0"); anything unreadable
  // falls through to a click, which is correct for the fresh-install default.
  const isAndroid = (browser as any).isAndroid;
  const state = isAndroid
    ? await visionSwitch.getAttribute('checked').catch(() => null)
    : await visionSwitch.getAttribute('value').catch(() => null);
  if (state === 'false' || state === '0') {
    console.log(`[disableVision] already off on ${filename}`);
    return;
  }
  await visionSwitch.click();
  await browser.pause(400);
  console.log(`[disableVision] vision switched off on ${filename}`);
}

/**
 * Download a model from HuggingFace and load it.
 * After completion, the app auto-navigates to the Chat screen.
 *
 * @param model - Model config from fixtures/models.ts
 */
export async function downloadAndLoadModel(
  model: ModelTestConfig,
): Promise<void> {
  const chatPage = new ChatPage();
  const drawerPage = new DrawerPage();
  const modelsPage = new ModelsPage();
  const hfSearchSheet = new HFSearchSheet();
  const modelDetailsSheet = new ModelDetailsSheet();

  // Navigate to Models screen
  await chatPage.openDrawer();
  await drawerPage.waitForOpen();
  await drawerPage.navigateToModels();
  await modelsPage.waitForReady();

  // Open HuggingFace search
  await modelsPage.openHuggingFaceSearch();
  await hfSearchSheet.waitForReady();

  // Search and select model
  await hfSearchSheet.search(model.searchQuery);
  await hfSearchSheet.selectModel(model.selectorText);
  await modelDetailsSheet.waitForReady();

  // Scroll to file and start download
  await modelDetailsSheet.scrollToFile(model.downloadFile);
  await modelDetailsSheet.tapDownloadForFile(model.downloadFile);

  // Close sheets and return to Models screen
  await modelDetailsSheet.close();
  await hfSearchSheet.close();
  await modelsPage.waitForReady();

  // Wait for download to complete
  const downloadTimeout = model.downloadTimeout ?? TIMEOUTS.download;
  const containerSelector = Selectors.modelCard.cardContainer(
    model.downloadFile,
  );
  await waitForModelDownloaded(model.downloadFile, downloadTimeout);
  const modelCardContainer = browser.$(containerSelector);

  if (model.disableVisionBeforeLoad) {
    await disableVisionOnCard(model.downloadFile);
  }

  // Find and click load button
  const loadBtn = modelCardContainer.$(Selectors.modelCard.loadButtonElement);
  await loadBtn.waitForDisplayed({timeout: 10000});
  await loadBtn.click();

  // Handle potential memory/performance warning alert
  await dismissPerformanceWarningIfPresent();

  // Verify we're on chat screen (auto-navigates after load)
  await chatPage.waitForReady(TIMEOUTS.appReady);

  console.log(`Model loaded successfully: ${model.id}`);
}

/**
 * Download-and-load a SPECIFIC quant variant of a model.
 *
 * Same flow as `downloadAndLoadModel` but uses `variant.downloadFile`
 * instead of `model.downloadFile`. Used by the benchmark-matrix spec to
 * iterate across quant rungs without duplicating every other model config.
 *
 * @param model   - Matrix-eligible model config (must have `quants`).
 * @param variant - One entry from `model.quants`.
 */
export async function downloadAndLoadModelVariant(
  model: ModelTestConfig,
  variant: ModelQuantVariant,
): Promise<void> {
  const chatPage = new ChatPage();
  const drawerPage = new DrawerPage();
  const modelsPage = new ModelsPage();
  const hfSearchSheet = new HFSearchSheet();
  const modelDetailsSheet = new ModelDetailsSheet();

  await chatPage.openDrawer();
  await drawerPage.waitForOpen();
  await drawerPage.navigateToModels();
  await modelsPage.waitForReady();

  await modelsPage.openHuggingFaceSearch();
  await hfSearchSheet.waitForReady();

  await hfSearchSheet.search(model.searchQuery);
  await hfSearchSheet.selectModel(model.selectorText);
  await modelDetailsSheet.waitForReady();

  await modelDetailsSheet.scrollToFile(variant.downloadFile);
  await modelDetailsSheet.tapDownloadForFile(variant.downloadFile);

  await modelDetailsSheet.close();
  await hfSearchSheet.close();
  await modelsPage.waitForReady();

  const downloadTimeout = model.downloadTimeout ?? TIMEOUTS.download;
  const containerSelector = Selectors.modelCard.cardContainer(
    variant.downloadFile,
  );
  await waitForModelDownloaded(variant.downloadFile, downloadTimeout);
  const modelCardContainer = browser.$(containerSelector);

  const loadBtn = modelCardContainer.$(Selectors.modelCard.loadButtonElement);
  await loadBtn.waitForDisplayed({timeout: 10000});
  await loadBtn.click();

  await dismissPerformanceWarningIfPresent();
  await chatPage.waitForReady(TIMEOUTS.appReady);

  console.log(
    `Model variant loaded: ${model.id} / ${variant.quant} (${variant.downloadFile})`,
  );
}

const RUN_START_WINDOW_MS = 3_000;
const STOP_POLL_MS = 250;

type StopButtonState = 'present' | 'absent' | 'unknown';

async function probeStopButton(): Promise<StopButtonState> {
  try {
    return (await browser.$(Selectors.chat.stopButton).isExisting())
      ? 'present'
      : 'absent';
  } catch {
    return 'unknown';
  }
}

export async function readNewestTimingText(): Promise<string | undefined> {
  const labels = browser.$$(Selectors.chat.inferenceComplete);
  const count = await labels.length;
  let newestIndex = -1;
  let newestY = -Infinity;
  for (let i = 0; i < count; i++) {
    const y = await labels[i].getLocation('y').catch(() => -Infinity);
    if (y > newestY) {
      newestY = y;
      newestIndex = i;
    }
  }
  if (newestIndex < 0) {
    return undefined;
  }

  const labelText = await readTimingText(labels[newestIndex]);
  const timingMatch = labelText.match(/(\d+(?:\.\d+)?ms\/token.*TTFT)/);
  return timingMatch ? timingMatch[1] : labelText.slice(-100);
}

async function swipeChatDown(): Promise<void> {
  try {
    const {width, height} = await (browser as any).getWindowSize();
    await (browser as any)
      .action('pointer', {parameters: {pointerType: 'touch'}})
      .move({x: Math.floor(width / 2), y: Math.floor(height * 0.7)})
      .down()
      .move({
        x: Math.floor(width / 2),
        y: Math.floor(height * 0.3),
        duration: 300,
      })
      .up()
      .perform();
  } catch {
    // Swipe failed, continue waiting
  }
}

/**
 * Wait for the run started by the caller's send to finish: the Stop button
 * appears, then stays gone. Returns the timing text of the newest reply.
 *
 * Every finished reply carries a timing label, so on a later turn in a chat a
 * label alone does not mean the new reply is done.
 *
 * @param maxWaitMs - Maximum time to wait for completion
 * @param pollIntervalMs - How often to check once the run has started
 */
export async function waitForInferenceComplete(
  maxWaitMs = 60000,
  pollIntervalMs = 2000,
): Promise<string> {
  const startTime = Date.now();
  let stopSeen = false;

  while (Date.now() - startTime < maxWaitMs) {
    // A "Give this chat more room" sheet can overlay the chat and stall
    // generation; clear it before polling so inference can proceed.
    await dismissContextRoomSheetIfPresent();

    const stop = await probeStopButton();
    if (stop === 'present' && !stopSeen) {
      stopSeen = true;
      console.log(
        `[waitForInferenceComplete] run started after ${Date.now() - startTime}ms`,
      );
    }

    const startWindowOver = Date.now() - startTime > RUN_START_WINDOW_MS;
    if (stop === 'absent' && (stopSeen || startWindowOver)) {
      await browser.pause(STOP_POLL_MS);
      if ((await probeStopButton()) === 'absent') {
        const timingText = await readNewestTimingText();
        if (timingText !== undefined) {
          if (!stopSeen) {
            console.log('[waitForInferenceComplete] run start not observed');
          }
          return timingText;
        }
      }
    }

    if (stopSeen) {
      await swipeChatDown();
      await browser.pause(pollIntervalMs);
    } else {
      await browser.pause(STOP_POLL_MS);
    }
  }

  throw new Error('Inference timed out - timing info not found');
}
