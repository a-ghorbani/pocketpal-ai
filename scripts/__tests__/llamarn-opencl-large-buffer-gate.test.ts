import * as fs from 'fs';
import * as path from 'path';

const OPENCL_DIR = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  'llama.rn',
  'vendor',
  'llama.cpp',
  'ggml',
  'src',
  'ggml-opencl',
);
const OPENCL_CPP = path.join(OPENCL_DIR, 'ggml-opencl.cpp');
const INIT_HEAD =
  /static\s+ggml_backend_opencl_context\s*\*\s*ggml_cl_init\s*\(\s*ggml_backend_dev_t\s+dev\s*\)\s*\{/;
const OPTS_WRITE = /backend_ctx->kernel_compile_opts\s*=(?!=)/;
const FLAG_WRITE = /\badreno_use_large_buffer\s*=(?!=)/g;
const ANY_FLAG_WRITE = /\badreno_use_large_buffer\s*(?:[|&^]?=)(?!=)/g;

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, m => ' '.repeat(m.length));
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

function callsCompiler(code: string, window: string): boolean {
  if (/\bclBuildProgram\s*\(/.test(window)) {
    return true;
  }
  return [...window.matchAll(/\b(\w+)\s*\(/g)].some(([, name]) => {
    const def = new RegExp(
      `\\bstatic\\s+bool\\s+${name}\\s*\\([^)]*\\)\\s*\\{`,
    );
    const m = def.exec(code);
    return (
      !!m &&
      /\bclBuildProgram\s*\(/.test(bodyAfter(code, m.index + m[0].length))
    );
  });
}

/**
 * Why ggml-opencl could still put `-qcom-enable-large-buffer` into the
 * compile options of a driver that rejects it. Every kernel build uses those
 * options and a failed build is fatal (`exit(1)`), so the large-buffer flag
 * must be final, and checked against the driver, before `ggml_cl_init` builds
 * `kernel_compile_opts`.
 */
function largeBufferProblems(src: string): string[] {
  const code = stripComments(src);
  const head = INIT_HEAD.exec(code);
  if (!head) {
    return ['ggml_cl_init definition not found'];
  }
  const init = head.index;
  const rel = code.slice(init).search(OPTS_WRITE);
  if (rel < 0) {
    return ['kernel_compile_opts assignment not found in ggml_cl_init'];
  }
  const opts = init + rel;
  const writes = [...code.matchAll(FLAG_WRITE)].map(m => m.index ?? 0);
  if (writes.length === 0) {
    return ['adreno_use_large_buffer is never set'];
  }
  const problems = writes
    .filter(at => at < init || at > opts)
    .map(
      at =>
        `adreno_use_large_buffer set at line ${
          code.slice(0, at).split('\n').length
        }, outside ggml_cl_init before kernel_compile_opts`,
    );
  const first = writes.find(at => at > init && at < opts) ?? opts;
  const decision = code.slice(first, opts);
  if (!/\badreno_has_large_buffer\b/.test(decision)) {
    problems.push('large buffer not gated on cl_qcom_large_buffer');
  }
  if (!callsCompiler(code, decision)) {
    problems.push('large buffer not checked against the compiler');
  }
  return problems;
}

/**
 * Writes of the large-buffer flag in OpenCL host sources other than
 * ggml-opencl.cpp, as `file:line`. ggml_cl_init is its only writer, so the
 * decision checked above is final.
 */
function flagWritesElsewhere(sources: Record<string, string>): string[] {
  return Object.entries(sources)
    .filter(([file]) => file !== 'ggml-opencl.cpp')
    .flatMap(([file, src]) => {
      const code = stripComments(src);
      return [...code.matchAll(ANY_FLAG_WRITE)].map(
        m => `${file}:${code.slice(0, m.index).split('\n').length}`,
      );
    });
}

function hostSources(dir: string): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(dir, {recursive: true, encoding: 'utf-8'})
      .filter(rel => /\.(?:cpp|h)$/.test(rel))
      .filter(rel => rel.split(path.sep)[0] !== 'kernels')
      .sort()
      .map(rel => [rel, fs.readFileSync(path.join(dir, rel), 'utf-8')]),
  );
}

describe('installed llama.rn ggml-opencl', () => {
  it('decides large buffer before building the kernel compile options', () => {
    expect(largeBufferProblems(fs.readFileSync(OPENCL_CPP, 'utf-8'))).toEqual(
      [],
    );
  });

  it('reads the split host sources', () => {
    expect(Object.keys(hostSources(OPENCL_DIR))).toEqual(
      expect.arrayContaining([
        'ggml-opencl.cpp',
        path.join('ops', 'top_k_mask.cpp'),
      ]),
    );
  });

  it('sets the large-buffer flag nowhere but ggml-opencl.cpp', () => {
    expect(flagWritesElsewhere(hostSources(OPENCL_DIR))).toEqual([]);
  });
});

describe('flagWritesElsewhere', () => {
  it.each([
    ['an assignment', 'backend_ctx->adreno_use_large_buffer = true;'],
    ['a compound assignment', 'backend_ctx->adreno_use_large_buffer |= x;'],
  ])('flags %s in another source', (_name, line) => {
    expect(
      flagWritesElsewhere({
        'ggml-opencl.cpp': '',
        'ops/x.cpp': `void f() {\n    ${line}\n}`,
      }),
    ).toEqual(['ops/x.cpp:2']);
  });

  it.each([
    [
      'a read in an option string',
      'opts += backend_ctx->adreno_use_large_buffer ? " -qcom-enable-large-buffer" : "";',
    ],
    ['a comparison', 'if (backend_ctx->adreno_use_large_buffer == false) {}'],
    ['a write in a comment', '// backend_ctx->adreno_use_large_buffer = true;'],
    ['the field declaration', 'bool adreno_use_large_buffer;'],
  ])('passes %s', (_name, line) => {
    expect(flagWritesElsewhere({'ops/x.cpp': line})).toEqual([]);
  });

  it('leaves ggml-opencl.cpp to largeBufferProblems', () => {
    expect(
      flagWritesElsewhere({
        'ggml-opencl.cpp': 'backend_ctx->adreno_use_large_buffer = false;',
      }),
    ).toEqual([]);
  });
});

const INIT =
  'static ggml_backend_opencl_context * ggml_cl_init(ggml_backend_dev_t dev) {';
const SET_FLAG =
  '    backend_ctx->adreno_use_large_buffer = getenv("GGML_OPENCL_ADRENO_USE_LARGE_BUFFER") != nullptr &&\n' +
  '                                           backend_ctx->gpu_family == GPU_FAMILY::ADRENO;';
const BUILD_OPTS =
  '    backend_ctx->kernel_compile_opts = ggml_opencl_make_compile_opts(backend_ctx.get());';
const PROBE_FN = `static bool ggml_opencl_compiler_accepts(cl_context ctx, cl_device_id dev, const std::string & compile_opts) {
    const char * src = "kernel void k(global int * a) { a[0] = 0; }";
    cl_int err;
    cl_program p = clCreateProgramWithSource(ctx, 1, &src, NULL, &err);
    if (err != CL_SUCCESS) {
        return false;
    }
    err = clBuildProgram(p, 1, &dev, compile_opts.c_str(), NULL, NULL);
    clReleaseProgram(p);
    return err == CL_SUCCESS;
}`;
const GATE = `    if (backend_ctx->adreno_use_large_buffer) {
        if (!backend_ctx->adreno_has_large_buffer) {
            backend_ctx->adreno_use_large_buffer = false;
        } else if (!ggml_opencl_compiler_accepts(dev_ctx->context, device, ggml_opencl_make_compile_opts(backend_ctx.get()))) {
            backend_ctx->adreno_use_large_buffer = false;
        }
    }`;
const LATE_CHECK = `static void ggml_opencl_print_backend_info(ggml_backend_opencl_device_context * dev_ctx) {
    if (backend_ctx->adreno_use_large_buffer) {
        if (!backend_ctx->adreno_has_large_buffer) {
            backend_ctx->adreno_use_large_buffer = false;
        }
    }
}`;
const init = (...lines: string[]) => [INIT, ...lines, '}'].join('\n');

describe('largeBufferProblems', () => {
  it('flags the late check in print_backend_info (llama.rn 0.13.0-rc.0 to rc.11)', () => {
    expect(
      largeBufferProblems(
        [PROBE_FN, init(SET_FLAG, BUILD_OPTS), LATE_CHECK].join('\n'),
      ),
    ).toEqual([
      'adreno_use_large_buffer set at line 20, outside ggml_cl_init before kernel_compile_opts',
      'large buffer not gated on cl_qcom_large_buffer',
      'large buffer not checked against the compiler',
    ]);
  });

  it('flags a flag write after the options are built', () => {
    expect(
      largeBufferProblems(
        [PROBE_FN, init(BUILD_OPTS, SET_FLAG, GATE)].join('\n'),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /outside ggml_cl_init before kernel_compile_opts/,
        ),
      ]),
    );
  });

  it('flags an extension-only gate with no compiler probe (llama.rn 0.12.x)', () => {
    const extensionOnly = GATE.replace(
      /\s*\} else if[\s\S]*?\{\n[^\n]*\n/,
      '\n',
    );
    expect(
      largeBufferProblems(init(SET_FLAG, extensionOnly, BUILD_OPTS)),
    ).toEqual(['large buffer not checked against the compiler']);
  });

  it('flags a probe-only gate that ignores the extension', () => {
    const probeOnly = GATE.replace(
      /if \(!backend_ctx->adreno_has_large_buffer\) \{\n[^\n]*\n\s*\} else /,
      '',
    );
    expect(
      largeBufferProblems(
        [PROBE_FN, init(SET_FLAG, probeOnly, BUILD_OPTS)].join('\n'),
      ),
    ).toEqual(['large buffer not gated on cl_qcom_large_buffer']);
  });

  it('flags a probe that never builds a program', () => {
    const noBuild = PROBE_FN.replace(/\s*err = clBuildProgram[^\n]*/, '');
    expect(
      largeBufferProblems(
        [noBuild, init(SET_FLAG, GATE, BUILD_OPTS)].join('\n'),
      ),
    ).toEqual(['large buffer not checked against the compiler']);
  });

  it('flags a gate that is commented out', () => {
    const commented = GATE.split('\n')
      .map(l => `//${l}`)
      .join('\n');
    expect(
      largeBufferProblems(
        [PROBE_FN, init(SET_FLAG, commented, BUILD_OPTS)].join('\n'),
      ),
    ).toEqual([
      'large buffer not gated on cl_qcom_large_buffer',
      'large buffer not checked against the compiler',
    ]);
  });

  it('passes the extension check plus compiler probe before the options', () => {
    expect(
      largeBufferProblems(
        [PROBE_FN, init(SET_FLAG, GATE, BUILD_OPTS)].join('\n'),
      ),
    ).toEqual([]);
  });

  it('passes a print_backend_info that only logs the decision', () => {
    const logOnly = `static void ggml_opencl_print_backend_info(ggml_backend_opencl_device_context * dev_ctx) {
    if (backend_ctx->adreno_use_large_buffer) {
        GGML_LOG_INFO("ggml_opencl: Adreno large buffer enabled\\n");
    }
}`;
    expect(
      largeBufferProblems(
        [PROBE_FN, init(SET_FLAG, GATE, BUILD_OPTS), logOnly].join('\n'),
      ),
    ).toEqual([]);
  });

  it('passes a probe called directly with clBuildProgram in the window', () => {
    const inline = `    if (backend_ctx->adreno_use_large_buffer && !backend_ctx->adreno_has_large_buffer) {
        backend_ctx->adreno_use_large_buffer = false;
    }
    if (backend_ctx->adreno_use_large_buffer && clBuildProgram(p, 1, &device, opts.c_str(), NULL, NULL) != CL_SUCCESS) {
        backend_ctx->adreno_use_large_buffer = false;
    }`;
    expect(largeBufferProblems(init(SET_FLAG, inline, BUILD_OPTS))).toEqual([]);
  });
});
