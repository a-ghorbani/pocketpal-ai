const fs = require('fs');
const path = require('path');

const {APP_CONFIG_KEYS} = require('../../babel.config');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf-8');

const exampleKeys = file =>
  [...read(file).matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*=/gm)].map(m => m[1]);

const CREDENTIAL_PREFIX = /^(MATCH_|APP_STORE_CONNECT_|APP_RELEASE_)/;
const CREDENTIAL_NAMES = ['KEYSTORE_PASSWORD', 'KEY_PASSWORD', 'KEY_ALIAS'];
const FASTLANE_EXAMPLES = [
  'ios/fastlane/.env.example',
  'android/fastlane/.env.example',
];

const envModuleNames = () => {
  const body = read('env.d.ts').match(
    /declare module '@env' \{([\s\S]*?)^\}/m,
  )[1];
  return [...body.matchAll(/export const (\w+)/g)].map(m => m[1]);
};

const bundledSources = () => {
  const files = ['index.js', 'App.tsx'];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), {
      withFileTypes: true,
    })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') {
          walk(rel);
        }
      } else if (
        /\.[jt]sx?$/.test(entry.name) &&
        !/\.test\./.test(entry.name)
      ) {
        files.push(rel);
      }
    }
  };
  walk('src');
  return files;
};

const sorted = names => [...new Set(names)].sort();

describe('app config keys', () => {
  it('does not depend on react-native-config', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.dependencies).not.toHaveProperty('react-native-config');
    expect(pkg.devDependencies).not.toHaveProperty('react-native-config');
  });

  it('allowlists no credential-shaped name', () => {
    const flagged = APP_CONFIG_KEYS.filter(
      key => CREDENTIAL_PREFIX.test(key) || CREDENTIAL_NAMES.includes(key),
    );
    expect(flagged).toEqual([]);
  });

  it('allowlists no key of the fastlane config examples', () => {
    const fastlaneKeys = FASTLANE_EXAMPLES.flatMap(exampleKeys);
    expect(fastlaneKeys.length).toBeGreaterThan(0);
    expect(APP_CONFIG_KEYS.filter(key => fastlaneKeys.includes(key))).toEqual(
      [],
    );
  });

  it('declares exactly the allowlisted names in env.d.ts', () => {
    expect(sorted(envModuleNames())).toEqual(sorted(APP_CONFIG_KEYS));
  });

  it('lists exactly the allowlisted names in the root example', () => {
    expect(sorted(exampleKeys('.env.example'))).toEqual(
      sorted(APP_CONFIG_KEYS),
    );
  });

  it('reads no build-time env in app source other than NODE_ENV', () => {
    const reads = bundledSources().flatMap(file =>
      [...read(file).matchAll(/process\.env(?!\.NODE_ENV\b)\S{0,40}/g)].map(
        m => `${file}: ${m[0]}`,
      ),
    );
    expect(reads).toEqual([]);
  });
});

describe('app config imports in a production bundle', () => {
  const babel = require('@babel/core');
  const saved = {};
  const shellEnv = {
    BABEL_ENV: 'production',
    SUPABASE_URL: 'https://public.example',
    MATCH_PASSWORD: 'canary-not-a-secret',
  };

  beforeAll(() => {
    for (const [key, value] of Object.entries(shellEnv)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
  });

  afterAll(() => {
    for (const key of Object.keys(shellEnv)) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
  });

  const bundle = code =>
    babel.transformSync(code, {
      configFile: path.join(ROOT, 'babel.config.js'),
      filename: path.join(ROOT, 'src', 'probe.js'),
    }).code;

  it('inlines an allowlisted name', () => {
    expect(
      bundle("import {SUPABASE_URL} from '@env'; f(SUPABASE_URL);"),
    ).toMatch('f("https://public.example");');
  });

  it('fails the bundle on a name outside the allowlist', () => {
    expect(() =>
      bundle("import {MATCH_PASSWORD} from '@env'; f(MATCH_PASSWORD);"),
    ).toThrow('"MATCH_PASSWORD" was not present in allowlist');
  });
});
