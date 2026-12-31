import * as fs from 'fs';
import * as path from 'path';

const APP_ROOT = path.join(__dirname, '../..');
const MAIN_APPLICATION = path.join(
  APP_ROOT,
  'android/app/src/main/java/com/pocketpalai/MainApplication.kt',
);
const LLAMA_RN = path.join(APP_ROOT, 'node_modules', 'llama.rn');
const SOURCE = /\.(java|kt|c|cc|cpp|h|hpp|m|mm)$/;

it('turns Hexagon host buffers off before the native libraries load', () => {
  const src = fs.readFileSync(MAIN_APPLICATION, 'utf-8');
  const hostbufOff = src.search(
    /^\s*Os\.setenv\("GGML_HEXAGON_HOSTBUF", "0", true\)/m,
  );
  expect(hostbufOff).toBeGreaterThan(-1);
  expect(hostbufOff).toBeLessThan(src.search(/^\s*SoLoader\.init\(/m));
});

it('leaves the host-buffer value to the app in the installed llama.rn', () => {
  const sources = ['android/src', 'cpp', 'vendor/llama.cpp/ggml/src']
    .flatMap(dir =>
      fs
        .readdirSync(path.join(LLAMA_RN, dir), {
          recursive: true,
          encoding: 'utf-8',
        })
        .map(file => path.join(dir, file)),
    )
    .filter(file => SOURCE.test(file));
  expect(sources).toContain('android/src/main/java/com/rnllama/RNLlama.java');

  const sets = sources.flatMap(file =>
    [
      ...fs
        .readFileSync(path.join(LLAMA_RN, file), 'utf-8')
        .matchAll(/setenv\(\s*"GGML_HEXAGON_HOSTBUF"\s*,([^,]*),([^)]*)\)/g),
    ].map(([, value, overwrite]) => ({
      file,
      value: value.trim(),
      overwrite: overwrite.trim(),
    })),
  );

  sets.forEach(set =>
    expect(set).toEqual({
      file: set.file,
      value: '"0"',
      overwrite: expect.stringMatching(/^(false|0)$/),
    }),
  );
});
