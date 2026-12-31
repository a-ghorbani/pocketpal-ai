import * as fs from 'fs';
import * as path from 'path';

const APP_ROOT = path.join(__dirname, '..', '..');
const MAIN_APPLICATION = path.join(
  APP_ROOT,
  'android/app/src/main/java/com/pocketpalai/MainApplication.kt',
);
const OPENCL_DIR = path.join(
  APP_ROOT,
  'node_modules',
  'llama.rn',
  'vendor',
  'llama.cpp',
  'ggml',
  'src',
  'ggml-opencl',
);

const APP_LINE = 'Os.setenv("GGML_OPENCL_PIN_DRIVER_CORES", "0", true)';
const ANY_APP_SET = /\bOs\.setenv\(\s*"GGML_OPENCL_PIN_DRIVER_CORES"[^)]*\)/g;
const ON_CREATE = /\boverride\s+fun\s+onCreate\s*\(\s*\)\s*\{/;
const SOLOADER_INIT = /\bSoLoader\.init\s*\(/;

const SETTER =
  /\b(?:sched_setaffinity|pthread_setaffinity_np)\s*\(|\bsyscall\s*\(\s*(?:__NR_|SYS_)sched_setaffinity\b/g;
const PIN_ENABLED = /\bbool\s+ggml_cl_pin_cores_enabled\s*\(\s*\)\s*\{/g;
const PIN_CURRENT = /\bbool\s+ggml_cl_pin_current\s*\([^)]*\)\s*\{/g;
const PIN_SELF = /\bstruct\s+ggml_cl_pin_self\s*\{/g;
const PIN_SCOPE = /\bggml_cl_pin_self\s+\w+\s*;/g;
const DESTRUCTOR = /~\s*ggml_cl_pin_self\s*\(\s*\)\s*\{/;
const IF_PINNED = /\bif\s*\(\s*pinned\s*\)\s*\{/;
const PINNED_WRITE = /\bpinned\s*=(?!=)/g;
const ENV_READ =
  /\bconst\s+char\s*\*\s*(\w+)\s*=\s*getenv\(\s*"GGML_OPENCL_PIN_DRIVER_CORES"\s*\)\s*;/;
const ENV_GATE = /^\s*!\s*ggml_cl_pin_cores_enabled\s*\(\s*\)\s*\|\|/;
const SAVE =
  /\bsched_getaffinity\s*\(\s*0\s*,\s*sizeof\s*\(\s*prev\s*\)\s*,\s*&\s*prev\s*\)/;
const RETURN_FALSE_BLOCK = /^\s*\{\s*return\s+false\s*;\s*\}/;

const TOKEN =
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

function blankComments(src: string): string {
  return src.replace(TOKEN, token =>
    token[0] === '/' ? token.replace(/[^\n]/g, ' ') : token,
  );
}

function lineAt(code: string, at: number): number {
  return code.slice(0, at).split('\n').length;
}

function closing(code: string, open: number): number {
  const opener = code[open];
  const closer = opener === '(' ? ')' : '}';
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    depth += code[i] === opener ? 1 : code[i] === closer ? -1 : 0;
    if (depth === 0) {
      return i;
    }
  }
  return code.length;
}

type Branch = 'linux' | 'stub' | 'other';

/** Which side of an `#ifdef __linux__` each offset of `code` sits on. */
function linuxBranches(code: string): (at: number) => Branch {
  const stack: {linux: boolean; inElse: boolean}[] = [];
  const starts: {at: number; branch: Branch}[] = [];
  let at = 0;
  for (const line of code.split('\n')) {
    const directive = /^\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b(.*)$/.exec(
      line,
    );
    if (directive) {
      const [, kind, rest] = directive;
      if (kind.startsWith('if')) {
        stack.push({
          linux:
            (kind === 'ifdef' && rest.trim() === '__linux__') ||
            (kind === 'if' &&
              /^defined\s*\(?\s*__linux__\s*\)?$/.test(rest.trim())),
          inElse: false,
        });
      } else if (kind === 'endif') {
        stack.pop();
      } else if (stack.length > 0) {
        stack[stack.length - 1].inElse = true;
      }
    }
    const branch: Branch = stack.some(s => s.linux && !s.inElse)
      ? 'linux'
      : stack.some(s => s.linux)
        ? 'stub'
        : 'other';
    starts.push({at, branch});
    at += line.length + 1;
  }
  return offset =>
    starts.reduce<Branch>(
      (found, s) => (s.at <= offset ? s.branch : found),
      'other',
    );
}

interface Body {
  file: string;
  open: number;
  close: number;
}

function definitions(
  code: Record<string, string>,
  head: RegExp,
  branch?: Branch,
): Body[] {
  return Object.entries(code).flatMap(([file, src]) => {
    const branchAt = linuxBranches(src);
    return [...src.matchAll(head)]
      .filter(m => !branch || branchAt(m.index ?? 0) === branch)
      .map(m => {
        const open = (m.index ?? 0) + m[0].length - 1;
        return {file, open, close: closing(src, open)};
      });
  });
}

function inside(body: Body | undefined, file: string, at: number): boolean {
  return !!body && body.file === file && at > body.open && at < body.close;
}

/**
 * Why `GGML_OPENCL_PIN_DRIVER_CORES=0` might no longer keep ggml-opencl off
 * the calling thread's affinity. The value only works while every affinity
 * write in the backend sits behind the env check in `ggml_cl_pin_current`, or
 * behind `if (pinned)` in the `__linux__` `~ggml_cl_pin_self`, and while the
 * saved mask still comes from `sched_getaffinity`.
 */
function pinGateProblems(sources: Record<string, string>): string[] {
  const code = Object.fromEntries(
    Object.entries(sources).map(([file, src]) => [file, blankComments(src)]),
  );
  const problems: string[] = [];
  const single = (name: string, head: RegExp, branch?: Branch) => {
    const found = definitions(code, head, branch);
    if (found.length !== 1) {
      problems.push(`${name}: ${found.length} definitions, expected 1`);
    }
    return found.length === 1 ? found[0] : undefined;
  };
  const bodyOf = (b: Body) => code[b.file].slice(b.open + 1, b.close);

  const enabled = single('ggml_cl_pin_cores_enabled', PIN_ENABLED);
  if (enabled) {
    const body = bodyOf(enabled);
    const read = ENV_READ.exec(body);
    const v = read?.[1];
    if (!v) {
      problems.push(
        'ggml_cl_pin_cores_enabled does not read getenv("GGML_OPENCL_PIN_DRIVER_CORES")',
      );
    } else if (
      !new RegExp(
        `\\breturn\\s*!\\s*${v}\\s*\\|\\|\\s*atoi\\s*\\(\\s*${v}\\s*\\)\\s*!=\\s*0\\s*;`,
      ).test(body)
    ) {
      problems.push(
        `ggml_cl_pin_cores_enabled does not return !${v} || atoi(${v}) != 0`,
      );
    }
  }

  const current = single('ggml_cl_pin_current', PIN_CURRENT);
  let gated: Body | undefined;
  if (current) {
    const src = code[current.file];
    const firstIf = /\bif\s*\(/.exec(bodyOf(current));
    const condOpen = firstIf
      ? current.open + 1 + firstIf.index + firstIf[0].length - 1
      : -1;
    const condClose = condOpen < 0 ? -1 : closing(src, condOpen);
    const condition = condOpen < 0 ? '' : src.slice(condOpen + 1, condClose);
    const then = condOpen < 0 ? '' : src.slice(condClose + 1, current.close);
    if (!ENV_GATE.test(condition) || !RETURN_FALSE_BLOCK.test(then)) {
      problems.push(
        'ggml_cl_pin_current does not start with if (!ggml_cl_pin_cores_enabled() || ...) { return false; }',
      );
    } else {
      gated = {
        file: current.file,
        open: closing(src, src.indexOf('{', condClose)),
        close: current.close,
      };
    }
    if (!SAVE.test(condition)) {
      problems.push(
        'ggml_cl_pin_current does not save the mask with sched_getaffinity(0, sizeof(prev), &prev) in its first if',
      );
    }
  }

  const self = single('__linux__ ggml_cl_pin_self', PIN_SELF, 'linux');
  let restore: Body | undefined;
  if (self) {
    const src = code[self.file];
    const struct = bodyOf(self);
    const dtor = DESTRUCTOR.exec(struct);
    const dtorOpen = dtor
      ? self.open + 1 + dtor.index + dtor[0].length - 1
      : -1;
    const ifPinned =
      dtorOpen < 0
        ? null
        : IF_PINNED.exec(src.slice(dtorOpen, closing(src, dtorOpen)));
    if (!ifPinned) {
      problems.push('~ggml_cl_pin_self does not restore under if (pinned)');
    } else {
      const open = dtorOpen + ifPinned.index + ifPinned[0].length - 1;
      restore = {file: self.file, open, close: closing(src, open)};
    }
    [...struct.matchAll(PINNED_WRITE)]
      .filter(
        m =>
          !/^\s*(?:false\b|ggml_cl_pin_current\s*\()/.test(
            struct.slice((m.index ?? 0) + m[0].length),
          ),
      )
      .forEach(m =>
        problems.push(
          `pinned set from something other than ggml_cl_pin_current at ${
            self.file
          }:${lineAt(src, self.open + 1 + (m.index ?? 0))}`,
        ),
      );
  }

  const setters = Object.entries(code).flatMap(([file, src]) =>
    [...src.matchAll(SETTER)].map(m => ({file, src, at: m.index ?? 0})),
  );
  if (setters.length === 0) {
    problems.push('no affinity setter found');
  }
  setters
    .filter(s => !inside(gated, s.file, s.at) && !inside(restore, s.file, s.at))
    .forEach(s =>
      problems.push(
        `affinity set outside the env-gated pin at ${s.file}:${lineAt(
          s.src,
          s.at,
        )}`,
      ),
    );

  const scopes = Object.values(code).flatMap(src => [
    ...src.matchAll(PIN_SCOPE),
  ]).length;
  if (scopes < 2) {
    problems.push(`${scopes} ggml_cl_pin_self scopes found, expected both`);
  }
  return problems;
}

/** Why the app line might not reach the vendored env check in time. */
function appLineProblems(kotlin: string): string[] {
  const code = blankComments(kotlin);
  const sets = [...code.matchAll(ANY_APP_SET)];
  if (sets.length !== 1) {
    return [
      `${sets.length} GGML_OPENCL_PIN_DRIVER_CORES setenv lines, expected 1`,
    ];
  }
  const [set] = sets;
  const at = set.index ?? 0;
  const problems: string[] = [];
  if (set[0].replace(/\s+/g, ' ') !== APP_LINE) {
    problems.push(`${set[0]} is not ${APP_LINE}`);
  }
  const head = ON_CREATE.exec(code);
  const open = head ? head.index + head[0].length - 1 : -1;
  const close = open < 0 ? -1 : closing(code, open);
  if (at < open || at > close) {
    problems.push(`${APP_LINE} is not in onCreate`);
    return problems;
  }
  const init = code.slice(open, close).search(SOLOADER_INIT);
  if (init < 0 || open + init < at) {
    problems.push(`${APP_LINE} is not before SoLoader.init in onCreate`);
  }
  return problems;
}

function hostSources(dir: string): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(dir, {recursive: true, encoding: 'utf-8'})
      .filter(rel => /\.(?:c|cc|cpp|h|hpp)$/.test(rel))
      .filter(rel => rel.split(path.sep)[0] !== 'kernels')
      .sort()
      .map(rel => [rel, fs.readFileSync(path.join(dir, rel), 'utf-8')]),
  );
}

describe('OpenCL driver-core pinning', () => {
  it('is turned off in MainApplication.onCreate before SoLoader.init', () => {
    expect(appLineProblems(fs.readFileSync(MAIN_APPLICATION, 'utf-8'))).toEqual(
      [],
    );
  });

  it('reads the split host sources of the installed ggml-opencl', () => {
    expect(Object.keys(hostSources(OPENCL_DIR))).toEqual(
      expect.arrayContaining(['ggml-opencl.cpp', path.join('ops', 'abs.cpp')]),
    );
  });

  it('has only env-gated affinity writes in the installed ggml-opencl', () => {
    expect(pinGateProblems(hostSources(OPENCL_DIR))).toEqual([]);
  });
});

const KOTLIN = `class MainApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    Os.setenv("GGML_HEXAGON_HOSTBUF", "0", true)
    ${APP_LINE}
    SoLoader.init(this, OpenSourceMergedSoMapping)
  }
}`;

describe('appLineProblems', () => {
  it('passes the line before SoLoader.init', () => {
    expect(appLineProblems(KOTLIN)).toEqual([]);
  });

  it.each([
    ['the line removed', KOTLIN.replace(APP_LINE, '')],
    ['the line commented out', KOTLIN.replace(APP_LINE, `// ${APP_LINE}`)],
    [
      'the value "1"',
      KOTLIN.replace('"0", true)\n    So', '"1", true)\n    So'),
    ],
    [
      'no overwrite',
      KOTLIN.replace(APP_LINE, APP_LINE.replace('true', 'false')),
    ],
    [
      'the line after SoLoader.init',
      KOTLIN.replace(`    ${APP_LINE}\n`, '').replace(
        'Mapping)\n',
        `Mapping)\n    ${APP_LINE}\n`,
      ),
    ],
    [
      'the line outside onCreate',
      KOTLIN.replace(`    ${APP_LINE}\n`, '').replace(
        'class MainApplication : Application() {\n',
        `class MainApplication : Application() {\n  init { ${APP_LINE} }\n`,
      ),
    ],
    ['a second line', KOTLIN.replace(APP_LINE, `${APP_LINE}\n    ${APP_LINE}`)],
  ])('flags %s', (_name, kotlin) => {
    expect(kotlin).not.toEqual(KOTLIN);
    expect(appLineProblems(kotlin)).not.toEqual([]);
  });
});

const PIN_BLOCK = `#ifdef __linux__
static bool ggml_cl_fast_cores(cpu_set_t * set) {
    return false;
}

static bool ggml_cl_pin_cores_enabled() {
    static const bool enabled = [] {
        const char * env = getenv("GGML_OPENCL_PIN_DRIVER_CORES");
        return !env || atoi(env) != 0;
    }();
    return enabled;
}

static bool ggml_cl_pin_current(cpu_set_t * prev_out) {
    cpu_set_t fast;
    cpu_set_t prev;
    if (!ggml_cl_pin_cores_enabled() || !ggml_cl_fast_cores(&fast) ||
        sched_getaffinity(0, sizeof(prev), &prev) != 0) {
        return false;
    }

    cpu_set_t target;
    if (sched_setaffinity(0, sizeof(target), &target) != 0) {
        return false;
    }

    *prev_out = prev;
    return true;
}

// Restore the caller's affinity before other backends run.
struct ggml_cl_pin_self {
    cpu_set_t prev;
    bool      pinned = false;

    ggml_cl_pin_self() { pinned = ggml_cl_pin_current(&prev); }

    ~ggml_cl_pin_self() {
        if (pinned) {
            sched_setaffinity(0, sizeof(prev), &prev);
        }
    }
};

#else

struct ggml_cl_pin_self {
    ggml_cl_pin_self() {}
};

#endif // __linux__

static void probe() {
    {
        ggml_cl_pin_self pin;
    }
}

static int graph_compute() {
    ggml_cl_pin_self pin;
    return 0;
}
`;

const pinTree = (cpp: string, extra: Record<string, string> = {}) =>
  pinGateProblems({'ggml-opencl.cpp': cpp, 'ops/x.cpp': '', ...extra});

describe('pinGateProblems', () => {
  it('passes the upstream pin block', () => {
    expect(pinTree(PIN_BLOCK)).toEqual([]);
  });

  const mutated = (from: string, to: string) => {
    const cpp = PIN_BLOCK.replace(from, to);
    expect(cpp).not.toEqual(PIN_BLOCK);
    return pinTree(cpp);
  };

  it('flags a sched_setaffinity in another function, naming file:line', () => {
    expect(
      mutated(
        'static int graph_compute() {\n',
        'static int graph_compute() {\n    sched_setaffinity(0, 0, nullptr);\n',
      ),
    ).toEqual([
      `affinity set outside the env-gated pin at ggml-opencl.cpp:${
        PIN_BLOCK.split('\n').indexOf('static int graph_compute() {') + 2
      }`,
    ]);
  });

  it.each([
    ['SYS_sched_setaffinity', 'syscall(SYS_sched_setaffinity, 0, 0, nullptr);'],
    [
      '__NR_sched_setaffinity',
      'syscall( __NR_sched_setaffinity, 0, 0, nullptr);',
    ],
    ['pthread_setaffinity_np', 'pthread_setaffinity_np(t, 0, nullptr);'],
  ])('flags %s in another source', (_name, line) => {
    expect(
      pinTree(PIN_BLOCK, {'ops/x.cpp': `void f() {\n    ${line}\n}`}),
    ).toEqual(['affinity set outside the env-gated pin at ops/x.cpp:2']);
  });

  it('passes a setter in a comment', () => {
    expect(
      pinTree(PIN_BLOCK, {
        'ops/x.cpp':
          '// sched_setaffinity(0, 0, nullptr);\n/* syscall(SYS_sched_setaffinity) */',
      }),
    ).toEqual([]);
  });

  it('flags a setter before the env check', () => {
    expect(
      mutated(
        '    cpu_set_t prev;\n    if',
        '    cpu_set_t prev;\n    sched_setaffinity(0, 0, nullptr);\n    if',
      ),
    ).toEqual([expect.stringMatching(/^affinity set outside/)]);
  });

  it('flags the env clause removed', () => {
    expect(mutated('!ggml_cl_pin_cores_enabled() || ', '')).toEqual([
      expect.stringMatching(
        /does not start with if \(!ggml_cl_pin_cores_enabled/,
      ),
      expect.stringMatching(/^affinity set outside/),
    ]);
  });

  it('flags the env name changed', () => {
    expect(
      mutated('"GGML_OPENCL_PIN_DRIVER_CORES"', '"GGML_OPENCL_PIN_CORES"'),
    ).toEqual([expect.stringMatching(/does not read getenv/)]);
  });

  it('flags an inverted env value', () => {
    expect(mutated('atoi(env) != 0', 'atoi(env) == 0')).toEqual([
      expect.stringMatching(/does not return !env \|\| atoi\(env\) != 0/),
    ]);
  });

  it('flags the save read from /proc/thread-self/status', () => {
    expect(
      mutated(
        'sched_getaffinity(0, sizeof(prev), &prev) != 0',
        '!ggml_cl_read_allowed("/proc/thread-self/status", &prev)',
      ),
    ).toEqual([expect.stringMatching(/does not save the mask/)]);
  });

  it('flags a restore outside if (pinned)', () => {
    expect(
      mutated(
        '        if (pinned) {\n            sched_setaffinity(0, sizeof(prev), &prev);\n        }',
        '        sched_setaffinity(0, sizeof(prev), &prev);',
      ),
    ).toEqual([
      '~ggml_cl_pin_self does not restore under if (pinned)',
      expect.stringMatching(/^affinity set outside/),
    ]);
  });

  it('flags pinned set without ggml_cl_pin_current', () => {
    expect(
      mutated(
        'pinned = ggml_cl_pin_current(&prev);',
        'ggml_cl_pin_current(&prev); pinned = true;',
      ),
    ).toEqual([expect.stringMatching(/^pinned set from something other/)]);
  });

  it('passes an edited #else stub', () => {
    expect(
      mutated(
        'struct ggml_cl_pin_self {\n    ggml_cl_pin_self() {}\n};',
        'struct ggml_cl_pin_self {\n    bool pinned = true;\n    ggml_cl_pin_self() {}\n    ~ggml_cl_pin_self() {}\n};',
      ),
    ).toEqual([]);
  });

  it('reads the __linux__ ggml_cl_pin_self, not the #else stub', () => {
    expect(mutated('#ifdef __linux__', '#ifdef _WIN32')).toEqual([
      '__linux__ ggml_cl_pin_self: 0 definitions, expected 1',
      expect.stringMatching(/^affinity set outside/),
    ]);
  });

  it('flags a tree with no pin', () => {
    expect(pinTree('')).toEqual([
      'ggml_cl_pin_cores_enabled: 0 definitions, expected 1',
      'ggml_cl_pin_current: 0 definitions, expected 1',
      '__linux__ ggml_cl_pin_self: 0 definitions, expected 1',
      'no affinity setter found',
      '0 ggml_cl_pin_self scopes found, expected both',
    ]);
  });

  it('flags one scope dropped', () => {
    expect(
      mutated('    ggml_cl_pin_self pin;\n    return 0;', '    return 0;'),
    ).toEqual(['1 ggml_cl_pin_self scopes found, expected both']);
  });
});
