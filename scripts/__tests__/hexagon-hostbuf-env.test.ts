import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..');
const MAIN_APPLICATION = path.join(
  ROOT,
  'android/app/src/main/java/com/pocketpalai/MainApplication.kt',
);
const LLAMA_RN = path.join(ROOT, 'node_modules', 'llama.rn');
const GGML_HEXAGON = path.join(
  LLAMA_RN,
  'vendor/llama.cpp/ggml/src/ggml-hexagon/ggml-hexagon.cpp',
);

const HOSTBUF_OFF =
  /\bOs\.setenv\(\s*"GGML_HEXAGON_HOSTBUF"\s*,\s*"0"\s*,\s*true\s*\)/g;
const SOLOADER_INIT = /\bSoLoader\.init\(/;
const ON_CREATE = /override\s+fun\s+onCreate\s*\(\s*\)\s*\{/;
const SETS_HOSTBUF = /\b(setenv|putenv)\s*\(\s*"GGML_HEXAGON_HOSTBUF/;

function stripComments(src: string): string {
  return src.replace(
    /("(?:[^"\\\n]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (m, str) => str ?? m.replace(/[^\n]/g, ' '),
  );
}

function bodyAfter(code: string, open: number): string {
  let depth = 1;
  for (let i = open; i < code.length; i++) {
    depth += code[i] === '{' ? 1 : code[i] === '}' ? -1 : 0;
    if (depth === 0) {
      return code.slice(open, i);
    }
  }
  return code.slice(open);
}

function files(dir: string, ext: RegExp): string[] {
  return fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return files(full, ext);
    }
    return ext.test(entry.name) ? [full] : [];
  });
}

const app = stripComments(fs.readFileSync(MAIN_APPLICATION, 'utf-8'));
const onCreateHead = ON_CREATE.exec(app);
const onCreate = onCreateHead
  ? bodyAfter(app, onCreateHead.index + onCreateHead[0].length)
  : '';
const hexagon = stripComments(fs.readFileSync(GGML_HEXAGON, 'utf-8'));

/**
 * Hexagon host buffers put CPU-assigned weights (the token embedding table)
 * in DSP-shared memory, which overflows the v73 DSP address space at load.
 * ggml-hexagon reads the variable once, on first backend use, so it must be
 * set before the native libraries load.
 */
describe('Hexagon host buffers are off', () => {
  it('finds onCreate and SoLoader.init in MainApplication', () => {
    expect(onCreate).toMatch(SOLOADER_INIT);
  });

  it('sets GGML_HEXAGON_HOSTBUF to "0" once, in onCreate', () => {
    expect(app.match(HOSTBUF_OFF)).toHaveLength(1);
    expect(onCreate.match(HOSTBUF_OFF)).toHaveLength(1);
  });

  it('sets it before SoLoader.init', () => {
    const set = onCreate.search(HOSTBUF_OFF);
    expect(set).toBeGreaterThanOrEqual(0);
    expect(set).toBeLessThan(onCreate.search(SOLOADER_INIT));
  });

  it('is read by the vendored ggml-hexagon, where "0" disables host buffers', () => {
    expect(hexagon).toMatch(
      /\bstr_hostbuf\s*=\s*getenv\(\s*"GGML_HEXAGON_HOSTBUF"\s*\)/,
    );
    expect(hexagon).toMatch(
      /\bopt_hostbuf\s*=[^;]*\batoi\(\s*str_hostbuf\s*\)\s*!=\s*0/,
    );
    const head =
      /ggml_backend_hexagon_device_get_host_buffer_type\s*\([^)]*\)\s*\{/.exec(
        hexagon,
      );
    expect(head).not.toBeNull();
    const body = bodyAfter(hexagon, head!.index + head![0].length);
    expect(body).toMatch(
      /if\s*\(\s*!\s*opt_hostbuf\s*\)\s*\{\s*return\s+(NULL|nullptr)\s*;/,
    );
  });

  it('is not overwritten by llama.rn', () => {
    const sources = [
      ...files(path.join(LLAMA_RN, 'android', 'src'), /\.(java|kt|cpp|h)$/),
      ...files(path.join(LLAMA_RN, 'cpp'), /\.(c|cpp|h|hpp)$/),
    ];
    expect(sources.length).toBeGreaterThan(0);
    const offenders = sources
      .filter(file => SETS_HOSTBUF.test(fs.readFileSync(file, 'utf-8')))
      .map(file => path.relative(ROOT, file));
    expect(offenders).toEqual([]);
  });
});
