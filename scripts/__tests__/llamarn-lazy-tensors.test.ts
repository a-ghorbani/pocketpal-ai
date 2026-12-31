import * as fs from 'fs';
import * as path from 'path';

import {LAZY_TENSORS, LOAD_LAZY_MODE} from '../../src/utils/lazyTensors';

const APP_ROOT = path.join(__dirname, '..', '..');
const LLAMA_RN = path.join(APP_ROOT, 'node_modules', 'llama.rn');
const LLAMA_CPP_SRC = path.join(LLAMA_RN, 'vendor', 'llama.cpp', 'src');

/** Sites outside the model sources that define or forward the flag. */
const FLAG_PLUMBING: Record<string, RegExp> = {
  'llama-model-loader.h': /^\s*static const int TENSOR_READ_LAZY\s*=/,
  'llama-model-loader.cpp': /^\s*if \(flags & TENSOR_READ_LAZY\)/,
  'llama-model.h': /^\s*const int TENSOR_READ_LAZY;/,
  'llama-model.cpp':
    /^\s*TENSOR_READ_LAZY\s*\(llama_model_loader::TENSOR_READ_LAZY\)/,
};

interface VendorTree {
  /** Every `.cpp` and `.h` under `vendor/llama.cpp/src`, by relative path. */
  sources: Record<string, string>;
  modelsHeader: string;
  llamaModel: string;
  llamaArch: string;
}

interface LazyScan {
  pairs: string[];
  errors: string[];
}

function readVendorTree(): VendorTree {
  const sources: Record<string, string> = {};
  const entries = fs.readdirSync(LLAMA_CPP_SRC, {recursive: true});
  for (const entry of entries.map(String)) {
    if (/\.(cpp|h)$/.test(entry)) {
      sources[entry.split(path.sep).join('/')] = fs.readFileSync(
        path.join(LLAMA_CPP_SRC, entry),
        'utf-8',
      );
    }
  }
  return {
    sources,
    modelsHeader: sources['models/models.h'],
    llamaModel: sources['llama-model.cpp'],
    llamaArch: sources['llama-arch.cpp'],
  };
}

/** Blanks comments and string contents, keeping offsets and line breaks. */
function codeOnly(source: string): string {
  return source.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g,
    token => token.replace(/[^\n]/g, ' '),
  );
}

/** The call whose argument list holds `offset`, if no statement or block boundary comes first. */
function enclosingCall(
  code: string,
  offset: number,
): {callee: string; args: number} | undefined {
  let depth = 0;
  for (let i = offset - 1; i >= 0; i--) {
    const char = code[i];
    if (char === ')' || char === '}') {
      depth++;
    } else if (char === '(' || char === '{') {
      if (depth > 0) {
        depth--;
      } else if (char === '{') {
        return undefined;
      } else {
        const callee = /(\w+)\s*$/.exec(code.slice(0, i));
        return callee ? {callee: callee[1], args: i + 1} : undefined;
      }
    } else if (char === ';' && depth === 0) {
      return undefined;
    }
  }
  return undefined;
}

function nameTable(source: string, prefix: string): Map<string, string> {
  const re = new RegExp(`\\{\\s*${prefix}(\\w+),\\s*"([^"]+)"\\s*\\}`, 'g');
  const table = new Map<string, string>();
  for (const [, id, name] of source.matchAll(re)) {
    if (!table.has(id)) {
      table.set(id, name);
    }
  }
  return table;
}

/** Factory `case` groups (fallthrough included) by the class they return. */
function archIdsByClass(llamaModel: string): Map<string, string[]> {
  const byClass = new Map<string, string[]>();
  let pending: string[] = [];
  for (const line of llamaModel.split('\n')) {
    const caseLabel = /^\s*case\s+LLM_ARCH_(\w+)\s*:\s*$/.exec(line);
    if (caseLabel) {
      pending.push(caseLabel[1]);
      continue;
    }
    const factory = /^\s*return new llama_model_(\w+)\s*\(/.exec(line);
    if (factory && pending.length > 0) {
      byClass.set(factory[1], [...(byClass.get(factory[1]) ?? []), ...pending]);
    }
    if (line.trim() !== '') {
      pending = [];
    }
  }
  return byClass;
}

function enclosingClass(source: string, offset: number): string | undefined {
  const before = source.slice(0, offset).split('\n');
  for (let i = before.length - 1; i >= 0; i--) {
    const definition = /^\S.*\bllama_model_(\w+)::\w+\s*\(/.exec(before[i]);
    if (definition) {
      return definition[1];
    }
  }
  return undefined;
}

function topLevelSubclasses(modelsHeader: string, base: string): string[] {
  const subclasses: string[] = [];
  const re = /^struct\s+llama_model_(\w+)(?:\s+final)?\s*:\s*([^{]+)\{/gm;
  for (const [, name, bases] of modelsHeader.matchAll(re)) {
    const baseNames = bases
      .split(',')
      .map(spec => spec.replace(/\b(public|protected|private|virtual)\b/g, ''))
      .map(spec => spec.trim().replace(/^::/, ''));
    if (baseNames.includes(`llama_model_${base}`)) {
      subclasses.push(name);
    }
  }
  return subclasses;
}

function bracedBody(code: string, open: number): string {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    depth += code[i] === '{' ? 1 : code[i] === '}' ? -1 : 0;
    if (depth === 0) {
      return code.slice(open + 1, i);
    }
  }
  return code.slice(open + 1);
}

/**
 * Whether `subclass` runs its base's tensor loader: it does not override
 * `load_arch_tensors`, or its override calls
 * `llama_model_<base>::load_arch_tensors(`. Undefined when the override is
 * declared but its body is not found.
 */
function runsBaseTensorLoader(
  tree: VendorTree,
  subclass: string,
  base: string,
): boolean | undefined {
  const header = codeOnly(tree.modelsHeader);
  const struct = new RegExp(
    `^struct\\s+llama_model_${subclass}(?:\\s+final)?\\s*:[^{]*\\{`,
    'm',
  ).exec(header);
  if (!struct) {
    return undefined;
  }
  const structBody = bracedBody(header, struct.index + struct[0].length - 1);
  if (!/\bload_arch_tensors\s*\(/.test(structBody)) {
    return true;
  }
  const definitions: string[] = [];
  const inline = /\bload_arch_tensors\s*\([^)]*\)[^;{]*\{/.exec(structBody);
  if (inline) {
    definitions.push(
      bracedBody(structBody, inline.index + inline[0].length - 1),
    );
  }
  const outOfLine = new RegExp(
    `\\bllama_model_${subclass}::load_arch_tensors\\s*\\([^)]*\\)[^;{]*\\{`,
    'g',
  );
  for (const source of Object.values(tree.sources)) {
    const code = codeOnly(source);
    for (const m of code.matchAll(outOfLine)) {
      definitions.push(bracedBody(code, (m.index ?? 0) + m[0].length - 1));
    }
  }
  if (definitions.length === 0) {
    return undefined;
  }
  const baseCall = new RegExp(
    `\\bllama_model_${base}::load_arch_tensors\\s*\\(`,
  );
  return definitions.every(body => baseCall.test(body));
}

function scanLazyPairs(tree: VendorTree): LazyScan {
  const tensorNames = nameTable(tree.llamaArch, 'LLM_TENSOR_');
  const archNames = nameTable(tree.llamaArch, 'LLM_ARCH_');
  const archIds = archIdsByClass(tree.llamaModel);
  const pairs = new Set<string>();
  const errors: string[] = [];

  for (const [file, source] of Object.entries(tree.sources)) {
    const code = codeOnly(source);
    for (const marker of code.matchAll(/\bTENSOR_READ_LAZY\b/g)) {
      const lineNumber = source.slice(0, marker.index).split('\n').length;
      const at = `${file}:${lineNumber}`;
      if (FLAG_PLUMBING[file]?.test(source.split('\n')[lineNumber - 1])) {
        continue;
      }
      const call = enclosingCall(code, marker.index);
      if (call?.callee !== 'create_tensor') {
        errors.push(`${at}: marker is not an argument of create_tensor(...)`);
        continue;
      }
      const tensor = /^\s*tn\(\s*LLM_TENSOR_(\w+)\s*,\s*"(\w+)"\s*\)/.exec(
        source.slice(call.args, marker.index),
      );
      const className = enclosingClass(source, marker.index);
      if (!tensor || !tensorNames.has(tensor[1])) {
        errors.push(`${at}: lazy tensor name not resolved`);
        continue;
      }
      if (!className) {
        errors.push(`${at}: enclosing llama_model_<x> class not resolved`);
        continue;
      }
      const tensorName = `${tensorNames.get(tensor[1])}.${tensor[2]}`;
      const addPairs = (owner: string, visited: Set<string>) => {
        const ids = archIds.get(owner) ?? [];
        if (ids.length === 0) {
          errors.push(`${at}: llama_model_${owner} has no factory case`);
          return;
        }
        for (const id of ids) {
          const arch = archNames.get(id);
          if (!arch) {
            errors.push(`${at}: LLM_ARCH_${id} has no architecture string`);
            continue;
          }
          pairs.add(`${arch}: ${tensorName}`);
        }
        for (const subclass of topLevelSubclasses(tree.modelsHeader, owner)) {
          if (visited.has(subclass)) {
            continue;
          }
          const runsBase = runsBaseTensorLoader(tree, subclass, owner);
          if (runsBase !== true) {
            errors.push(
              runsBase === undefined
                ? `${at}: llama_model_${subclass} derives from llama_model_${owner}; its load_arch_tensors body was not found`
                : `${at}: llama_model_${subclass} derives from llama_model_${owner}; its load_arch_tensors does not call llama_model_${owner}::load_arch_tensors`,
            );
            continue;
          }
          addPairs(subclass, new Set(visited).add(subclass));
        }
      };
      addPairs(className, new Set([className]));
    }
  }
  return {pairs: [...pairs].sort(), errors};
}

function tablePairs(): string[] {
  return Object.entries(LAZY_TENSORS)
    .flatMap(([arch, names]) => names.map(name => `${arch}: ${name}`))
    .sort();
}

function parsesLazyMode(jsiParams: string): boolean {
  return (
    /getPropertyAsString\(\s*params\s*,\s*"lazy_mode"\s*\)/.test(jsiParams) &&
    /\bcparams\.lazy_mode\s*=/.test(jsiParams)
  );
}

const vendorTree = readVendorTree();

describe('the installed llama.rn lazy tensors', () => {
  it('match LAZY_TENSORS', () => {
    const scan = scanLazyPairs(vendorTree);
    expect(scan.errors).toEqual([]);
    expect(scan.pairs).toEqual(tablePairs());
  });

  it('match LOAD_LAZY_MODE in the iOS Shortcut load', () => {
    const wrapper = fs.readFileSync(
      path.join(
        APP_ROOT,
        'ios',
        'PocketPal',
        'AppIntents',
        'LlamaContextWrapper.mm',
      ),
      'utf-8',
    );
    const assignments = [
      ...wrapper.matchAll(/\bcontextParams\.lazy_mode\s*=\s*\w+\s*;/g),
    ].map(([assignment]) => assignment);
    expect(assignments).toEqual([
      `contextParams.lazy_mode = LLAMA_LAZY_MODE_${LOAD_LAZY_MODE.toUpperCase()};`,
    ]);
  });

  it('reach native: JSIParams.cpp reads lazy_mode into cparams', () => {
    const jsiParams = fs.readFileSync(
      path.join(LLAMA_RN, 'cpp', 'jsi', 'JSIParams.cpp'),
      'utf-8',
    );
    expect(parsesLazyMode(jsiParams)).toBe(true);
  });
});

describe('the lazy tensor scan', () => {
  const withSource = (file: string, source: string): VendorTree => ({
    ...vendorTree,
    sources: {...vendorTree.sources, [file]: source},
  });

  it('fails when a marked tensor is unmarked', () => {
    const source = vendorTree.sources['models/gemma4.cpp'].replace(
      /,\s*TENSOR_READ_LAZY\)/,
      ', 0)',
    );
    const scan = scanLazyPairs(withSource('models/gemma4.cpp', source));
    expect(scan.pairs).not.toEqual(tablePairs());
    expect(scan.pairs).not.toContain('gemma4: per_layer_token_embd.weight');
  });

  it('fails when another architecture marks a tensor', () => {
    const source = vendorTree.sources['models/gemma3n.cpp'].replace(
      /(tn\(LLM_TENSOR_PER_LAYER_TOKEN_EMBD, "weight"\)[^;]*?), 0\)/,
      '$1, TENSOR_READ_LAZY)',
    );
    expect(source).not.toEqual(vendorTree.sources['models/gemma3n.cpp']);
    const scan = scanLazyPairs(withSource('models/gemma3n.cpp', source));
    expect(scan.pairs).toContain('gemma3n: per_layer_token_embd.weight');
    expect(scan.pairs).not.toEqual(tablePairs());
  });

  describe('a top-level model class derived from a marked class', () => {
    const withChild = (struct: string, extra: Record<string, string> = {}) => ({
      ...vendorTree,
      sources: {...vendorTree.sources, ...extra},
      modelsHeader: `${vendorTree.modelsHeader}\n${struct}\n`,
      llamaArch: vendorTree.llamaArch.replace(
        /\{\s*LLM_ARCH_GEMMA4,/,
        '{ LLM_ARCH_GEMMA4_CHILD, "gemma4child" },\n    $&',
      ),
      llamaModel: vendorTree.llamaModel.replace(
        /^(\s*)case LLM_ARCH_GEMMA4:$/m,
        '$1case LLM_ARCH_GEMMA4_CHILD:\n$1    return new llama_model_gemma4_child(params);\n$&',
      ),
    });
    const OVERRIDING =
      'struct llama_model_gemma4_child : public llama_model_gemma4 {\n    void load_arch_tensors(llama_model_loader & ml) override;\n};';
    const childLoader = (body: string) => ({
      'models/gemma4-child.cpp': `void llama_model_gemma4_child::load_arch_tensors(llama_model_loader & ml) {\n${body}\n}\n`,
    });

    it('inherits the marked pairs when it keeps the base tensor loader', () => {
      const scan = scanLazyPairs(
        withChild(
          'struct llama_model_gemma4_child : public llama_model_gemma4 {\n};',
        ),
      );
      expect(scan.errors).toEqual([]);
      expect(scan.pairs).toContain('gemma4child: per_layer_token_embd.weight');
      expect(scan.pairs).toContain('gemma4: per_layer_token_embd.weight');
    });

    it.each([
      [
        'a final subclass',
        'struct llama_model_gemma4_child final : public llama_model_gemma4 {\n};',
      ],
      [
        'a subclass naming its base with a leading ::',
        'struct llama_model_gemma4_child : public ::llama_model_gemma4 {\n};',
      ],
    ])('follows %s', (_name, struct) => {
      const scan = scanLazyPairs(withChild(struct));
      expect(scan.errors).toEqual([]);
      expect(scan.pairs).toContain('gemma4child: per_layer_token_embd.weight');
    });

    it('inherits the marked pairs when its loader calls the base loader', () => {
      const scan = scanLazyPairs(
        withChild(
          OVERRIDING,
          childLoader(
            '    llama_model_gemma4::load_arch_tensors(ml);\n    head.load_tensors(ml, *this);',
          ),
        ),
      );
      expect(scan.errors).toEqual([]);
      expect(scan.pairs).toContain('gemma4child: per_layer_token_embd.weight');
    });

    it('fails closed when its loader does not call the base loader', () => {
      const scan = scanLazyPairs(
        withChild(
          OVERRIDING,
          childLoader(
            '    // llama_model_gemma4::load_arch_tensors(ml);\n    head.load_tensors(ml, *this);',
          ),
        ),
      );
      expect(scan.errors).toEqual([
        expect.stringContaining(
          'llama_model_gemma4_child derives from llama_model_gemma4; its load_arch_tensors does not call llama_model_gemma4::load_arch_tensors',
        ),
      ]);
    });

    it('fails closed when its loader body is not found', () => {
      const scan = scanLazyPairs(withChild(OVERRIDING));
      expect(scan.errors).toEqual([
        expect.stringContaining(
          'llama_model_gemma4_child derives from llama_model_gemma4; its load_arch_tensors body was not found',
        ),
      ]);
    });

    it('fails closed when it has no factory case', () => {
      const scan = scanLazyPairs({
        ...vendorTree,
        modelsHeader: `${vendorTree.modelsHeader}\nstruct llama_model_gemma4_child : public llama_model_gemma4 {\n};\n`,
      });
      expect(scan.errors).toEqual([
        expect.stringContaining('llama_model_gemma4_child has no factory case'),
      ]);
    });
  });

  describe('on the installed clef2', () => {
    const file = 'models/clef2.cpp';

    it('inherits qwen4exp through its base loader call', () => {
      expect(vendorTree.sources[file]).toMatch(
        /llama_model_qwen4exp::load_arch_tensors\(ml\);/,
      );
      expect(scanLazyPairs(vendorTree).pairs).toContain(
        'clef2: per_layer_token_embd.weight',
      );
    });

    it('fails closed when the base loader call is removed', () => {
      const source = vendorTree.sources[file].replace(
        /^\s*llama_model_qwen4exp::load_arch_tensors\(ml\);$/m,
        '',
      );
      expect(source).not.toEqual(vendorTree.sources[file]);
      const scan = scanLazyPairs(withSource(file, source));
      expect(scan.errors).toEqual([
        expect.stringContaining(
          'llama_model_clef2 derives from llama_model_qwen4exp; its load_arch_tensors does not call',
        ),
      ]);
      expect(scan.pairs).not.toContain('clef2: per_layer_token_embd.weight');
    });
  });

  it('ignores a nested graph that derives from a marked class graph', () => {
    expect(vendorTree.modelsHeader).toMatch(
      /^\s+struct graph_dsv41 : public llama_model_deepseek41::graph/m,
    );
    expect(scanLazyPairs(vendorTree).errors).toEqual([]);
  });

  it('fails closed when a marked site has no factory case', () => {
    const scan = scanLazyPairs({
      ...vendorTree,
      llamaModel: vendorTree.llamaModel.replace(
        /return new llama_model_qwen4exp\(/,
        'return new llama_model_renamed(',
      ),
    });
    expect(scan.errors).toEqual([
      expect.stringContaining('llama_model_qwen4exp has no factory case'),
    ]);
  });

  it('fails closed when a marked tensor name is not a tn() literal', () => {
    const source = vendorTree.sources['models/deepseek41.cpp'].replace(
      /tn\(LLM_TENSOR_PER_LAYER_TOKEN_EMBD, "weight"\)(?=[^;]*TENSOR_READ_LAZY)/,
      'ple_name',
    );
    const scan = scanLazyPairs(withSource('models/deepseek41.cpp', source));
    expect(scan.errors).toEqual([
      expect.stringContaining('lazy tensor name not resolved'),
    ]);
  });

  it('fails closed when a marker is passed to a helper after a create_tensor call', () => {
    const file = 'models/gemma4.cpp';
    const source = vendorTree.sources[file].replace(
      /^.*TENSOR_READ_LAZY\);$/m,
      '$&\n        create_tensor_qkv(layer, il, n_embd, n_head, TENSOR_READ_LAZY);',
    );
    expect(source).not.toEqual(vendorTree.sources[file]);
    const scan = scanLazyPairs(withSource(file, source));
    expect(scan.errors).toEqual([
      expect.stringContaining(
        'marker is not an argument of create_tensor(...)',
      ),
    ]);
  });

  it('fails closed on a marked site outside src/models', () => {
    const file = 'llama-model.cpp';
    const source = vendorTree.sources[file].replace(
      /^ggml_tensor \* llama_model_base::create_tensor\(const LLM_TN_IMPL.*\{$/m,
      '$&\n    create_tensor(tn(LLM_TENSOR_TOKEN_EMBD, "weight"), {1}, TENSOR_READ_LAZY);',
    );
    expect(source).not.toEqual(vendorTree.sources[file]);
    const scan = scanLazyPairs(withSource(file, source));
    expect(scan.errors).toEqual([
      expect.stringContaining('llama_model_base has no factory case'),
    ]);
  });

  it('ignores TENSOR_READ_LAZY in comments and strings', () => {
    const scan = scanLazyPairs(
      withSource(
        'llama-extra.cpp',
        '// TENSOR_READ_LAZY\n/* TENSOR_READ_LAZY */\nconst char * s = "TENSOR_READ_LAZY";\n',
      ),
    );
    expect(scan.errors).toEqual([]);
    expect(scan.pairs).toEqual(tablePairs());
  });

  it('fails when JSIParams.cpp stops reading lazy_mode', () => {
    expect(
      parsesLazyMode(
        'cparams.no_extra_bufts = getPropertyAsBool(params, "no_extra_bufts", false);',
      ),
    ).toBe(false);
  });

  it('adds every architecture of a fallthrough case group', () => {
    const scan = scanLazyPairs({
      ...vendorTree,
      llamaArch: vendorTree.llamaArch.replace(
        /\{\s*LLM_ARCH_GEMMA4,/,
        '{ LLM_ARCH_GEMMA4_TWIN, "gemma4twin" },\n    $&',
      ),
      llamaModel: vendorTree.llamaModel.replace(
        /^(\s*)case LLM_ARCH_GEMMA4:$/m,
        '$1case LLM_ARCH_GEMMA4_TWIN:\n$&',
      ),
    });
    expect(scan.errors).toEqual([]);
    expect(scan.pairs).toContain('gemma4: per_layer_token_embd.weight');
    expect(scan.pairs).toContain('gemma4twin: per_layer_token_embd.weight');
  });

  it('fails closed when a marked site sits outside a llama_model_<x> method', () => {
    const scan = scanLazyPairs(
      withSource(
        'models/orphan.cpp',
        'static void load() {\n    auto * t = create_tensor(tn(LLM_TENSOR_PER_LAYER_TOKEN_EMBD, "weight"), {1}, TENSOR_READ_LAZY);\n}\n',
      ),
    );
    expect(scan.errors).toEqual([
      expect.stringContaining(
        'models/orphan.cpp:2: enclosing llama_model_<x> class',
      ),
    ]);
  });

  describe('on the installed JSIParams.cpp', () => {
    const jsiParams = fs.readFileSync(
      path.join(LLAMA_RN, 'cpp', 'jsi', 'JSIParams.cpp'),
      'utf-8',
    );

    it('fails when lazy_mode is read but never assigned to cparams', () => {
      const source = jsiParams.replace(
        /\bcparams\.lazy_mode\s*=/,
        'auto ignored =',
      );
      expect(source).not.toEqual(jsiParams);
      expect(parsesLazyMode(source)).toBe(false);
    });

    it('fails when cparams.lazy_mode is assigned from something other than the lazy_mode param', () => {
      const source = jsiParams.replace(
        /getPropertyAsString\(\s*params\s*,\s*"lazy_mode"\s*\)/,
        'std::string("auto")',
      );
      expect(source).not.toEqual(jsiParams);
      expect(parsesLazyMode(source)).toBe(false);
    });
  });
});
