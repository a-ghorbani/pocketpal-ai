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
const INTEGER_DOT_GATE = 'backend_ctx->has_integer_dot';
const INTEGER_DOT_BUILTIN = /\bdot(?:_acc_sat)?_4x8packed_\w+\s*\(/;
const FUNCTION_HEAD =
  /^(?!(?:if|for|while|switch|else)\b)[\w:<>*&\s]+\b\w+\s*\([^()]*\)\s*(?:const\s*)?$/;

function stripComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === '//') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (two === '/*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (src[i] === '"' || src[i] === "'") {
      const quote = src[i];
      out += quote;
      i++;
      while (i < src.length && src[i] !== quote && src[i] !== '\n') {
        out += src[i] === '\\' ? '  ' : ' ';
        i += src[i] === '\\' ? 2 : 1;
      }
      if (i < src.length) {
        out += src[i];
        i++;
      }
    } else {
      out += src[i];
      i++;
    }
  }
  return out;
}

function topLevelSplit(expr: string, op: '&&' | '||'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === '(') {
      depth++;
    } else if (expr[i] === ')') {
      depth--;
    } else if (depth === 0 && expr.startsWith(op, i)) {
      parts.push(expr.slice(start, i).trim());
      start = i + op.length;
      i++;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function unwrap(expr: string): string {
  let e = expr.trim();
  while (e.startsWith('(') && e.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < e.length - 1; i++) {
      depth += e[i] === '(' ? 1 : e[i] === ')' ? -1 : 0;
      if (depth === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll) {
      break;
    }
    e = e.slice(1, -1).trim();
  }
  return e;
}

/**
 * Whether the program source calls an integer-dot builtin outside an
 * `#if`/`#ifdef` on `cl_khr_integer_dot_product` (or a macro defined only
 * under it, like flash-attention's FA_HAVE_INT_DOT).
 */
function usesIntegerDotUnguarded(clSource: string): boolean {
  const guardMacros = new Set(['cl_khr_integer_dot_product']);
  const frames: boolean[] = [];
  const requiresGuard = (expr: string) => {
    const e = unwrap(expr);
    if (topLevelSplit(e, '||').length > 1) {
      return false;
    }
    return topLevelSplit(e, '&&').some(part => {
      const m = unwrap(part).match(
        /^(?:defined\s*\(\s*(\w+)\s*\)|defined\s+(\w+)|(\w+))$/,
      );
      return !!m && guardMacros.has(m[1] ?? m[2] ?? m[3]);
    });
  };
  for (const raw of stripComments(clSource).split('\n')) {
    const line = raw.trim();
    const directive = line.match(/^#\s*(\w+)\s*(.*)$/);
    if (directive) {
      const [, name, rest] = directive;
      if (name === 'ifdef') {
        frames.push(guardMacros.has(rest.trim()));
        continue;
      }
      if (name === 'ifndef') {
        frames.push(false);
        continue;
      }
      if (name === 'if') {
        frames.push(requiresGuard(rest));
        continue;
      }
      if (name === 'elif' || name === 'else') {
        frames[frames.length - 1] = false;
        continue;
      }
      if (name === 'endif') {
        frames.pop();
        continue;
      }
      if (name === 'define' && frames.some(Boolean)) {
        guardMacros.add(rest.trim().split(/[\s(]/)[0]);
      }
    }
    if (INTEGER_DOT_BUILTIN.test(line) && !frames.some(Boolean)) {
      return true;
    }
  }
  return false;
}

interface Opener {
  head: string;
  bodyStart: number;
}

const LEADING_DIRECTIVES = /^(?:[ \t]*#.*(?:\n|$)|\s+)*/;

function openersAt(code: string, offset: number): Opener[] {
  const stack: Opener[] = [];
  let headStart = 0;
  for (let i = 0; i < offset; i++) {
    const c = code[i];
    if (c === '{') {
      stack.push({
        head: code
          .slice(headStart, i)
          .replace(LEADING_DIRECTIVES, '')
          .replace(/\s+/g, ' ')
          .trim(),
        bodyStart: i + 1,
      });
      headStart = i + 1;
    } else if (c === '}') {
      stack.pop();
      headStart = i + 1;
    } else if (c === ';') {
      headStart = i + 1;
    }
  }
  return stack;
}

function bodyOf(code: string, bodyStart: number): string {
  let depth = 1;
  for (let i = bodyStart; i < code.length; i++) {
    depth += code[i] === '{' ? 1 : code[i] === '}' ? -1 : 0;
    if (depth === 0) {
      return code.slice(bodyStart, i);
    }
  }
  return code.slice(bodyStart);
}

function isGateCondition(cond: string): boolean {
  const e = unwrap(cond);
  return (
    topLevelSplit(e, '||').length === 1 &&
    topLevelSplit(e, '&&').some(part => unwrap(part) === INTEGER_DOT_GATE)
  );
}

const NEGATED_GATE = /^!\s*backend_ctx\s*->\s*has_integer_dot$/;

function closingParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    depth += src[i] === '(' ? 1 : src[i] === ')' ? -1 : 0;
    if (depth === 0) {
      return i;
    }
  }
  return -1;
}

interface IfReturn {
  condition: string;
  value: string;
  start: number;
  end: number;
}

/**
 * Each whole statement `if (C) return …;` (braces optional) at the top level
 * of a function body: not nested in a block, not the tail of an `else`, a
 * loop or another `if`, not after a preprocessor line, and not inside an
 * `#if`/`#ifdef`/`#ifndef` block.
 */
function topLevelIfReturns(body: string): IfReturn[] {
  const found: IfReturn[] = [];
  let depth = 0;
  let conditionalDepth = 0;
  for (let i = 0; i < body.length; i++) {
    const directive =
      i === 0 || body[i - 1] === '\n'
        ? body.slice(i).match(/^[ \t]*#\s*(\w*)[^\n]*/)
        : null;
    if (directive) {
      if (/^if(?:n?def)?$/.test(directive[1])) {
        conditionalDepth++;
      } else if (directive[1] === 'endif') {
        conditionalDepth--;
      }
      i += directive[0].length - 1;
      continue;
    }
    if (body[i] === '{') {
      depth++;
      continue;
    }
    if (body[i] === '}') {
      depth--;
      continue;
    }
    const head = /if\s*\(/y;
    head.lastIndex = i;
    if (depth !== 0 || conditionalDepth !== 0 || !head.test(body)) {
      continue;
    }
    const before = body.slice(0, i).trimEnd();
    if (before !== '' && !/[;}]$/.test(before)) {
      continue;
    }
    const open = head.lastIndex - 1;
    const close = closingParen(body, open);
    const ret = /\s*(\{\s*)?return\b\s*([^;{}]*?)\s*;/y;
    ret.lastIndex = close + 1;
    const m = close === -1 ? null : ret.exec(body);
    if (!m) {
      continue;
    }
    let end = ret.lastIndex;
    if (m[1]) {
      const brace = /\s*\}/y;
      brace.lastIndex = end;
      if (!brace.test(body)) {
        continue;
      }
      end = brace.lastIndex;
    }
    found.push({
      condition: body.slice(open + 1, close),
      value: m[2],
      start: i,
      end,
    });
  }
  return found;
}

const LAMBDA_HEAD =
  /(?:^|[=(,]|\breturn)\s*\[[^[\]]*\]\s*(?:\([^()]*\))?\s*(?:mutable\s*)?(?:->\s*[\w:<>*&\s]+)?$/;

function blankLambdaBodies(body: string): string {
  const out = body.split('');
  let headStart = 0;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (c === '{') {
      const head = out.slice(headStart, i).join('').replace(/\s+/g, ' ').trim();
      if (LAMBDA_HEAD.test(head)) {
        const end = bodyOf(body, i + 1).length + i + 1;
        for (let j = i + 1; j < end; j++) {
          out[j] = out[j] === '\n' ? '\n' : ' ';
        }
        i = end - 1;
      }
      headStart = i + 1;
    } else if (c === '}' || c === ';') {
      headStart = i + 1;
    }
  }
  return out.join('');
}

/**
 * Whether static bool `name` says no without integer dot: among its top-level
 * statements, lambda bodies ignored, an `if (C) return false;` with
 * `!backend_ctx->has_integer_dot` as one `||` operand of C comes before any
 * return of something other than `false`.
 */
function predicateRequiresGate(code: string, name: string): boolean {
  const def = new RegExp(`\\bstatic\\s+bool\\s+${name}\\s*\\([^)]*\\)\\s*\\{`);
  const m = def.exec(code);
  if (!m) {
    return false;
  }
  const body = blankLambdaBodies(bodyOf(code, m.index + m[0].length));
  const refusal = topLevelIfReturns(body).find(
    r =>
      r.value === 'false' &&
      topLevelSplit(unwrap(r.condition), '||').some(part =>
        NEGATED_GATE.test(unwrap(part)),
      ),
  );
  if (!refusal) {
    return false;
  }
  const other = [...body.matchAll(/\breturn\b\s*([^;]*);/g)].find(
    r => r[1].trim() !== 'false',
  );
  return other === undefined || refusal.start < (other.index ?? 0);
}

function negatedPredicateCall(operand: string): string | null {
  const m = operand.match(/^!\s*(\w+)\s*\(/);
  if (!m) {
    return null;
  }
  const open = m[0].length - 1;
  if (closingParen(operand, open) !== operand.length - 1) {
    return null;
  }
  const args = operand.slice(open + 1, -1);
  let depth = 0;
  let firstArgEnd = args.length;
  for (let i = 0; i < args.length; i++) {
    depth += args[i] === '(' ? 1 : args[i] === ')' ? -1 : 0;
    if (depth === 0 && args[i] === ',') {
      firstArgEnd = i;
      break;
    }
  }
  return args.slice(0, firstArgEnd).trim() === 'backend_ctx' ? m[1] : null;
}

/**
 * Whether the function returns before `offset` without integer dot: a
 * top-level `if (C) return;` or `if (C) return false;` ends before it, with
 * `!backend_ctx->has_integer_dot` or `!P(backend_ctx, …)` as one `||` operand
 * of C, where P is a predicate that requires integer dot.
 */
function returnsUnlessIntegerDot(
  code: string,
  fn: Opener,
  offset: number,
): boolean {
  return topLevelIfReturns(bodyOf(code, fn.bodyStart)).some(
    r =>
      fn.bodyStart + r.end <= offset &&
      (r.value === '' || r.value === 'false') &&
      topLevelSplit(unwrap(r.condition), '||').some(part => {
        const p = unwrap(part);
        if (NEGATED_GATE.test(p)) {
          return true;
        }
        const predicate = negatedPredicateCall(p);
        return predicate !== null && predicateRequiresGate(code, predicate);
      }),
  );
}

type Sources = Record<string, string>;

function includeSites(src: string, program: string): number[] {
  return [
    ...src.matchAll(
      new RegExp(`#include\\s+"${program.replace('.', '\\.')}\\.h"`, 'g'),
    ),
  ].map(match => match.index ?? 0);
}

function isOwnDeclaration(code: string, offset: number): boolean {
  const start =
    Math.max(
      code.lastIndexOf(';', offset),
      code.lastIndexOf('{', offset),
      code.lastIndexOf('}', offset),
    ) + 1;
  const prefix = code.slice(start, offset).replace(LEADING_DIRECTIVES, '');
  return (
    /^static\b[\w:<>*&\s]*$/.test(prefix) &&
    /^\w+\s*\(/.test(code.slice(offset))
  );
}

/**
 * Whether the code at `offset` runs only when the device has integer dot: it
 * sits in a block gated on it, in a function that returns early without it,
 * or in a static function whose every use, in any source, is such a site.
 */
function siteIsGated(
  codes: Sources,
  file: string,
  offset: number,
  visiting: Set<string>,
): boolean {
  const code = codes[file];
  const openers = openersAt(code, offset);
  const gatedBlock = openers.some(o => {
    const m = o.head.match(/^(?:else\s+)?if\s*\(([\s\S]*)\)$/);
    return !!m && isGateCondition(m[1]);
  });
  if (gatedBlock) {
    return true;
  }
  const fn = openers.find(o => FUNCTION_HEAD.test(o.head));
  if (!fn) {
    return false;
  }
  if (returnsUnlessIntegerDot(code, fn, offset)) {
    return true;
  }
  const name = fn.head.match(/^static\b[\s\S]*?\b(\w+)\s*\([^()]*\)/)?.[1];
  if (!name || visiting.has(name)) {
    return false;
  }
  const uses = Object.entries(codes).flatMap(([useFile, useCode]) =>
    [...useCode.matchAll(new RegExp(`\\b${name}\\b`, 'g'))]
      .map(m => ({file: useFile, offset: m.index ?? 0}))
      .filter(
        u =>
          openersAt(useCode, u.offset).length > 0 ||
          !isOwnDeclaration(useCode, u.offset),
      ),
  );
  const nextVisiting = new Set(visiting).add(name);
  return (
    uses.length > 0 &&
    uses.every(
      u =>
        /^\w+\s*\(/.test(codes[u.file].slice(u.offset)) &&
        siteIsGated(codes, u.file, u.offset, nextVisiting),
    )
  );
}

/**
 * Programs with a load site, in any OpenCL host source, that can run on a
 * device without cl_khr_integer_dot_product. A failed build there is fatal
 * (`exit(1)`).
 */
function ungatedIntegerDotLoads(
  sources: Sources,
  programs: string[],
): string[] {
  const codes = Object.fromEntries(
    Object.entries(sources).map(([file, src]) => [file, stripComments(src)]),
  );
  return programs.filter(program =>
    Object.entries(sources).some(([file, src]) =>
      includeSites(src, program).some(
        site => !siteIsGated(codes, file, site, new Set()),
      ),
    ),
  );
}

function loadSiteCount(sources: Sources, program: string): number {
  return Object.values(sources).reduce(
    (n, src) => n + src.split(`#include "${program}.h"`).length - 1,
    0,
  );
}

function hostSources(dir: string): Sources {
  return Object.fromEntries(
    fs
      .readdirSync(dir, {recursive: true, encoding: 'utf-8'})
      .filter(rel => /\.(?:cpp|h)$/.test(rel))
      .filter(rel => rel.split(path.sep)[0] !== 'kernels')
      .sort()
      .map(rel => [rel, fs.readFileSync(path.join(dir, rel), 'utf-8')]),
  );
}

const kernelsDir = path.join(OPENCL_DIR, 'kernels');
const installedPrograms = fs
  .readdirSync(kernelsDir)
  .filter(name => name.endsWith('.cl'))
  .filter(name =>
    usesIntegerDotUnguarded(
      fs.readFileSync(path.join(kernelsDir, name), 'utf-8'),
    ),
  )
  .sort();
const installedSources = hostSources(OPENCL_DIR);

describe('the parse itself', () => {
  it('finds integer-dot programs in the installed llama.rn', () => {
    expect(installedPrograms).toContain('gemm_noshuffle_q2_k_q8_1_dp4a.cl');
  });

  it('reads the split host sources, not only ggml-opencl.cpp', () => {
    expect(Object.keys(installedSources)).toEqual(
      expect.arrayContaining([
        'ggml-opencl.cpp',
        path.join('ops', 'mul_mat_adreno.cpp'),
      ]),
    );
  });

  it('finds a load site for every integer-dot program', () => {
    expect(
      installedPrograms.filter(p => loadSiteCount(installedSources, p) === 0),
    ).toEqual([]);
  });

  it('balances the braces of every host source', () => {
    expect(
      Object.entries(installedSources)
        .filter(([, src]) => {
          const code = stripComments(src);
          return openersAt(code, code.length).length > 0;
        })
        .map(([file]) => file),
    ).toEqual([]);
  });

  it('treats an #ifdef-guarded builtin call as guarded', () => {
    expect(installedPrograms).not.toContain('flash_attn_f32_q4_0.cl');
    expect(installedPrograms).not.toContain('flash_attn_f32_q8_0.cl');
  });
});

describe('installed llama.rn ggml-opencl', () => {
  it('loads every integer-dot program only when the device has integer dot', () => {
    expect(ungatedIntegerDotLoads(installedSources, installedPrograms)).toEqual(
      [],
    );
  });
});

const DOT_CALL = 'r = dot_acc_sat_4x8packed_ss_int(a, b, r);';

describe('usesIntegerDotUnguarded', () => {
  it.each([
    ['a bare call', DOT_CALL],
    [
      'a call after a pragma-only #ifdef',
      `#ifdef cl_khr_integer_dot_product\n#pragma OPENCL EXTENSION cl_khr_integer_dot_product : enable\n#endif\n${DOT_CALL}`,
    ],
    [
      'a call in the #else branch',
      `#ifdef cl_khr_integer_dot_product\nr = 0;\n#else\n${DOT_CALL}\n#endif`,
    ],
    [
      'a call under an #if with ||',
      `#if defined(cl_khr_integer_dot_product) || defined(FOO)\n${DOT_CALL}\n#endif`,
    ],
    [
      'a call under #ifndef',
      `#ifndef cl_khr_integer_dot_product\n${DOT_CALL}\n#endif`,
    ],
    ['the unsigned builtin', 'r = dot_acc_sat_4x8packed_uu_uint(a, b, r);'],
  ])('flags %s', (_name, src) => {
    expect(usesIntegerDotUnguarded(src)).toBe(true);
  });

  it.each([
    ['no builtin', 'r = a * b;'],
    ['a builtin named only in a comment', `// ${DOT_CALL}\n/* ${DOT_CALL} */`],
    [
      'a call under #ifdef',
      `#ifdef cl_khr_integer_dot_product\n${DOT_CALL}\n#endif`,
    ],
    [
      'a call under #if defined(...) && ...',
      `#if defined(cl_khr_integer_dot_product) && defined(FOO)\n${DOT_CALL}\n#endif`,
    ],
    [
      'a call under a macro defined only with integer dot',
      `#ifdef cl_khr_integer_dot_product\n#define HAVE_DOT 1\n#endif\n#ifdef HAVE_DOT\n${DOT_CALL}\n#else\nr = 0;\n#endif`,
    ],
  ])('passes %s', (_name, src) => {
    expect(usesIntegerDotUnguarded(src)).toBe(false);
  });
});

const load = (program: string, opener: string) => `
static void load_cl_kernels(ggml_backend_opencl_context *backend_ctx) {
    // ${program}
    ${opener}
#ifdef GGML_OPENCL_EMBED_KERNELS
        const std::string kernel_src {
            #include "${program}.h"
        };
#else
        const std::string kernel_src = read_file("${program}");
#endif
        GGML_LOG_CONT(".");
    }
}
`;

describe('ungatedIntegerDotLoads', () => {
  const P = 'gemm_x_dp4a.cl';

  it.each([
    ['a bare block', load(P, '{')],
    [
      'a block gated on something else',
      load(P, 'if (backend_ctx->has_subgroup_shuffle) {'),
    ],
    [
      'a block gated with ||',
      load(P, 'if (backend_ctx->has_integer_dot || force) {'),
    ],
    [
      'a block gated with && then ||',
      load(P, 'if (backend_ctx->has_integer_dot && fast || force) {'),
    ],
    [
      'a block whose gate exists only under a preprocessor conditional',
      load(
        P,
        '#ifdef GGML_OPENCL_REQUIRE_DOT\n    if (backend_ctx->has_integer_dot)\n#endif\n    {',
      ),
    ],
    [
      'a function whose first statement is a load, before a gated early return',
      `static void load_x(ggml_backend_opencl_context * backend_ctx) {
    if (backend_ctx->gpu_family == GPU_FAMILY::ADRENO) {
        const std::string kernel_src {
            #include "${P}.h"
        };
    }
    if (backend_ctx->x || !backend_ctx->has_integer_dot) {
        return;
    }
}`,
    ],
    [
      'a block gated on the negation',
      load(P, 'if (!backend_ctx->has_integer_dot) {'),
    ],
    [
      'a function whose early return does not require integer dot',
      `static void load_x(ggml_backend_opencl_context * backend_ctx) {
    if (backend_ctx->gpu_family != GPU_FAMILY::ADRENO) {
        return;
    }
    {
        const std::string kernel_src {
            #include "${P}.h"
        };
    }
}`,
    ],
    [
      'a predicate that can say yes before checking integer dot',
      `static bool x_enabled(const ggml_backend_opencl_context * backend_ctx) {
    if (getenv("X")) {
        return true;
    }
    if (!backend_ctx->has_integer_dot) {
        return false;
    }
    return true;
}
static void load_x(ggml_backend_opencl_context * backend_ctx) {
    if (!x_enabled(backend_ctx)) {
        return;
    }
    {
        const std::string kernel_src {
            #include "${P}.h"
        };
    }
}`,
    ],
  ])('flags %s', (_name, cpp) => {
    expect(ungatedIntegerDotLoads({'a.cpp': cpp}, [P])).toEqual([P]);
  });

  it.each([
    [
      'a block gated on has_integer_dot',
      load(P, 'if (backend_ctx->has_integer_dot) {'),
    ],
    [
      'a gated block after a long line comment',
      `// ${'x'.repeat(400)}\n${load(P, 'if (backend_ctx->has_integer_dot) {')}`,
    ],
    [
      'a gated block right after a preprocessor line',
      load(
        P,
        'const std::string grid = read_file("grid.cl");\n#endif\n    if (backend_ctx->has_integer_dot) {',
      ),
    ],
    [
      'a block gated on has_integer_dot && more',
      load(
        P,
        'if (backend_ctx->has_integer_dot && backend_ctx->gpu_family == GPU_FAMILY::ADRENO) {',
      ),
    ],
    [
      'a bare block nested in a gated block',
      load(P, 'if (backend_ctx->has_integer_dot) {\n    {').replace(
        /\n}\n$/,
        '\n}\n}\n',
      ),
    ],
    [
      'a function that returns early through a predicate requiring integer dot',
      `static bool x_enabled(const ggml_backend_opencl_context * backend_ctx) {
    static const char * const env = getenv("X");
    if (env && *env && atoi(env) == 0) {
        return false;
    }
    if (!backend_ctx->has_integer_dot) {
        return false;
    }
    return true;
}
static void load_x(ggml_backend_opencl_context * backend_ctx) {
    if (backend_ctx->gpu_family != GPU_FAMILY::ADRENO || !x_enabled(backend_ctx)) {
        return;
    }
    {
        const std::string kernel_src {
            #include "${P}.h"
        };
    }
}`,
    ],
  ])('passes %s', (_name, cpp) => {
    expect(ungatedIntegerDotLoads({'a.cpp': cpp}, [P])).toEqual([]);
  });

  it('names only the ungated program among gated siblings', () => {
    const cpp =
      load('a_dp4a.cl', 'if (backend_ctx->has_integer_dot) {') +
      load('b_dp4a.cl', '{');
    expect(
      ungatedIntegerDotLoads({'a.cpp': cpp}, ['a_dp4a.cl', 'b_dp4a.cl']),
    ).toEqual(['b_dp4a.cl']);
  });
});

describe('ungatedIntegerDotLoads, static loaders', () => {
  const P = 'gemm_x_dp4a.cl';
  const loader = (name: string) => `
static void ${name}(ggml_backend_opencl_context * backend_ctx) {
    const std::string kernel_src {
        #include "${P}.h"
    };
}
`;
  const caller = (opener: string, call: string) => `
static void load_all(ggml_backend_opencl_context * backend_ctx) {
    ${opener}
        ${call}
    }
}
`;
  const gatedLoad = caller(
    'if (backend_ctx->has_integer_dot) {',
    'load_x(backend_ctx);',
  );

  it.each([
    [
      'a static loader called from a bare block',
      {'a.cpp': loader('load_x') + caller('{', 'load_x(backend_ctx);')},
    ],
    [
      'a static loader called once gated and once not',
      {
        'a.cpp':
          loader('load_x') + gatedLoad + caller('{', 'load_x(backend_ctx);'),
      },
    ],
    [
      'a static loader also taken by address',
      {
        'a.cpp':
          loader('load_x') +
          gatedLoad +
          caller('{', 'auto f = load_x; f(backend_ctx);'),
      },
    ],
    [
      'a static loader also called through a file-scope pointer',
      {
        'a.cpp':
          loader('load_x') +
          'static void (* const p)(ggml_backend_opencl_context *) = load_x;\n' +
          gatedLoad +
          caller('{', 'p(backend_ctx);'),
      },
    ],
    [
      'a static loader with a forward declaration, also called ungated',
      {
        'a.cpp':
          'static void load_x(ggml_backend_opencl_context * backend_ctx);\n' +
          gatedLoad +
          caller('{', 'load_x(backend_ctx);') +
          loader('load_x'),
      },
    ],
    ['a static loader nothing calls', {'a.cpp': loader('load_x')}],
    [
      'a non-static loader called only from a gated block',
      {'a.cpp': loader('load_x').replace('static void', 'void') + gatedLoad},
    ],
    [
      'a static loader reached through an ungated static loader',
      {
        'a.cpp':
          loader('load_x') +
          'static void load_y(ggml_backend_opencl_context * backend_ctx) {\n    load_x(backend_ctx);\n}\n' +
          caller('{', 'load_y(backend_ctx);'),
      },
    ],
  ])('flags %s', (_name, sources) => {
    expect(ungatedIntegerDotLoads(sources, [P])).toEqual([P]);
  });

  it.each([
    [
      'a static loader called only from a gated block',
      {'a.cpp': loader('load_x') + gatedLoad},
    ],
    [
      'a static loader called from a function that returns early through a predicate',
      {
        'a.cpp': `${loader('load_x')}
static bool x_enabled(const ggml_backend_opencl_context * backend_ctx) {
    if (!backend_ctx->has_integer_dot) {
        return false;
    }
    return true;
}
static void load_all(ggml_backend_opencl_context * backend_ctx) {
    if (backend_ctx->gpu_family != GPU_FAMILY::ADRENO || !x_enabled(backend_ctx)) {
        return;
    }
    {
        if (use_bin) {
            load_x(backend_ctx);
        }
    }
}
`,
      },
    ],
    [
      'a static loader with a forward declaration, called only gated',
      {
        'a.cpp':
          '#ifdef GGML_OPENCL_USE_ADRENO_KERNELS\nstatic void load_x(ggml_backend_opencl_context * backend_ctx);\n#endif\n' +
          gatedLoad +
          loader('load_x'),
      },
    ],
    [
      'a static loader reached through a static loader called only gated',
      {
        'a.cpp':
          loader('load_x') +
          'static void load_y(ggml_backend_opencl_context * backend_ctx) {\n    load_x(backend_ctx);\n}\n' +
          caller('if (backend_ctx->has_integer_dot) {', 'load_y(backend_ctx);'),
      },
    ],
    [
      'a static loader whose name appears only in a comment elsewhere',
      {
        'a.cpp':
          loader('load_x') +
          gatedLoad +
          caller('{', '// load_x(backend_ctx);\n        GGML_LOG_CONT(".");'),
      },
    ],
  ])('passes %s', (_name, sources) => {
    expect(ungatedIntegerDotLoads(sources, [P])).toEqual([]);
  });
});

describe('ungatedIntegerDotLoads, early return after other statements', () => {
  const P = 'gemm_x_dp4a.cl';
  const GATED_REFUSAL =
    '!enabled || backend_ctx->gmem_size == 0 || !backend_ctx->has_integer_dot';
  const ENABLED_FROM_ENV = `static const bool enabled = [] {
        const char * e = getenv("X");
        return e != nullptr && atoi(e) != 0;
    }();`;
  const LOAD_BLOCK = `{
        const std::string kernel_src {
            #include "${P}.h"
        };
    }`;
  const shape = ({
    preamble = ENABLED_FROM_ENV,
    refusal = `if (${GATED_REFUSAL}) {\n        return false;\n    }`,
    beforeCheck = '',
    check = 'if (!x_supports(backend_ctx, dst)) {\n        return false;\n    }',
  } = {}) => `
static bool x_supports(const ggml_backend_opencl_context * backend_ctx, const ggml_tensor * dst) {
    ${preamble}
    ${refusal}
    return dst->type == GGML_TYPE_F32;
}
static cl_kernel x_get_kernel(ggml_backend_opencl_context * backend_ctx, int dk) {
    const auto it = backend_ctx->kernels.find(dk);
    if (it != backend_ctx->kernels.end()) {
        return it->second;
    }
    const std::string kernel_src {
        #include "${P}.h"
    };
    return backend_ctx->kernels[dk] = x_build(backend_ctx, kernel_src);
}
bool x_run(ggml_backend_t backend, const ggml_tensor * q, ggml_tensor * dst) {
    auto * backend_ctx = (ggml_backend_opencl_context *) backend->context;
    ${beforeCheck}
    ${check}
    cl_kernel k = q->ne[0] <= 512 ? x_get_kernel(backend_ctx, q->ne[0]) : nullptr;
    return k != nullptr;
}
`;

  it.each([
    [
      'a refusal that leaves out integer dot',
      shape({
        refusal: 'if (!enabled || backend_ctx->gmem_size == 0) return false;',
      }),
    ],
    [
      'a refusal whose || is turned into &&',
      shape({
        refusal: `if (${GATED_REFUSAL.replace(/\|\|/g, '&&')}) return false;`,
      }),
    ],
    [
      'a load planted before the early return',
      shape({beforeCheck: LOAD_BLOCK}),
    ],
    [
      'a predicate that returns a value before its refusal',
      shape({
        preamble:
          'if (dst->ne[0] == 0) {\n        return dst->type == GGML_TYPE_F16;\n    }',
      }),
    ],
    [
      'a predicate whose refusal is nested in a block',
      shape({
        refusal: `if (dst->ne[0] != 0) {\n        log_skip();\n        if (${GATED_REFUSAL}) return false;\n    }`,
      }),
    ],
    [
      'an early return nested in a conditional block',
      shape({
        check:
          'if (q->ne[0] != 0) {\n        log_skip();\n        if (!x_supports(backend_ctx, dst)) return false;\n    }',
      }),
    ],
    [
      'an early return inside an #ifdef block',
      shape({
        check:
          '#ifdef GGML_OPENCL_REQUIRE_DOT\n    log_skip();\n    if (!x_supports(backend_ctx, dst)) return false;\n#endif',
      }),
    ],
    [
      'a predicate whose refusal sits inside an #if block',
      shape({
        refusal: `#if GGML_OPENCL_REQUIRE_DOT\n    log_skip();\n    if (${GATED_REFUSAL}) return false;\n#endif`,
      }),
    ],
    [
      'an early return that is the tail of an else',
      shape({
        check:
          'if (q->ne[0] == 0) {\n        log_skip();\n    } else if (!x_supports(backend_ctx, dst)) {\n        return false;\n    }',
      }),
    ],
    [
      'an early return inside a loop',
      shape({
        check:
          'for (int i = 0; i < 1; i++)\n        if (!x_supports(backend_ctx, dst)) return false;',
      }),
    ],
    [
      'an early return that needs integer dot only together with another test',
      shape({
        check:
          'if (!x_supports(backend_ctx, dst) && force) {\n        return false;\n    }',
      }),
    ],
    [
      'a predicate asked about another context',
      shape({
        check:
          'if (!x_supports(other_ctx, dst)) {\n        return false;\n    }',
      }),
    ],
  ])('flags %s', (_name, cpp) => {
    expect(ungatedIntegerDotLoads({'a.cpp': cpp}, [P])).toEqual([P]);
  });

  it.each([
    [
      'a load after a non-void early return through a predicate refusing in one || chain',
      shape(),
    ],
    [
      'a refusal without braces',
      shape({refusal: `if (${GATED_REFUSAL}) return false;`}),
    ],
    [
      'a load after a later void early return on integer dot itself',
      `static void load_x(ggml_backend_opencl_context * backend_ctx) {
    const bool adreno = backend_ctx->gpu_family == GPU_FAMILY::ADRENO;
    if (!adreno || !backend_ctx->has_integer_dot) {
        return;
    }
    ${LOAD_BLOCK}
}`,
    ],
  ])('passes %s', (_name, cpp) => {
    expect(ungatedIntegerDotLoads({'a.cpp': cpp}, [P])).toEqual([]);
  });
});
