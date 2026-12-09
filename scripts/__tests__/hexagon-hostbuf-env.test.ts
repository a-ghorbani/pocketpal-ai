import * as fs from 'fs';
import * as path from 'path';

const MAIN_APPLICATION = path.join(
  __dirname,
  '../../android/app/src/main/java/com/pocketpalai/MainApplication.kt',
);

it('turns Hexagon host buffers off before the native libraries load', () => {
  const src = fs.readFileSync(MAIN_APPLICATION, 'utf-8');
  const hostbufOff = src.search(
    /^\s*Os\.setenv\("GGML_HEXAGON_HOSTBUF", "0", true\)/m,
  );
  expect(hostbufOff).toBeGreaterThan(-1);
  expect(hostbufOff).toBeLessThan(src.search(/^\s*SoLoader\.init\(/m));
});
