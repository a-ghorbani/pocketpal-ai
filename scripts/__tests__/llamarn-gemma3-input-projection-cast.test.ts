import * as fs from 'fs';
import * as path from 'path';

const SIGLIP_CPP = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  'llama.rn',
  'vendor',
  'llama.cpp',
  'tools',
  'mtmd',
  'models',
  'siglip.cpp',
);

const source = fs.readFileSync(SIGLIP_CPP, 'utf-8');
const gemma3Start = source.indexOf('proj_type == PROJECTOR_TYPE_GEMMA3');
const gemma3End = source.indexOf('} else if (proj_type ==', gemma3Start);
const gemma3Block = source.slice(gemma3Start, gemma3End);

const CAST =
  /ggml_tensor\s*\*\s*(\w+)\s*=\s*model\.mm_input_proj_w\s*;\s*if\s*\(\s*ggml_is_quantized\(\s*\1->type\s*\)\s*\)\s*\{\s*\1\s*=\s*ggml_cast\(\s*ctx0\s*,\s*ggml_cast\(\s*ctx0\s*,\s*\1\s*,\s*GGML_TYPE_F32\s*\)\s*,\s*GGML_TYPE_F16\s*\)\s*;\s*\}/;

describe('llama.rn Gemma 3 projector input projection', () => {
  it('finds the Gemma 3 branch in the installed siglip.cpp', () => {
    expect(gemma3Start).toBeGreaterThan(-1);
    expect(gemma3End).toBeGreaterThan(gemma3Start);
    expect(gemma3Block).toContain('mm_input_proj_w');
  });

  it('never transposes the weight as stored', () => {
    expect(gemma3Block).not.toMatch(
      /ggml_transpose\(\s*ctx0\s*,\s*model\.mm_input_proj_w\s*\)/,
    );
  });

  it('dequantizes a quantized weight through F32 to F16 before transposing it', () => {
    const cast = CAST.exec(gemma3Block);
    expect(cast).not.toBeNull();
    const local = cast![1];
    const transpose = gemma3Block.search(
      new RegExp(
        `ggml_cont\\(\\s*ctx0\\s*,\\s*ggml_transpose\\(\\s*ctx0\\s*,\\s*${local}\\s*\\)\\s*\\)`,
      ),
    );
    expect(transpose).toBeGreaterThan(cast!.index);
  });
});
