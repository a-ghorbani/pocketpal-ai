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

type Fatality =
  | {kind: 'always'; fatal: boolean}
  | {kind: 'argument'; index: number; fatalWhenAbsent: boolean};

interface Builder {
  source: number;
  fatality: Fatality;
}

interface Param {
  name: string;
  defaultValue?: string;
}

interface FunctionBody {
  file: string;
  name: string;
  params: Param[];
  start: number;
  end: number;
}

interface Call {
  name: string;
  offset: number;
  args: string[];
}

interface BuildSite {
  file: string;
  line: number;
  via: string;
  program: string;
  prefixes: string[];
  fatal: boolean;
}

interface FatalBuildScan {
  builders: Record<string, Builder>;
  sites: BuildSite[];
  errors: string[];
}

const SEEDS: Record<string, Builder> = {
  build_program_from_source_ex: {
    source: 2,
    fatality: {kind: 'argument', index: 4, fatalWhenAbsent: true},
  },
  build_program_from_source_cached: {
    source: 1,
    fatality: {kind: 'argument', index: 3, fatalWhenAbsent: true},
  },
};
const CL_BUILD_PROGRAM_CALLERS = [
  'build_program_from_binary',
  'build_program_from_source_ex',
  'cl_program_cache_try_load',
  'ggml_opencl_compiler_accepts',
];
const ALWAYS_FATAL: Fatality = {kind: 'always', fatal: true};
const NOT_FUNCTIONS = new Set(['if', 'for', 'while', 'switch']);

/**
 * Blanks comments, and the contents of string and character literals other
 * than `#include` paths, keeping every offset and line in place.
 */
function codeView(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === '//') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (two === '/*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (src[i] === '"' || src[i] === "'") {
      const quote = src[i];
      let j = i + 1;
      while (j < src.length && src[j] !== quote && src[j] !== '\n') {
        j += src[j] === '\\' ? 2 : 1;
      }
      const literal = src.slice(i, j + 1);
      const lineStart = out.lastIndexOf('\n') + 1;
      const isInclude = /^\s*#\s*include\s*$/.test(out.slice(lineStart));
      out += isInclude
        ? literal
        : quote + ' '.repeat(Math.max(0, literal.length - 2)) + quote;
      i = j + 1;
    } else {
      out += src[i];
      i++;
    }
  }
  return out;
}

function closing(code: string, open: number): number {
  const pair: Record<string, string> = {'(': ')', '{': '}'};
  const close = pair[code[open]];
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === code[open]) {
      depth++;
    } else if (code[i] === close) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return code.length;
}

function splitTop(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const c of text) {
    if ('([{'.includes(c)) {
      depth++;
    } else if (')]}'.includes(c)) {
      depth--;
    }
    if (c === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += c;
    }
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

function parseParams(list: string): Param[] {
  return splitTop(list, ',').flatMap(p => {
    const m = p.match(/^[\s\S]*?(\w+)\s*(?:=\s*([\s\S]+))?$/);
    return m ? [{name: m[1], defaultValue: m[2]?.trim()}] : [];
  });
}

/**
 * Function definitions at file scope, looking inside namespace and
 * `extern "C"` blocks. A function's body is not searched for nested
 * definitions.
 */
function functionBodies(
  file: string,
  code: string,
  from = 0,
  to = code.length,
): FunctionBody[] {
  const out: FunctionBody[] = [];
  let i = from;
  while (i < to) {
    if (code[i] !== '{') {
      i++;
      continue;
    }
    const end = closing(code, i);
    const before = code.slice(Math.max(from, i - 600), i);
    const head = before.match(/\b(\w+)\s*\(([^;{}]*)\)\s*(?:const\s*)?$/);
    if (/(?:\bnamespace(?:\s+[\w:]+)?|\bextern\s+"\s*")\s*$/.test(before)) {
      out.push(...functionBodies(file, code, i + 1, end));
    } else if (head && !NOT_FUNCTIONS.has(head[1])) {
      out.push({
        file,
        name: head[1],
        params: parseParams(head[2]),
        start: i,
        end,
      });
    }
    i = end + 1;
  }
  return out;
}

function callsTo(body: string, names: string[]): Call[] {
  const pattern = new RegExp(`\\b(${names.join('|')})\\s*\\(`, 'g');
  return [...body.matchAll(pattern)].map(m => {
    const open = body.indexOf('(', m.index);
    return {
      name: m[1],
      offset: m.index ?? 0,
      args: splitTop(body.slice(open + 1, closing(body, open)), ','),
    };
  });
}

function sourceOperands(expr: string): string[] {
  let e = expr.trim().replace(/\.c_str\(\)\s*$/, '');
  while (e.startsWith('(') && closing(e, 0) === e.length - 1) {
    e = e.slice(1, -1).trim();
  }
  return splitTop(e.replace(/\.c_str\(\)\s*$/, ''), '+');
}

function literalFatal(arg: string): boolean | undefined {
  const a = arg.replace(/\s/g, '');
  return a === 'true' ? true : a === 'false' ? false : undefined;
}

/**
 * The fatality of a builder call given its arguments. An argument naming one
 * of `params` (the enclosing helper's own) forwards that parameter; any other
 * argument that is not a literal counts as fatal.
 */
function callFatality(
  fatality: Fatality,
  args: string[],
  params: Param[] = [],
): Fatality {
  if (fatality.kind === 'always') {
    return fatality;
  }
  const arg = args[fatality.index];
  if (arg === undefined) {
    return {kind: 'always', fatal: fatality.fatalWhenAbsent};
  }
  const forwarded = params.findIndex(p => p.name === arg.trim());
  if (forwarded >= 0) {
    const fallback = params[forwarded].defaultValue;
    return {
      kind: 'argument',
      index: forwarded,
      fatalWhenAbsent:
        fallback === undefined ? true : (literalFatal(fallback) ?? true),
    };
  }
  return {kind: 'always', fatal: literalFatal(arg) ?? true};
}

function isFatal(fatality: Fatality, args: string[]): boolean {
  const resolved = callFatality(fatality, args);
  return resolved.kind === 'always' ? resolved.fatal : true;
}

function forwardsOwnSource(
  call: Call,
  builder: Builder,
  params: Param[],
): number {
  const arg = call.args[builder.source];
  const operands = arg === undefined ? [] : sourceOperands(arg);
  return operands.length === 1
    ? params.findIndex(p => p.name === operands[0])
    : -1;
}

function combine(fatalities: Fatality[]): Fatality {
  if (fatalities.some(f => f.kind === 'always' && f.fatal)) {
    return ALWAYS_FATAL;
  }
  const forwarded = fatalities.flatMap(f => (f.kind === 'argument' ? [f] : []));
  if (forwarded.length === 0) {
    return {kind: 'always', fatal: false};
  }
  const [first] = forwarded;
  return forwarded.every(
    f => f.index === first.index && f.fatalWhenAbsent === first.fatalWhenAbsent,
  )
    ? first
    : ALWAYS_FATAL;
}

/**
 * The build helpers, from the two internal builders: every function that
 * passes one of its own parameters as the source of a builder, recomputed
 * until nothing changes. A helper is fatal when any of its forwarding calls
 * is.
 */
function liftHelpers(
  bodies: FunctionBody[],
  codes: Record<string, string>,
): Record<string, Builder> {
  let builders: Record<string, Builder> = {...SEEDS};
  for (let round = 0; round <= bodies.length; round++) {
    const next: Record<string, Builder> = {...SEEDS};
    for (const fn of bodies) {
      if (fn.name in SEEDS) {
        continue;
      }
      const body = codes[fn.file].slice(fn.start, fn.end);
      const forwarding = callsTo(body, Object.keys(builders)).flatMap(call => {
        const inner = builders[call.name];
        const source = forwardsOwnSource(call, inner, fn.params);
        return source < 0
          ? []
          : [
              {
                source,
                fatality: callFatality(inner.fatality, call.args, fn.params),
              },
            ];
      });
      if (forwarding.length > 0) {
        const earlier = next[fn.name] ? [next[fn.name]] : [];
        next[fn.name] = {
          source: (earlier[0] ?? forwarding[0]).source,
          fatality: combine([...earlier, ...forwarding].map(f => f.fatality)),
        };
      }
    }
    if (JSON.stringify(next) === JSON.stringify(builders)) {
      return builders;
    }
    builders = next;
  }
  throw new Error('build helper lifting did not settle');
}

function embeddedProgram(before: string, operand: string): string | undefined {
  if (!/^\w+$/.test(operand)) {
    return undefined;
  }
  const decl = new RegExp(
    `std::string\\s+${operand}\\s*\\{\\s*#\\s*include\\s+"([\\w.]+)\\.h"`,
    'g',
  );
  return [...before.matchAll(decl)].pop()?.[1];
}

/**
 * Every OpenCL program build in the host sources, keyed by the embedded
 * `.cl` program it builds (the last operand of the source; earlier operands,
 * such as the IQ grids, are prefixes), with whether a failed build exits.
 * Fatal builds whose source cannot be traced to an embedded program are
 * errors.
 */
function scanFatalBuilds(sources: Record<string, string>): FatalBuildScan {
  const codes = Object.fromEntries(
    Object.entries(sources).map(([file, src]) => [file, codeView(src)]),
  );
  const bodies = Object.entries(codes).flatMap(([file, code]) =>
    functionBodies(file, code),
  );
  const builders = liftHelpers(bodies, codes);
  const sites: BuildSite[] = [];
  const errors: string[] = [];
  for (const fn of bodies) {
    if (fn.name in SEEDS) {
      continue;
    }
    const code = codes[fn.file];
    const body = code.slice(fn.start, fn.end);
    for (const call of callsTo(body, Object.keys(builders))) {
      const builder = builders[call.name];
      const at = `${fn.file}:${
        code.slice(0, fn.start + call.offset).split('\n').length
      } ${call.name}`;
      if (call.args.length <= builder.source) {
        errors.push(`${at}: too few arguments`);
        continue;
      }
      const forwarded = builders[fn.name]
        ? forwardsOwnSource(call, builder, fn.params)
        : -1;
      if (forwarded >= 0 && forwarded === builders[fn.name].source) {
        continue;
      }
      if (forwarded >= 0) {
        errors.push(`${at}: builds a second source parameter of ${fn.name}`);
        continue;
      }
      const fatal = isFatal(builder.fatality, call.args);
      const programs = sourceOperands(call.args[builder.source]).map(op =>
        embeddedProgram(body.slice(0, call.offset), op),
      );
      if (programs.some(p => p === undefined)) {
        if (fatal) {
          errors.push(
            `${at}: unresolved source ${call.args[builder.source].trim()}`,
          );
        }
        continue;
      }
      const resolved = programs as string[];
      sites.push({
        file: fn.file,
        line: code.slice(0, fn.start + call.offset).split('\n').length,
        via: call.name,
        program: resolved[resolved.length - 1],
        prefixes: resolved.slice(0, -1),
        fatal,
      });
    }
  }
  errors.push(...unreadBuilderCalls(codes, bodies, Object.keys(builders)));
  return {builders, sites, errors};
}

/**
 * Calls of a builder, or of clBuildProgram, that sit in no function body the
 * scan reads and are not a definition or declaration head: a macro, an
 * initializer, a default argument, or a function whose head the scan does not
 * recognise.
 */
function unreadBuilderCalls(
  codes: Record<string, string>,
  bodies: FunctionBody[],
  names: string[],
): string[] {
  const pattern = new RegExp(
    `\\b(${[...names, 'clBuildProgram'].join('|')})\\s*\\(`,
    'g',
  );
  return Object.entries(codes).flatMap(([file, code]) =>
    [...code.matchAll(pattern)]
      .filter(m => {
        const at = m.index ?? 0;
        if (bodies.some(b => b.file === file && at > b.start && at < b.end)) {
          return false;
        }
        const line = code.slice(code.lastIndexOf('\n', at) + 1, at);
        const close = closing(code, code.indexOf('(', at));
        const typed =
          /(?:[\w>]\s+|[*&]\s*)$/.test(line) &&
          !/\b(?:return|else|case|throw|new|co_return|co_yield)\s*$/.test(line);
        const head = /^[ \t]*(?:const[ \t]*)?[;{]/.test(code.slice(close + 1));
        return /^\s*#/.test(line) || !typed || !head;
      })
      .map(
        m =>
          `${file}:${code.slice(0, m.index).split('\n').length} ${m[1]}: outside any function the scan reads`,
      ),
  );
}

/** Every function whose body calls clBuildProgram directly. */
function clBuildProgramCallers(sources: Record<string, string>): string[] {
  const names = Object.entries(sources).flatMap(([file, src]) => {
    const code = codeView(src);
    return functionBodies(file, code)
      .filter(b => /\bclBuildProgram\s*\(/.test(code.slice(b.start, b.end)))
      .map(b => b.name);
  });
  return [...new Set(names)].sort();
}

/**
 * Why a failed OpenCL program build could exit the app with a program that
 * no device has proven: a fatal build whose program is not on the allowlist,
 * or one whose program cannot be named.
 */
function fatalProgramProblems(
  sources: Record<string, string>,
  allowlist: Record<string, string>,
): string[] {
  const {sites, errors} = scanFatalBuilds(sources);
  return [
    ...errors,
    ...sites
      .filter(s => s.fatal && !(s.program in allowlist))
      .map(
        s =>
          `${s.file}:${s.line} builds ${s.program} fatally and it is not on the allowlist`,
      ),
  ];
}

function functionBody(code: string, head: RegExp): string | undefined {
  const m = head.exec(code);
  if (!m) {
    return undefined;
  }
  const open = m.index + m[0].length - 1;
  return code.slice(open, closing(code, open) + 1);
}

function insideNullCheck(body: string, at: number, prog: string): boolean {
  const check = new RegExp(
    `\\bif\\s*\\(\\s*${prog}\\s*!=\\s*nullptr\\s*\\)\\s*$`,
  );
  let depth = 0;
  for (let i = at; i >= 0; i--) {
    if (body[i] === '}') {
      depth++;
    } else if (body[i] === '{') {
      if (depth > 0) {
        depth--;
      } else if (check.test(body.slice(0, i))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Why a failed, non-fatal conv_3d build could still reach a `CL_CHECK`:
 * each kernel creation and program release must run only for a program that
 * built.
 */
function conv3dNullGuardProblems(src: string): string[] {
  const body = functionBody(
    codeView(src),
    /\bvoid\s+ggml_cl_load_kernels_conv_3d\s*\([^)]*\)\s*\{/,
  );
  if (body === undefined) {
    return ['ggml_cl_load_kernels_conv_3d not found'];
  }
  return ['prog_f32', 'prog_f16_f32'].flatMap(prog => {
    const uses = [
      ...body.matchAll(
        new RegExp(
          `\\b(clCreateKernel|clReleaseProgram)\\s*\\(\\s*${prog}\\b`,
          'g',
        ),
      ),
    ];
    if (!uses.some(u => u[1] === 'clCreateKernel')) {
      return [`no clCreateKernel on ${prog}`];
    }
    return uses
      .filter(u => !insideNullCheck(body, u.index ?? 0, prog))
      .map(u => `${u[1]}(${prog}) runs outside if (${prog} != nullptr)`);
  });
}

/**
 * Why `supports_op` could accept CONV_3D on a device whose conv_3d kernel
 * failed to build. Before kernels load it cannot know, so it answers as
 * upstream does.
 */
function conv3dSupportsOpProblems(src: string): string[] {
  const body = functionBody(
    codeView(src),
    /\bstatic\s+bool\s+ggml_opencl_supports_op\s*\([^)]*\)\s*\{/,
  );
  if (body === undefined) {
    return ['ggml_opencl_supports_op not found'];
  }
  const label = /\bcase\s+GGML_OP_CONV_3D\s*:/.exec(body);
  if (!label) {
    return ['case GGML_OP_CONV_3D not found in ggml_opencl_supports_op'];
  }
  const rest = body.slice(label.index + label[0].length);
  const next = rest.search(/\bcase\s+\w+\s*:|\bdefault\s*:/);
  const caseText = rest.slice(0, next < 0 ? rest.length : next);
  const flat = caseText.replace(/\s+/g, ' ');
  return [
    ['F32', 'kernel_conv_3d_f32'],
    ['F16', 'kernel_conv_3d_f16_f32'],
  ]
    .filter(
      ([type, kernel]) =>
        !flat.includes(
          `op->src[0]->type == GGML_TYPE_${type} && (!backend_ctx->kernels_loaded || backend_ctx->conv_3d.${kernel} != nullptr)`,
        ),
    )
    .map(
      ([type, kernel]) =>
        `CONV_3D accepts ${type} sources without checking kernels_loaded and ${kernel}`,
    );
}

function hostSources(dir: string): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(dir, {recursive: true, encoding: 'utf-8'})
      .filter(rel => /\.(?:cpp|h)$/.test(rel))
      .filter(rel => rel.split(path.sep)[0] !== 'kernels')
      .sort()
      .map(rel => [
        rel.split(path.sep).join('/'),
        fs.readFileSync(path.join(dir, rel), 'utf-8'),
      ]),
  );
}

const FATAL_PROGRAM_ALLOWLIST: Record<string, string> = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, 'fixtures', 'opencl-fatal-programs.json'),
    'utf-8',
  ),
);

describe('installed llama.rn ggml-opencl', () => {
  const sources = hostSources(OPENCL_DIR);

  it('reads the split host sources', () => {
    expect(Object.keys(sources)).toEqual(
      expect.arrayContaining(['ggml-opencl.cpp', 'ops/conv_3d.cpp']),
    );
  });

  it('lifts the coopk build helpers as fatal', () => {
    const {builders} = scanFatalBuilds(sources);
    expect(builders.ggml_cl_build_program_coopk?.fatality).toEqual({
      kind: 'argument',
      index: expect.any(Number),
      fatalWhenAbsent: true,
    });
    expect(builders.ggml_cl_coopk_build_narrow?.fatality).toEqual({
      kind: 'always',
      fatal: true,
    });
  });

  it('lifts the public builders from the internal ones', () => {
    const {builders} = scanFatalBuilds(sources);
    expect(builders.build_program_from_source?.fatality).toEqual({
      kind: 'argument',
      index: 3,
      fatalWhenAbsent: true,
    });
    expect(builders.build_program_from_source_cached_ex?.fatality).toEqual({
      kind: 'argument',
      index: 3,
      fatalWhenAbsent: true,
    });
    expect(builders.cl_create_kernel_for?.fatality).toEqual(ALWAYS_FATAL);
  });

  it('calls clBuildProgram only from the known builders and probes', () => {
    expect(clBuildProgramCallers(sources)).toEqual(CL_BUILD_PROGRAM_CALLERS);
  });

  it('builds no program fatally that is not on the allowlist', () => {
    expect(fatalProgramProblems(sources, FATAL_PROGRAM_ALLOWLIST)).toEqual([]);
  });

  it('lists only programs that are built fatally', () => {
    const fatal = new Set(
      scanFatalBuilds(sources)
        .sites.filter(s => s.fatal)
        .map(s => s.program),
    );
    expect(
      Object.keys(FATAL_PROGRAM_ALLOWLIST).filter(p => !fatal.has(p)),
    ).toEqual([]);
  });

  it('creates and releases the conv_3d kernels only for programs that built', () => {
    expect(conv3dNullGuardProblems(sources['ops/conv_3d.cpp'])).toEqual([]);
  });

  it('refuses CONV_3D once kernels have loaded without its kernel', () => {
    expect(conv3dSupportsOpProblems(sources['ggml-opencl.cpp'])).toEqual([]);
  });

  it('gives every allowlisted program a reason', () => {
    expect(
      Object.entries(FATAL_PROGRAM_ALLOWLIST).filter(
        ([program, reason]) =>
          !program.endsWith('.cl') || typeof reason !== 'string' || !reason,
      ),
    ).toEqual([]);
  });
});

const INC = (name: string, program: string) =>
  `    const std::string ${name} {\n        #include "${program}.h"\n    };`;
const loader = (...lines: string[]) =>
  [
    'void ggml_cl_load_kernels_x(ggml_backend_opencl_context * backend_ctx) {',
    ...lines,
    '}',
  ].join('\n');
const FORWARDING_HELPER = `static cl_program helper(ggml_backend_opencl_context * backend_ctx, const char * src, const std::string & opts, int & n, bool fatal = true) {
    return build_program_from_source(backend_ctx, src, opts, fatal);
}
`;
const OLD = {'old.cl': 'proven'};
const BUILDERS = `static cl_program build_program_from_source_ex(cl_context ctx, cl_device_id dev, const char* program_buffer, const std::string &compile_opts, bool fatal, const char *tag, cl_command_queue retry_queue) {
    cl_program p = clCreateProgramWithSource(ctx, 1, &program_buffer, NULL, &err);
    err = clBuildProgram(p, 0, NULL, compile_opts.c_str(), NULL, NULL);
    if (err != CL_SUCCESS && fatal) {
        exit(1);
    }
    return err == CL_SUCCESS ? p : nullptr;
}
static cl_program build_program_from_source_cached(ggml_backend_opencl_context * backend_ctx, const char * program_buffer, const std::string & compile_opts, bool fatal, const char * tag, cl_command_queue retry_queue, bool * cache_hit) {
    return build_program_from_source_ex(backend_ctx->context, backend_ctx->device, program_buffer, compile_opts, fatal, tag, retry_queue);
}
cl_program build_program_from_source(ggml_backend_opencl_context * backend_ctx, const char* program_buffer, const std::string &compile_opts, bool fatal, const char *tag, cl_command_queue retry_queue) {
    return build_program_from_source_cached(backend_ctx, program_buffer, compile_opts, fatal, tag, retry_queue, nullptr);
}
cl_kernel cl_create_kernel_for(ggml_backend_opencl_context * backend_ctx, const std::string & kernel_src,
                               const std::string & compile_opts, cl_program & shared, int idx,
                               const char * name, cl_int * err) {
    if (!shared) {
        shared = build_program_from_source(backend_ctx, kernel_src.c_str(), compile_opts);
    }
    return clCreateKernel(shared, name, err);
}
cl_program build_program_from_source_cached_ex(ggml_backend_opencl_context * backend_ctx, const char* program_buffer, const std::string &compile_opts, bool fatal, const char *tag, cl_command_queue retry_queue) {
    bool hit = false;
    return build_program_from_source_cached(backend_ctx, program_buffer, compile_opts, fatal, tag, retry_queue, &hit);
}
`;
const BUILDER_DECLARATIONS = `cl_program build_program_from_source(
        ggml_backend_opencl_context * backend_ctx, const char * program_buffer,
        const std::string & compile_opts, bool fatal = true,
        const char * tag = nullptr, cl_command_queue retry_queue = nullptr);
cl_kernel cl_create_kernel_for(
        ggml_backend_opencl_context * backend_ctx, const std::string & kernel_src,
        const std::string & compile_opts, cl_program & shared, int idx,
        const char * name, cl_int * err);
`;
const problemsWith = (
  cpp: string,
  allowlist: Record<string, string>,
  common = BUILDERS,
) =>
  fatalProgramProblems(
    {
      'cl-common.cpp': common,
      'cl-common.h': BUILDER_DECLARATIONS,
      'ops/x.cpp': cpp,
    },
    allowlist,
  );

describe('fatalProgramProblems', () => {
  it.each([
    [
      'a new program built with the default fatal',
      loader(
        INC('kernel_src', 'foo.cl'),
        '    p = build_program_from_source(backend_ctx, kernel_src.c_str(), opts);',
      ),
      ['ops/x.cpp:5 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a false that is only in a comment',
      loader(
        INC('kernel_src', 'foo.cl'),
        '    p = build_program_from_source(backend_ctx, kernel_src.c_str(), opts /*, false*/);',
      ),
      ['ops/x.cpp:5 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a false that is only in a line comment',
      loader(
        INC('kernel_src', 'foo.cl'),
        '    p = build_program_from_source(backend_ctx, kernel_src.c_str(), opts // , false',
        '    );',
      ),
      ['ops/x.cpp:5 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'cl_create_kernel_for on a new program',
      loader(
        INC('kernel_src', 'foo.cl'),
        '    k = cl_create_kernel_for(backend_ctx, kernel_src, opts, prog, 0, "k", &err);',
      ),
      ['ops/x.cpp:5 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'build_program_from_source_cached_ex with true',
      loader(
        INC('kernel_src', 'foo.cl'),
        '    p = build_program_from_source_cached_ex(backend_ctx, kernel_src.c_str(), opts, true, "t", nullptr);',
      ),
      ['ops/x.cpp:5 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a fatal source that does not resolve',
      loader(
        '    p = build_program_from_source(backend_ctx, mystery.c_str(), opts);',
      ),
      [
        'ops/x.cpp:2 build_program_from_source: unresolved source mystery.c_str()',
      ],
    ],
    [
      'a new fatal program behind a gate',
      loader(
        '    if (backend_ctx->has_integer_dot) {',
        INC('kernel_src', 'foo.cl'),
        '        p = build_program_from_source(backend_ctx, kernel_src.c_str(), opts);',
        '    }',
      ),
      ['ops/x.cpp:6 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a grid prefix with a new kernel',
      loader(
        INC('grid_src', 'foo_grid.cl'),
        INC('kernel_src', 'foo.cl'),
        '    p = build_program_from_source(backend_ctx, (grid_src + kernel_src).c_str(), opts);',
      ),
      ['ops/x.cpp:8 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a prefix that does not resolve',
      loader(
        INC('kernel_src', 'old.cl'),
        '    p = build_program_from_source(backend_ctx, (mystery + kernel_src).c_str(), opts);',
      ),
      [
        'ops/x.cpp:5 build_program_from_source: unresolved source (mystery + kernel_src).c_str()',
      ],
    ],
    [
      'a helper that forwards fatal = true, called without it',
      FORWARDING_HELPER +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = helper(backend_ctx, kernel_src.c_str(), opts, n);',
        ),
      ['ops/x.cpp:8 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a two-level helper (the coopk narrow shape)',
      FORWARDING_HELPER +
        `static void narrow(ggml_backend_opencl_context * backend_ctx, const std::string & ks, const char * name) {
    p = helper(backend_ctx, ks.c_str(), opts, n);
}
` +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    narrow(backend_ctx, kernel_src, "k");',
        ),
      ['ops/x.cpp:11 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a helper whose fatal comes from a non-literal it does not own',
      `static cl_program helper(ggml_backend_opencl_context * backend_ctx, const char * src) {
    return build_program_from_source(backend_ctx, src, opts, backend_ctx->strict);
}
` +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = helper(backend_ctx, kernel_src.c_str());',
        ),
      ['ops/x.cpp:8 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a helper that tries non-fatally, then falls back to a fatal build',
      `static cl_program try_build(ggml_backend_opencl_context * backend_ctx, const char * src, const std::string & opts) {
    cl_program p = build_program_from_source(backend_ctx, src, opts, false);
    return p != nullptr ? p : build_program_from_source(backend_ctx, src, opts + " -O0");
}
` +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = try_build(backend_ctx, kernel_src.c_str(), opts);',
        ),
      ['ops/x.cpp:9 builds foo.cl fatally and it is not on the allowlist'],
    ],
    [
      'a helper that builds a second source parameter',
      `static void build_pair(ggml_backend_opencl_context * backend_ctx, const char * a, const char * b) {
    pa = build_program_from_source(backend_ctx, a, opts, false);
    pb = build_program_from_source(backend_ctx, b, opts);
}
` +
        loader(
          INC('src_a', 'old.cl'),
          INC('src_b', 'foo.cl'),
          '    build_pair(backend_ctx, src_a.c_str(), src_b.c_str());',
        ),
      [
        'ops/x.cpp:3 build_program_from_source: builds a second source parameter of build_pair',
      ],
    ],
    [
      'a build inside a function whose head the scan does not read',
      `static cl_program strict_build(ggml_backend_opencl_context * backend_ctx, const char * src) noexcept {
    return build_program_from_source(backend_ctx, src, opts);
}
` +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = strict_build(backend_ctx, kernel_src.c_str());',
        ),
      [
        'ops/x.cpp:2 build_program_from_source: outside any function the scan reads',
      ],
    ],
    [
      'a build in a macro',
      '#define BUILD(src) build_program_from_source(backend_ctx, src, opts)\n' +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = BUILD(kernel_src.c_str());',
        ),
      [
        'ops/x.cpp:1 build_program_from_source: outside any function the scan reads',
      ],
    ],
  ])('flags %s', (_name, cpp, problems) => {
    expect(problemsWith(cpp, OLD)).toEqual(problems);
  });

  it('flags a new public wrapper of the internal builder', () => {
    const wrapper = `cl_program build_program_from_source_quiet(ggml_backend_opencl_context * backend_ctx, const char * program_buffer, const std::string & compile_opts) {
    return build_program_from_source_cached(backend_ctx, program_buffer, compile_opts, true, nullptr, nullptr, nullptr);
}
`;
    expect(
      problemsWith(
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = build_program_from_source_quiet(backend_ctx, kernel_src.c_str(), opts);',
        ),
        OLD,
        BUILDERS + wrapper,
      ),
    ).toEqual([
      'ops/x.cpp:5 builds foo.cl fatally and it is not on the allowlist',
    ]);
  });

  it('flags a helper that forwards two different fatal parameters', () => {
    const twoFlags = `static cl_program two_flags(ggml_backend_opencl_context * backend_ctx, const char * src, bool quiet = false, bool fatal = true) {
    cl_program p = build_program_from_source(backend_ctx, src, opts, quiet);
    return p != nullptr ? p : build_program_from_source(backend_ctx, src, opts, fatal);
}
`;
    expect(
      problemsWith(
        twoFlags +
          loader(
            INC('kernel_src', 'foo.cl'),
            '    p = two_flags(backend_ctx, kernel_src.c_str(), false);',
          ),
        OLD,
      ),
    ).toEqual([
      'ops/x.cpp:9 builds foo.cl fatally and it is not on the allowlist',
    ]);
  });

  it('flags a builder whose head the scan does not read', () => {
    const noexceptBuilders = BUILDERS.replace(
      'bool * cache_hit) {',
      'bool * cache_hit) noexcept {',
    );
    expect(
      problemsWith(
        loader(
          INC('kernel_src', 'old.cl'),
          '    p = build_program_from_source(backend_ctx, kernel_src.c_str(), opts);',
        ),
        OLD,
        noexceptBuilders,
      ),
    ).toEqual([
      'cl-common.cpp:9 build_program_from_source_cached: outside any function the scan reads',
      'cl-common.cpp:10 build_program_from_source_ex: outside any function the scan reads',
    ]);
  });

  it('names a new direct caller of clBuildProgram', () => {
    expect(
      clBuildProgramCallers({
        'cl-common.cpp': BUILDERS,
        'ops/x.cpp': `static cl_program my_build(cl_program p, const char * opts) {
    clBuildProgram(p, 0, NULL, opts, NULL, NULL);
    return p;
}
`,
      }),
    ).not.toEqual(CL_BUILD_PROGRAM_CALLERS);
  });

  it('names both programs of the fatal conv_3d loader in llama.rn 0.13.1', () => {
    expect(
      fatalProgramProblems(
        {
          'cl-common.cpp': BUILDERS,
          'cl-common.h': BUILDER_DECLARATIONS,
          'ops/conv_3d.cpp': PRISTINE_CONV_3D_LOADER,
        },
        FATAL_PROGRAM_ALLOWLIST,
      ),
    ).toEqual([
      'ops/conv_3d.cpp:15 builds conv3d.cl fatally and it is not on the allowlist',
      'ops/conv_3d.cpp:16 builds conv3d_f16_f32.cl fatally and it is not on the allowlist',
    ]);
  });

  it.each([
    [
      'a new program built with /*fatal=*/false',
      loader(
        INC('kernel_src', 'foo.cl'),
        '    p = build_program_from_source(backend_ctx, kernel_src.c_str(), opts, /*fatal=*/false, "foo");',
      ),
      OLD,
    ],
    [
      'a new program on the allowlist',
      loader(
        INC('kernel_src', 'foo.cl'),
        '    p = build_program_from_source(backend_ctx, kernel_src.c_str(), opts);',
      ),
      {...OLD, 'foo.cl': 'proven'},
    ],
    [
      'a grid prefix with an allowlisted kernel',
      loader(
        INC('grid_src', 'foo_grid.cl'),
        INC('kernel_src', 'old.cl'),
        '    p = build_program_from_source(backend_ctx, (grid_src + kernel_src).c_str(), opts);',
      ),
      OLD,
    ],
    [
      'a forwarding helper called with false',
      FORWARDING_HELPER +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = helper(backend_ctx, kernel_src.c_str(), opts, n, false);',
        ),
      OLD,
    ],
    [
      'a helper building with a literal false',
      `static cl_kernel gbuild(ggml_backend_opencl_context * backend_ctx, const std::string & src, const char * name) {
    return build_program_from_source_cached_ex(backend_ctx, src.c_str(), opts, /*fatal=*/false, name, nullptr);
}
` +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    k = gbuild(backend_ctx, kernel_src, "k");',
        ),
      OLD,
    ],
    [
      'a non-fatal source that does not resolve',
      loader(
        '    p = build_program_from_source(backend_ctx, mystery.c_str(), opts, false);',
      ),
      OLD,
    ],
    [
      'a helper inside a namespace called with false',
      `namespace {\n${FORWARDING_HELPER}}\n` +
        loader(
          INC('kernel_src', 'foo.cl'),
          '    p = helper(backend_ctx, kernel_src.c_str(), opts, n, false);',
        ),
      OLD,
    ],
  ])('passes %s', (_name, cpp, allowlist) => {
    expect(problemsWith(cpp, allowlist)).toEqual([]);
  });

  it('reads a helper inside a namespace', () => {
    expect(
      problemsWith(
        `namespace {\n${FORWARDING_HELPER}}\n` +
          loader(
            INC('kernel_src', 'foo.cl'),
            '    p = helper(backend_ctx, kernel_src.c_str(), opts, n);',
          ),
        OLD,
      ),
    ).toEqual([
      'ops/x.cpp:10 builds foo.cl fatally and it is not on the allowlist',
    ]);
  });
});

const PRISTINE_CONV_3D_LOADER = `void ggml_cl_load_kernels_conv_3d(ggml_backend_opencl_context * backend_ctx) {
    cl_int err;
    const std::string & compile_opts = backend_ctx->kernel_compile_opts;
#ifdef GGML_OPENCL_EMBED_KERNELS
    const std::string kernel_src_f32 {
        #include "conv3d.cl.h"
    };
    const std::string kernel_src_f16_f32 {
        #include "conv3d_f16_f32.cl.h"
    };
#else
    const std::string kernel_src_f32 = read_file("conv3d.cl");
    const std::string kernel_src_f16_f32 = read_file("conv3d_f16_f32.cl");
#endif
    cl_program prog_f32 = build_program_from_source(backend_ctx, kernel_src_f32.c_str(), compile_opts);
    cl_program prog_f16_f32 = build_program_from_source(backend_ctx, kernel_src_f16_f32.c_str(), compile_opts);

    CL_CHECK((backend_ctx->conv_3d.kernel_conv_3d_f32 = clCreateKernel(prog_f32, "kernel_conv_3d", &err), err));
    CL_CHECK((backend_ctx->conv_3d.kernel_conv_3d_f16_f32 = clCreateKernel(prog_f16_f32, "kernel_conv_3d", &err), err));
    CL_CHECK(clReleaseProgram(prog_f32));
    CL_CHECK(clReleaseProgram(prog_f16_f32));
    GGML_LOG_CONT(".");
}
`;
const GUARDED_CONV_3D_LOADER = PRISTINE_CONV_3D_LOADER.replace(
  /compile_opts\);\n\n[\s\S]*?clReleaseProgram\(prog_f16_f32\)\);\n/,
  `compile_opts, /*fatal=*/false, "conv3d");

    if (prog_f32 != nullptr) {
        CL_CHECK((backend_ctx->conv_3d.kernel_conv_3d_f32 = clCreateKernel(prog_f32, "kernel_conv_3d", &err), err));
        CL_CHECK(clReleaseProgram(prog_f32));
    }
    if (prog_f16_f32 != nullptr) {
        CL_CHECK((backend_ctx->conv_3d.kernel_conv_3d_f16_f32 = clCreateKernel(prog_f16_f32, "kernel_conv_3d", &err), err));
        CL_CHECK(clReleaseProgram(prog_f16_f32));
    }
`,
);

describe('conv3dNullGuardProblems', () => {
  it('passes kernel creation and release inside each null check', () => {
    expect(conv3dNullGuardProblems(GUARDED_CONV_3D_LOADER)).toEqual([]);
  });

  it('flags the unguarded loader of llama.rn 0.13.1', () => {
    expect(conv3dNullGuardProblems(PRISTINE_CONV_3D_LOADER)).toEqual([
      'clCreateKernel(prog_f32) runs outside if (prog_f32 != nullptr)',
      'clReleaseProgram(prog_f32) runs outside if (prog_f32 != nullptr)',
      'clCreateKernel(prog_f16_f32) runs outside if (prog_f16_f32 != nullptr)',
      'clReleaseProgram(prog_f16_f32) runs outside if (prog_f16_f32 != nullptr)',
    ]);
  });

  it('flags one null check removed', () => {
    const oneRemoved = GUARDED_CONV_3D_LOADER.replace(
      / {4}if \(prog_f16_f32 != nullptr\) \{\n([\s\S]*?)\n {4}\}\n/,
      '$1\n',
    );
    expect(conv3dNullGuardProblems(oneRemoved)).toEqual([
      'clCreateKernel(prog_f16_f32) runs outside if (prog_f16_f32 != nullptr)',
      'clReleaseProgram(prog_f16_f32) runs outside if (prog_f16_f32 != nullptr)',
    ]);
  });

  it('flags kernel creation under the other program check', () => {
    const swapped = GUARDED_CONV_3D_LOADER.replace(
      'if (prog_f16_f32 != nullptr)',
      'if (prog_f32 != nullptr)',
    );
    expect(conv3dNullGuardProblems(swapped)).toEqual([
      'clCreateKernel(prog_f16_f32) runs outside if (prog_f16_f32 != nullptr)',
      'clReleaseProgram(prog_f16_f32) runs outside if (prog_f16_f32 != nullptr)',
    ]);
  });

  it('flags a loader that no longer creates a kernel', () => {
    expect(
      conv3dNullGuardProblems(
        GUARDED_CONV_3D_LOADER.replace(
          /clCreateKernel\(prog_f32/,
          'f(prog_f32',
        ),
      ),
    ).toEqual(['no clCreateKernel on prog_f32']);
  });
});

const supportsOp = (
  conv3dCase: string,
) => `static bool ggml_opencl_supports_op(ggml_backend_dev_t dev, const struct ggml_tensor * op) {
    ggml_backend_opencl_context * backend_ctx = ggml_cl_init(dev);
    switch (op->op) {
        case GGML_OP_CONV_2D:
            return op->src[0]->type == GGML_TYPE_F16;
        case GGML_OP_CONV_3D:
${conv3dCase}
        case GGML_OP_SSM_CONV:
            return true;
        default:
            return false;
    }
}`;
const PRISTINE_CONV_3D_CASE = `            return (op->src[0]->type == GGML_TYPE_F32 || op->src[0]->type == GGML_TYPE_F16) &&
                   op->src[1]->type == GGML_TYPE_F32 && op->type == GGML_TYPE_F32;`;
const GUARDED_CONV_3D_CASE = `            return ((op->src[0]->type == GGML_TYPE_F32 && (!backend_ctx->kernels_loaded || backend_ctx->conv_3d.kernel_conv_3d_f32 != nullptr)) ||
                    (op->src[0]->type == GGML_TYPE_F16 && (!backend_ctx->kernels_loaded || backend_ctx->conv_3d.kernel_conv_3d_f16_f32 != nullptr))) &&
                   op->src[1]->type == GGML_TYPE_F32 && op->type == GGML_TYPE_F32;`;

describe('conv3dSupportsOpProblems', () => {
  it('passes a refusal on each missing kernel once kernels have loaded', () => {
    expect(conv3dSupportsOpProblems(supportsOp(GUARDED_CONV_3D_CASE))).toEqual(
      [],
    );
  });

  it('flags the unconditional answer of llama.rn 0.13.1', () => {
    expect(conv3dSupportsOpProblems(supportsOp(PRISTINE_CONV_3D_CASE))).toEqual(
      [
        'CONV_3D accepts F32 sources without checking kernels_loaded and kernel_conv_3d_f32',
        'CONV_3D accepts F16 sources without checking kernels_loaded and kernel_conv_3d_f16_f32',
      ],
    );
  });

  it.each([
    [
      'the F16 kernel check removed',
      GUARDED_CONV_3D_CASE.replace(
        ' && (!backend_ctx->kernels_loaded || backend_ctx->conv_3d.kernel_conv_3d_f16_f32 != nullptr)',
        '',
      ),
      'F16',
      'kernel_conv_3d_f16_f32',
    ],
    [
      'the F32 source paired with the F16 kernel',
      GUARDED_CONV_3D_CASE.replace(
        'conv_3d.kernel_conv_3d_f32 != nullptr',
        'conv_3d.kernel_conv_3d_f16_f32 != nullptr',
      ),
      'F32',
      'kernel_conv_3d_f32',
    ],
    [
      'the kernels_loaded escape dropped',
      GUARDED_CONV_3D_CASE.replace(
        '(!backend_ctx->kernels_loaded || backend_ctx->conv_3d.kernel_conv_3d_f32 != nullptr)',
        'backend_ctx->conv_3d.kernel_conv_3d_f32 != nullptr',
      ),
      'F32',
      'kernel_conv_3d_f32',
    ],
  ])('flags %s', (_name, conv3dCase, type, kernel) => {
    expect(conv3dSupportsOpProblems(supportsOp(conv3dCase))).toEqual([
      `CONV_3D accepts ${type} sources without checking kernels_loaded and ${kernel}`,
    ]);
  });

  it('reads only the supports_op switch', () => {
    const dispatchFirst = `static bool ggml_cl_compute_forward(ggml_backend_t backend, ggml_tensor * tensor) {\n    switch (tensor->op) {\n        case GGML_OP_CONV_3D:\n${GUARDED_CONV_3D_CASE}\n    }\n}\n${supportsOp(
      PRISTINE_CONV_3D_CASE,
    )}`;
    expect(conv3dSupportsOpProblems(dispatchFirst)).toHaveLength(2);
  });
});
