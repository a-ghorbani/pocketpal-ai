/**
 * HuggingFace Search Sheet Page Object
 * Handles interactions with the HuggingFace model search bottom sheet
 *
 * Uses shared Selectors utility for consistent cross-platform selectors
 *
 * IMPORTANT: browser/driver globals are only available during test execution.
 */

// WebdriverIO globals - available during test execution
declare const driver: WebdriverIO.Browser;

import {BasePage, ChainableElement} from './BasePage';
import {Selectors, isAndroid} from '../helpers/selectors';

const SEARCH_TYPE_ATTEMPTS = 3;
const FIRST_KEYSTROKE_SETTLE_MS = 1000;
const RESULTS_STABLE_MS = 3000;
const RESULTS_SETTLE_TIMEOUT_MS = 20000;
const IOS_RESULT_ROWS =
  '-ios predicate string:name BEGINSWITH "hf-model-item-"';

export class HFSearchSheet extends BasePage {
  /**
   * Get search view element
   */
  get searchView(): ChainableElement {
    return this.getElement(Selectors.hfSearch.view);
  }

  /**
   * Get search bar element
   */
  get searchBar(): ChainableElement {
    return this.getElement(Selectors.hfSearch.searchBar);
  }

  /**
   * Get search input element
   */
  get searchInput(): ChainableElement {
    return this.getElement(Selectors.hfSearch.searchInput);
  }

  /**
   * Check if sheet is displayed
   */
  async isDisplayed(): Promise<boolean> {
    return this.isElementDisplayed(Selectors.hfSearch.searchBar, 3000);
  }

  /**
   * Wait for sheet to be ready
   * Waits for the search bar to be displayed since that's the primary interactive element
   */
  async waitForReady(timeout = 10000): Promise<void> {
    // Wait for the search bar which is the main interactive element
    await this.waitForElement(Selectors.hfSearch.searchBar, timeout);
  }

  /**
   * Wait for sheet to close
   */
  async waitForClose(timeout = 5000): Promise<void> {
    await this.waitForElementToDisappear(Selectors.hfSearch.searchBar, timeout);
  }

  /**
   * Search for a model
   */
  async search(query: string): Promise<void> {
    const input = await this.waitForElement(Selectors.hfSearch.searchInput);
    await input.click();
    if (isAndroid()) {
      await input.setValue(query);
    } else {
      await this.typeQueryIOS(input, query);
    }
    await this.dismissKeyboard();
    // Brief pause for search debounce and results to load
    await driver.pause(1500);
  }

  /**
   * Select a model from search results by partial text match
   */
  async selectModel(text: string): Promise<void> {
    const selector = Selectors.hfSearch.modelItemByText(text);
    await this.tap(selector, 30000);
  }

  /**
   * Close the sheet, re-tapping the close button until it goes away.
   *
   * A single tap is not enough. The model-details sheet stacks above this one
   * and its handle (Pixel 9: [0,242][1080,316]) covers the close button
   * ([42,268][105,331]), so a tap during the ~3.5s dismiss animation lands on
   * the dismissing sheet instead. The system back action is not a usable
   * fallback either: this sheet never consumes back, which instead navigates
   * the screen underneath and leaves the sheet up.
   */
  async close(timeout = 20000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (await this.isOpen()) {
      const closeBtn = this.getElement(Selectors.common.sheetCloseButton);
      if (await closeBtn.isDisplayed().catch(() => false)) {
        await closeBtn.click().catch(() => undefined);
      }
      try {
        await this.waitForClose(3000);
        return;
      } catch {
        if (Date.now() >= deadline) {
          throw new Error(
            `${Selectors.hfSearch.searchBar} still displayed after ${timeout}ms of close attempts`,
          );
        }
      }
    }
  }

  // The search bar re-renders on its first character (its clear button mounts) and drops the
  // keystrokes typed meanwhile, so the first character goes in alone. A retype fires overlapping
  // searches whose results land in any order, so a retry waits for the result list to settle.
  private async typeQueryIOS(
    input: ChainableElement,
    query: string,
  ): Promise<void> {
    let typed = '';
    for (let attempt = 1; attempt <= SEARCH_TYPE_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        await input.clearValue();
        await driver.pause(1000);
      }
      await input.addValue(query.slice(0, 1));
      await driver.pause(FIRST_KEYSTROKE_SETTLE_MS);
      await input.addValue(query.slice(1));
      typed = await input.getAttribute('value');
      if (typed === query) {
        if (attempt > 1) {
          await this.waitForResultsToSettle();
        }
        return;
      }
      console.log(
        `HF search attempt ${attempt}: field holds "${typed}", expected "${query}"`,
      );
    }
    throw new Error(
      `HF search field holds "${typed}" after ${SEARCH_TYPE_ATTEMPTS} attempts, expected "${query}"`,
    );
  }

  private async waitForResultsToSettle(): Promise<void> {
    const deadline = Date.now() + RESULTS_SETTLE_TIMEOUT_MS;
    let rows = await this.resultRowIds();
    let stableSince = Date.now();
    while (Date.now() - stableSince < RESULTS_STABLE_MS) {
      if (Date.now() >= deadline) {
        throw new Error(
          `HF search results still changing after ${RESULTS_SETTLE_TIMEOUT_MS}ms`,
        );
      }
      await driver.pause(500);
      const current = await this.resultRowIds();
      if (current !== rows) {
        rows = current;
        stableSince = Date.now();
      }
    }
  }

  private async resultRowIds(): Promise<string> {
    const ids: string[] = [];
    for (const row of await driver.$$(IOS_RESULT_ROWS)) {
      ids.push(await row.getAttribute('name'));
    }
    return ids.join(',');
  }

  // Keyed on the search bar: XCUITest reports the sheet's container view as not visible on RN 0.87.
  private async isOpen(): Promise<boolean> {
    return this.getElement(Selectors.hfSearch.searchBar)
      .isDisplayed()
      .catch(() => false);
  }
}
