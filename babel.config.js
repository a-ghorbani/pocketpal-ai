const APP_CONFIG_KEYS = [
  'FIREBASE_FUNCTIONS_URL',
  'APPCHECK_DEBUG_TOKEN_ANDROID',
  'APPCHECK_DEBUG_TOKEN_IOS',
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'PALSHUB_API_BASE_URL',
  'APP_URL',
  'ENABLE_PALSHUB_INTEGRATION',
  'ENABLE_AUTHENTICATION',
  'ENABLE_OFFLINE_MODE',
  'GOOGLE_IOS_CLIENT_ID',
  'GOOGLE_WEB_CLIENT_ID',
];

module.exports = function (api) {
  const cacheKey = api.cache.using(() => {
    const envName =
      process.env.BABEL_ENV || process.env.NODE_ENV || 'development';
    const isE2E = process.env.E2E_BUILD === 'true';
    // Default ON for E2E builds; the onboarding spec sets
    // E2E_SKIP_ONBOARDING=false so the flow actually mounts.
    const skipOnboarding = isE2E && process.env.E2E_SKIP_ONBOARDING !== 'false';
    const plusStoreGate =
      process.env.PLUS_STORE_GATE === 'true' ||
      (isE2E && process.env.PLUS_STORE_GATE !== 'false');
    return `${envName}:${isE2E}:${skipOnboarding}:${plusStoreGate}`;
  });
  const [envName, e2eFlag, skipFlag, gateFlag] = cacheKey.split(':');
  const isTest = envName === 'test';
  const isE2E = e2eFlag === 'true';
  const skipOnboarding = skipFlag === 'true';
  const plusStoreGate = gateFlag === 'true';

  return {
    presets: ['module:@react-native/babel-preset'],
    plugins: [
      ...(!isTest
        ? [
            [
              'module:react-native-dotenv',
              {moduleName: '@env', allowlist: APP_CONFIG_KEYS},
            ],
            [
              'transform-define',
              {
                __E2E__: isE2E,
                __E2E_SKIP_ONBOARDING__: skipOnboarding,
                __PLUS_STORE_GATE__: plusStoreGate,
              },
            ],
          ]
        : []),
      ['@babel/plugin-proposal-decorators', {legacy: true}],
      '@babel/plugin-transform-export-namespace-from', //Zod 4 uses modern JavaScript syntax (export * as) that needs to be transformed by Babel
      // 'react-native-reanimated/plugin', // this is not needed in 4.x
      'react-native-worklets/plugin', // must stay last
    ],
    overrides: [
      {
        // Legacy decorators need the class-fields transform, which the Hermes V1 preset skips.
        test: /[/\\]src[/\\]database[/\\]models[/\\]/,
        plugins: [['@babel/plugin-transform-class-properties', {loose: true}]],
      },
    ],
  };
};

module.exports.APP_CONFIG_KEYS = APP_CONFIG_KEYS;
