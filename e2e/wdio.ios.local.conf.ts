/**
 * WebDriverIO configuration for local iOS testing
 * TypeScript version
 *
 * Build the release app before running tests:
 *   yarn ios:build:e2e
 *
 * Env var overrides (all optional, defaults match previous hardcoded values):
 *   E2E_DEVICE_NAME       - Simulator/device name (default: 'iPhone 17 Pro')
 *   E2E_PLATFORM_VERSION  - iOS version (default: '26.0')
 *   E2E_DEVICE_UDID       - Device UDID (default: undefined = simulator auto-selection)
 *   E2E_APP_PATH           - Path to .app or .ipa (default: release simulator build)
 *   E2E_APPIUM_PORT        - Appium server port (default: 4723)
 *   E2E_XCODE_ORG_ID      - Apple Development Team ID (required for real devices)
 *   E2E_XCODE_SIGNING_ID  - Code signing identity (default: 'Apple Development')
 *   E2E_WDA_URL           - URL of a WebDriverAgent already running on the device,
 *                           e.g. http://127.0.0.1:8100 (default: undefined = Appium
 *                           builds and starts WDA with Xcode). Set, a real device
 *                           needs no Xcode on this host.
 *   E2E_NO_RESET          - Keep the installed app and its data when 'true'
 *                           (default: false = reinstall the app every session)
 *   E2E_SKIP_INSTALL      - Use the app already on the device when 'true'; no
 *                           E2E_APP_PATH is read, and on a real device the app
 *                           and its data are kept, whatever E2E_NO_RESET says
 *                           (default: false = install it)
 *   E2E_AUTO_ACCEPT_ALERTS - Auto-accept every alert, system or app, unless 'false'
 *                           (default: true)
 */

import {config as sharedConfig} from './wdio.shared.conf';
import type {Options} from '@wdio/types';

// Env-var-driven configuration with backward-compatible defaults
const DEVICE_NAME = process.env.E2E_DEVICE_NAME || 'iPhone 17 Pro';
const PLATFORM_VERSION = process.env.E2E_PLATFORM_VERSION || '26.0';
const DEVICE_UDID = process.env.E2E_DEVICE_UDID; // undefined = simulator auto-selection
const APP_PATH =
  process.env.E2E_APP_PATH ||
  '../ios/build/Build/Products/Release-iphonesimulator/PocketPal.app';
const APPIUM_PORT = parseInt(process.env.E2E_APPIUM_PORT || '4723', 10);
const XCODE_ORG_ID = process.env.E2E_XCODE_ORG_ID;
const XCODE_SIGNING_ID =
  process.env.E2E_XCODE_SIGNING_ID || 'Apple Development';
const WDA_URL = process.env.E2E_WDA_URL;
const NO_RESET = process.env.E2E_NO_RESET === 'true';
const SKIP_INSTALL = process.env.E2E_SKIP_INSTALL === 'true';
const AUTO_ACCEPT_ALERTS = process.env.E2E_AUTO_ACCEPT_ALERTS !== 'false';

export const config: Options.Testrunner = {
  ...sharedConfig,

  // Override port if non-default
  ...(APPIUM_PORT !== 4723 && {port: APPIUM_PORT}),

  capabilities: [
    {
      platformName: 'iOS',
      'appium:deviceName': DEVICE_NAME,
      'appium:platformVersion': PLATFORM_VERSION,
      'appium:automationName': 'XCUITest',
      ...(!SKIP_INSTALL && {'appium:app': APP_PATH}),
      'appium:bundleId': 'ai.pocketpal',
      'appium:noReset': NO_RESET,
      'appium:fullReset': false,
      'appium:newCommandTimeout': 300,
      'appium:autoAcceptAlerts': AUTO_ACCEPT_ALERTS,
      // Only include UDID if explicitly set (real devices need it)
      ...(DEVICE_UDID && {'appium:udid': DEVICE_UDID}),
      // Code signing for real devices (WebDriverAgent needs to be signed)
      ...(XCODE_ORG_ID && {
        'appium:xcodeOrgId': XCODE_ORG_ID,
        'appium:xcodeSigningId': XCODE_SIGNING_ID,
      }),
      ...(WDA_URL && {'appium:webDriverAgentUrl': WDA_URL}),
    },
  ],

  services: [
    [
      'appium',
      {
        args: {
          allowInsecure: ['chromedriver_autodownload'],
          port: APPIUM_PORT,
        },
      },
    ],
  ],
} as Options.Testrunner;
