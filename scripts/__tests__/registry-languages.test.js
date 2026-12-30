const fs = require('fs');
const path = require('path');

const {extractRegistryLanguages} = require('../lib/registry-languages');

const INDEX_PATH = path.join(
  __dirname,
  '..',
  '..',
  'src',
  'locales',
  'index.ts',
);

describe('extractRegistryLanguages', () => {
  it('extracts every wired non-en locale from the real index.ts', () => {
    const source = fs.readFileSync(INDEX_PATH, 'utf-8');
    expect(extractRegistryLanguages(source)).toEqual([
      'ar',
      'es',
      'fa',
      'he',
      'id',
      'ja',
      'ko',
      'ms',
      'pl',
      'pt',
      'pt_BR',
      'ru',
      'tr',
      'uk',
      'vi',
      'zh',
      'zh_Hant',
    ]);
  });

  it('filters en out of the extracted keys', () => {
    const source = [
      'const languageRegistry = {',
      '  en: {displayName: "English (EN)"},',
      '  pt_BR: {displayName: "Português (PT_BR)"},',
      '} as const;',
    ].join('\n');
    expect(extractRegistryLanguages(source)).toEqual(['pt_BR']);
  });

  it('extracts multiline entry keys without leaking their fields', () => {
    const source = [
      'const languageRegistry = {',
      '  en: {',
      '    displayName: "English (EN)",',
      '  },',
      '  pl: {',
      "    displayName: 'Polski (PL)',",
      '  },',
      '} as const;',
    ].join('\n');
    expect(extractRegistryLanguages(source)).toEqual(['pl']);
  });

  it('returns null when the registry block does not match', () => {
    expect(extractRegistryLanguages('export const whatever = 1;')).toBeNull();
    expect(extractRegistryLanguages('')).toBeNull();
  });

  it('returns null when the registry yields only en', () => {
    const source = [
      'const languageRegistry = {',
      '  en: {displayName: "English (EN)"},',
      '} as const;',
    ].join('\n');
    expect(extractRegistryLanguages(source)).toBeNull();
  });

  it('returns null when an entry key is quoted', () => {
    const singleQuoted = [
      'const languageRegistry = {',
      '  en: {displayName: "English (EN)"},',
      "  'pt-BR': {displayName: 'Português (PT-BR)'},",
      '  fa: {displayName: "فارسی (FA)"},',
      '} as const;',
    ].join('\n');
    const doubleQuoted = singleQuoted.replace("'pt-BR'", '"pt-BR"');
    expect(extractRegistryLanguages(singleQuoted)).toBeNull();
    expect(extractRegistryLanguages(doubleQuoted)).toBeNull();
  });

  it('returns null when the registry body is empty', () => {
    expect(
      extractRegistryLanguages('const languageRegistry = {} as const;'),
    ).toBeNull();
  });
});
