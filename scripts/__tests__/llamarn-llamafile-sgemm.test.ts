import * as fs from 'fs';
import * as path from 'path';

const LLAMA_RN = path.join(__dirname, '..', '..', 'node_modules', 'llama.rn');
const read = (...parts: string[]) =>
  fs.readFileSync(path.join(LLAMA_RN, ...parts), 'utf-8');

const stripHashComments = (text: string) => text.replace(/#.*$/gm, '');
const stripCComments = (text: string) =>
  text.replace(/\\\r?\n/g, ' ').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

const androidMain = ['android', 'src', 'main'];
const variantCMake = stripHashComments(
  read(...androidMain, 'rnllama', 'CMakeLists.txt'),
);
const jniCMake = stripHashComments(read(...androidMain, 'CMakeLists.txt'));
const ggmlCpu = stripCComments(
  read('vendor', 'llama.cpp', 'ggml', 'src', 'ggml-cpu', 'ggml-cpu.c'),
);

type Dialect = {open: RegExp; other: RegExp; close: RegExp};
const CMAKE: Dialect = {
  open: /^\s*if\s*\((.*)\)\s*$/,
  other: /^\s*else(?:if)?\s*\((.*)\)\s*$/,
  close: /^\s*endif\s*\(/,
};
const PREPROCESSOR: Dialect = {
  open: /^\s*#\s*(if.*)$/,
  other: /^\s*#\s*(el.*)$/,
  close: /^\s*#\s*endif\b/,
};

/** Each line matching `wanted`, with the conditions of the branches around it. */
function conditionsAround(text: string, wanted: RegExp, dialect: Dialect) {
  const stack: string[] = [];
  const found: {line: string; conditions: string[]}[] = [];
  for (const line of text.split('\n')) {
    const open = line.match(dialect.open);
    const other = line.match(dialect.other);
    if (open) {
      stack.push(squash(open[1]));
    } else if (other) {
      stack.push(`${stack.pop()} else ${squash(other[1])}`);
    } else if (dialect.close.test(line)) {
      stack.pop();
    } else if (wanted.test(line)) {
      found.push({line: squash(line), conditions: [...stack]});
    }
  }
  return found;
}

const ARM_ONLY = ['${arch} STREQUAL "arm"'];

describe('llamafile sgemm in the installed llama.rn', () => {
  it('CMakeLists.txt compiles sgemm.cpp into the arm variants only', () => {
    expect(conditionsAround(variantCMake, /sgemm\.cpp/, CMAKE)).toEqual([
      {
        line: 'target_sources(${variant_objects} PRIVATE ${RNLLAMA_GGML_CPU_ARCH_DIR}/../llamafile/sgemm.cpp)',
        conditions: ARM_ONLY,
      },
    ]);
  });

  it('CMakeLists.txt defines GGML_USE_LLAMAFILE for the arm variants only', () => {
    expect(
      conditionsAround(variantCMake, /-DGGML_USE_LLAMAFILE/, CMAKE),
    ).toEqual([
      {
        line: 'target_compile_options(${variant_objects} PRIVATE -DGGML_USE_LLAMAFILE)',
        conditions: ARM_ONLY,
      },
    ]);
  });

  it('CMakeLists.txt lists GGML_USE_LLAMAFILE in RNLLAMA_VARIANT_MACROS', () => {
    const macros = variantCMake.match(
      /set\(RNLLAMA_VARIANT_MACROS\s+([^)]*)\)/,
    );
    expect(macros?.[1].trim().split(/\s+/)).toContain('GGML_USE_LLAMAFILE');
  });

  it('CMakeLists.txt builds every arm64 variant as arm, without fp16', () => {
    const variants = [
      ...variantCMake.matchAll(
        /build_rnllama_library\("(\w+)" "(\w+)" "([^"]*)"\)/g,
      ),
    ].map(([, name, arch, flags]) => ({name, arch, flags}));
    const arm64 = variants.filter(({name}) => name.startsWith('rnllama_v8'));

    expect(arm64.length).toBeGreaterThanOrEqual(5);
    expect(arm64.filter(({arch}) => arch !== 'arm')).toEqual([]);
    expect(
      variants.filter(
        ({name, arch}) => arch === 'arm' && !name.startsWith('rnllama_v8'),
      ),
    ).toEqual([]);

    const marches = `${variantCMake}\n${jniCMake}`.match(/-march=[^\s")]+/g);
    expect(marches?.length).toBeGreaterThanOrEqual(arm64.length);
    expect(marches?.filter(march => march.includes('fp16'))).toEqual([]);
  });

  it('ggml-cpu.c turns GGML_USE_LLAMAFILE off on SVE builds only', () => {
    expect(
      conditionsAround(
        ggmlCpu,
        /^\s*#\s*(?:undef|define)\s+GGML_USE_LLAMAFILE\b/,
        PREPROCESSOR,
      ),
    ).toEqual([
      {
        line: '#undef GGML_USE_LLAMAFILE',
        conditions: ['if defined(__ARM_FEATURE_SVE)'],
      },
    ]);
  });

  it('ggml-cpu.c compiles both sgemm calls whenever GGML_USE_LLAMAFILE is set', () => {
    expect(
      conditionsAround(ggmlCpu, /\bllamafile_sgemm\s*\(/, PREPROCESSOR).map(
        ({conditions}) => conditions,
      ),
    ).toEqual([['if GGML_USE_LLAMAFILE'], ['if GGML_USE_LLAMAFILE']]);
  });

  it('ggml-cpu.c picks sgemm only for one large slice of F16 weights', () => {
    const rules = [...ggmlCpu.matchAll(/\buse_sgemm\s*=([^;]*);/g)].map(
      ([, rule]) => squash(rule).split(' && '),
    );
    expect(rules).toEqual([
      [
        '!params->use_ref',
        'src0->type == GGML_TYPE_F16',
        'ne12*ne13 == 1',
        'ne00*ne01*ne11 >= 500000000',
      ],
    ]);
  });

  it('ggml-cpu.c applies that rule at both sgemm calls', () => {
    const blockConditions = ggmlCpu
      .split(/\bllamafile_sgemm\s*\(/)
      .slice(0, -1)
      .map(before => {
        const ifs = [...before.matchAll(/\bif \(([^{;]*)\) \{/g)];
        return squash(ifs[ifs.length - 1]?.[1] ?? '').split(' && ');
      });
    expect(blockConditions).toEqual([
      ['use_sgemm', 'src1_cont'],
      ['use_sgemm', 'src1->type != vec_dot_type'],
    ]);
  });

  it('nothing but ggml-cpu.c calls llamafile_sgemm', () => {
    const roots = [path.join('vendor', 'llama.cpp', 'ggml', 'src'), 'cpp'];
    const users = roots.flatMap(root =>
      fs
        .readdirSync(path.join(LLAMA_RN, root), {recursive: true})
        .map(file => path.join(root, String(file)))
        .filter(file => /\.(c|cc|cpp|h|hpp|inc|m|mm)$/.test(file))
        .filter(file => /\bllamafile_sgemm\b/.test(stripCComments(read(file)))),
    );
    const cpu = path.join(roots[0], 'ggml-cpu');
    expect(users.sort()).toEqual([
      path.join(cpu, 'ggml-cpu.c'),
      path.join(cpu, 'llamafile', 'sgemm.cpp'),
      path.join(cpu, 'llamafile', 'sgemm.h'),
    ]);
  });
});
