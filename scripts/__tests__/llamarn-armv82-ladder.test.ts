import * as fs from 'fs';
import * as path from 'path';

const RNLLAMA_JAVA = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  'llama.rn',
  'android',
  'src',
  'main',
  'java',
  'com',
  'rnllama',
  'RNLlama.java',
);
const FIXTURES = path.join(__dirname, 'fixtures', 'cpuinfo');
const source = fs.readFileSync(RNLLAMA_JAVA, 'utf-8');

type Hints = {HARDWARE?: string; BOARD?: string};

function methodBody(signature: string): string | null {
  const head = source.indexOf(`private static ${signature} {`);
  if (head === -1) {
    return null;
  }
  const open = source.indexOf('{', head);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') {
      depth++;
    } else if (source[i] === '}' && --depth === 0) {
      return source
        .slice(open + 1, i)
        .replace(/\s+/g, ' ')
        .trim();
    }
  }
  return null;
}

const lower = (v?: string) => (v == null ? '' : v.toLowerCase());

// Mirrors of the RNLlama.java ladder inputs; the pins below fail if those change shape.
function getCpuFeatures(cpuinfo: string | null): string {
  let features = '';
  for (const line of (cpuinfo ?? '').split('\n')) {
    const l = line.toLowerCase();
    if (l.startsWith('features') || l.startsWith('flags')) {
      const idx = l.indexOf(':');
      if (idx !== -1 && idx + 1 < l.length) {
        features += `${l.substring(idx + 1).trim()} `;
      }
    }
  }
  return features;
}

function hasExynosM1ToM3Core(cpuinfo: string | null): boolean {
  let implementer: string | null = null;
  for (const line of (cpuinfo ?? '').split('\n')) {
    const l = line.toLowerCase();
    const idx = l.indexOf(':');
    if (idx === -1) {
      continue;
    }
    const value = l.substring(idx + 1).trim();
    if (l.startsWith('processor')) {
      implementer = null;
    } else if (l.startsWith('cpu implementer')) {
      implementer = value;
    } else if (l.startsWith('cpu part') && implementer === '0x53') {
      const part = Number(value);
      if (/^0x[0-9a-f]+$|^\d+$/.test(value) && part < 0x003) {
        return true;
      }
    }
  }
  return false;
}

function hasExynos9810Hint(b: Hints): boolean {
  const hints = `${lower(b.HARDWARE)} ${lower(b.BOARD)}`;
  return hints.includes('exynos9810') || hints.includes('universal9810');
}

function cpuRung(cpuinfo: string | null, b: Hints): string {
  const features =
    hasExynosM1ToM3Core(cpuinfo) || hasExynos9810Hint(b)
      ? ''
      : getCpuFeatures(cpuinfo);
  const fp16 = features.includes('fp16') || features.includes('fphp');
  const dotProd = features.includes('dotprod') || features.includes('asimddp');
  const i8mm = features.includes('i8mm');
  if (dotProd && i8mm) {
    return 'rnllama_jni_v8_2_dotprod_i8mm';
  }
  if (dotProd) {
    return 'rnllama_jni_v8_2_dotprod';
  }
  if (i8mm) {
    return 'rnllama_jni_v8_2_i8mm';
  }
  return fp16 ? 'rnllama_jni_v8_2' : 'rnllama_jni_v8';
}

const fixture = (name: string) =>
  fs.readFileSync(path.join(FIXTURES, `${name}.cpuinfo.log`), 'utf-8');

describe('the mirror tracks RNLlama.java', () => {
  it('pins the CPU feature inputs of loadNative', () => {
    const body = source.slice(source.indexOf('boolean loadNative('));
    expect(body).toContain(
      'String cpuFeatures = hasExynosM1ToM3Core() || hasExynos9810Hint() ? "" : getCpuFeatures();',
    );
    expect(body).toContain(
      'boolean hasFp16 = cpuFeatures.contains("fp16") || cpuFeatures.contains("fphp");',
    );
    expect(body).toContain(
      'boolean hasDotProd = cpuFeatures.contains("dotprod") || cpuFeatures.contains("asimddp");',
    );
    expect(body).toContain('boolean hasI8mm = cpuFeatures.contains("i8mm");');
  });

  it('pins the arm64 rung order', () => {
    const body = source.slice(
      source.indexOf('if (isArm64V8a()) {'),
      source.indexOf('} else if (isX86_64()) {'),
    );
    expect(
      [...body.matchAll(/tryLoadLibrary\("(\w+)"\)/g)].map(m => m[1]),
    ).toEqual([
      'rnllama_jni_v8_2_dotprod_i8mm_hexagon_opencl',
      'rnllama_jni_v8_2_dotprod_i8mm',
      'rnllama_jni_v8_2_dotprod',
      'rnllama_jni_v8_2_i8mm',
      'rnllama_jni_v8_2',
      'rnllama_jni_v8',
    ]);
  });

  it('pins the methods it mirrors', () => {
    expect({
      getCpuFeatures: methodBody('String getCpuFeatures()'),
      hasExynosM1ToM3Core: methodBody('boolean hasExynosM1ToM3Core()'),
      hasExynos9810Hint: methodBody('boolean hasExynos9810Hint()'),
    }).toEqual({
      getCpuFeatures:
        'StringBuilder features = new StringBuilder(); try (BufferedReader br = new BufferedReader(new FileReader("/proc/cpuinfo"))) { String line; while ((line = br.readLine()) != null) { String lower = line.toLowerCase(Locale.ROOT); if (lower.startsWith("features") || lower.startsWith("flags")) { int idx = lower.indexOf(\':\'); if (idx != -1 && idx + 1 < lower.length()) { features.append(lower.substring(idx + 1).trim()).append(" "); } } } } catch (IOException ignored) { } return features.toString();',
      hasExynosM1ToM3Core:
        'try (BufferedReader br = new BufferedReader(new FileReader("/proc/cpuinfo"))) { String implementer = null; String line; while ((line = br.readLine()) != null) { String lower = line.toLowerCase(Locale.ROOT); int idx = lower.indexOf(\':\'); if (idx == -1) { continue; } String value = lower.substring(idx + 1).trim(); if (lower.startsWith("processor")) { implementer = null; } else if (lower.startsWith("cpu implementer")) { implementer = value; } else if (lower.startsWith("cpu part") && "0x53".equals(implementer)) { try { if (Integer.decode(value) < 0x003) { return true; } } catch (NumberFormatException ignored) { } } } } catch (IOException ignored) { } return false;',
      hasExynos9810Hint:
        'String hints = lowerOrEmpty(Build.HARDWARE) + " " + lowerOrEmpty(Build.BOARD); return hints.contains("exynos9810") || hints.contains("universal9810");',
    });
  });
});

const EXYNOS_9810: Hints = {
  HARDWARE: 'samsungexynos9810',
  BOARD: 'universal9810',
};

describe('the CPU rung on the Exynos 9810', () => {
  it.each([
    ['Exynos M3 cores online and both hints', 'galaxy-s9-global', EXYNOS_9810],
    ['Exynos M3 cores online and no hint', 'galaxy-s9-global', {}],
    ['Exynos M3 cores offline', 'galaxy-s9-global-m3-offline', EXYNOS_9810],
    [
      'Exynos M3 cores offline, HARDWARE only',
      'galaxy-s9-global-m3-offline',
      {HARDWARE: EXYNOS_9810.HARDWARE},
    ],
    [
      'Exynos M3 cores offline, BOARD only',
      'galaxy-s9-global-m3-offline',
      {BOARD: EXYNOS_9810.BOARD},
    ],
  ])('is v8 with %s', (_case, name, hints) => {
    expect(cpuRung(fixture(name), hints)).toBe('rnllama_jni_v8');
  });

  it('is v8 when /proc/cpuinfo cannot be read', () => {
    expect(cpuRung(null, {HARDWARE: EXYNOS_9810.HARDWARE})).toBe(
      'rnllama_jni_v8',
    );
  });
});

describe('the CPU rung elsewhere is unchanged', () => {
  it.each([
    ['galaxy-s9-us', 'rnllama_jni_v8_2', {HARDWARE: 'qcom', BOARD: 'sdm845'}],
    ['galaxy-s8-global', 'rnllama_jni_v8', {BOARD: 'universal8895'}],
    ['galaxy-s7-global', 'rnllama_jni_v8', {BOARD: 'universal8890'}],
    ['galaxy-a8-2018', 'rnllama_jni_v8', {BOARD: 'universal7885'}],
    ['oneplus-5', 'rnllama_jni_v8', {}],
    ['pixel-2-xl', 'rnllama_jni_v8', {}],
    [
      'synthetic-exynos-m4-m5',
      'rnllama_jni_v8_2_dotprod',
      {HARDWARE: 'samsungexynos9820', BOARD: 'universal9820'},
    ],
    ['oneplus-6', 'rnllama_jni_v8_2', {HARDWARE: 'qcom', BOARD: 'sdm845'}],
    [
      'redmi-12c',
      'rnllama_jni_v8_2_dotprod',
      {HARDWARE: 'mt6768', BOARD: 'aether'},
    ],
    [
      'pixel-9',
      'rnllama_jni_v8_2_dotprod_i8mm',
      {HARDWARE: 'tokay', BOARD: 'tokay'},
    ],
    // CPU rung only: the Hexagon/Adreno gate above it picks the hexagon_opencl build there.
    [
      'galaxy-s23',
      'rnllama_jni_v8_2_dotprod_i8mm',
      {HARDWARE: 'qcom', BOARD: 'kalama'},
    ],
    // Left open: offline M3 cores and no hint, which MIDR cannot see.
    ['galaxy-s9-global-m3-offline', 'rnllama_jni_v8_2', {}],
  ])('%s stays on %s', (name, rung, hints: Hints) => {
    expect(cpuRung(fixture(name), hints)).toBe(rung);
  });

  it('ignores a Samsung part it cannot parse', () => {
    const cpuinfo = fixture('galaxy-s9-global').replace(
      /CPU part\t: 0x002/g,
      'CPU part\t: m3',
    );
    expect(cpuRung(cpuinfo, {})).toBe('rnllama_jni_v8_2');
  });
});
