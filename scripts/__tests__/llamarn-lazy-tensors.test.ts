import * as fs from 'fs';
import * as path from 'path';

import {LAZY_TENSORS} from '../../src/utils/lazyTensors';

const LLAMA_RN = path.join(__dirname, '..', '..', 'node_modules', 'llama.rn');
const LLAMA_CPP_SRC = path.join(LLAMA_RN, 'vendor', 'llama.cpp', 'src');
const MODELS_DIR = path.join(LLAMA_CPP_SRC, 'models');

interface VendorTree {
  /** Model sources by file name, from `src/models/*.cpp`. */
  models: Record<string, string>;
  modelsHeader: string;
  llamaModel: string;
  llamaArch: string;
}

interface LazyScan {
  pairs: string[];
  errors: string[];
}

function readVendorTree(): VendorTree {
  const read = (file: string) => fs.readFileSync(file, 'utf-8');
  const models: Record<string, string> = {};
  for (const name of fs.readdirSync(MODELS_DIR)) {
    if (name.endsWith('.cpp')) {
      models[name] = read(path.join(MODELS_DIR, name));
    }
  }
  return {
    models,
    modelsHeader: read(path.join(MODELS_DIR, 'models.h')),
    llamaModel: read(path.join(LLAMA_CPP_SRC, 'llama-model.cpp')),
    llamaArch: read(path.join(LLAMA_CPP_SRC, 'llama-arch.cpp')),
  };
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
  const re = /^struct\s+llama_model_(\w+)\s*:\s*([^{]+)\{/gm;
  for (const [, name, bases] of modelsHeader.matchAll(re)) {
    const baseNames = bases
      .split(',')
      .map(spec => spec.replace(/\b(public|protected|private|virtual)\b/g, ''))
      .map(spec => spec.trim());
    if (baseNames.includes(`llama_model_${base}`)) {
      subclasses.push(name);
    }
  }
  return subclasses;
}

function scanLazyPairs(tree: VendorTree): LazyScan {
  const tensorNames = nameTable(tree.llamaArch, 'LLM_TENSOR_');
  const archNames = nameTable(tree.llamaArch, 'LLM_ARCH_');
  const archIds = archIdsByClass(tree.llamaModel);
  const pairs = new Set<string>();
  const errors: string[] = [];

  for (const [file, source] of Object.entries(tree.models)) {
    for (const marker of source.matchAll(/\bTENSOR_READ_LAZY\b/g)) {
      const at = `${file}:${source.slice(0, marker.index).split('\n').length}`;
      const statement = source.slice(
        source.lastIndexOf('create_tensor(', marker.index),
        marker.index,
      );
      const tensor = /tn\(\s*LLM_TENSOR_(\w+)\s*,\s*"(\w+)"\s*\)/.exec(
        statement,
      );
      const className = enclosingClass(source, marker.index ?? 0);
      if (!tensor || !tensorNames.has(tensor[1])) {
        errors.push(`${at}: lazy tensor name not resolved`);
        continue;
      }
      if (!className) {
        errors.push(`${at}: enclosing llama_model_<x> class not resolved`);
        continue;
      }
      const ids = archIds.get(className) ?? [];
      if (ids.length === 0) {
        errors.push(`${at}: llama_model_${className} has no factory case`);
        continue;
      }
      for (const subclass of topLevelSubclasses(tree.modelsHeader, className)) {
        errors.push(
          `${at}: llama_model_${subclass} inherits lazy tensors from llama_model_${className}`,
        );
      }
      const tensorName = `${tensorNames.get(tensor[1])}.${tensor[2]}`;
      for (const id of ids) {
        const arch = archNames.get(id);
        if (!arch) {
          errors.push(`${at}: LLM_ARCH_${id} has no architecture string`);
          continue;
        }
        pairs.add(`${arch}: ${tensorName}`);
      }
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

  it('reach native: JSIParams.cpp reads lazy_mode into cparams', () => {
    const jsiParams = fs.readFileSync(
      path.join(LLAMA_RN, 'cpp', 'jsi', 'JSIParams.cpp'),
      'utf-8',
    );
    expect(parsesLazyMode(jsiParams)).toBe(true);
  });
});

describe('the lazy tensor scan', () => {
  const withModel = (file: string, source: string): VendorTree => ({
    ...vendorTree,
    models: {...vendorTree.models, [file]: source},
  });

  it('fails when a marked tensor is unmarked', () => {
    const source = vendorTree.models['gemma4.cpp'].replace(
      /,\s*TENSOR_READ_LAZY\)/,
      ', 0)',
    );
    const scan = scanLazyPairs(withModel('gemma4.cpp', source));
    expect(scan.pairs).not.toEqual(tablePairs());
    expect(scan.pairs).not.toContain('gemma4: per_layer_token_embd.weight');
  });

  it('fails when another architecture marks a tensor', () => {
    const source = vendorTree.models['gemma3n.cpp'].replace(
      /(tn\(LLM_TENSOR_PER_LAYER_TOKEN_EMBD, "weight"\)[^;]*?), 0\)/,
      '$1, TENSOR_READ_LAZY)',
    );
    expect(source).not.toEqual(vendorTree.models['gemma3n.cpp']);
    const scan = scanLazyPairs(withModel('gemma3n.cpp', source));
    expect(scan.pairs).toContain('gemma3n: per_layer_token_embd.weight');
    expect(scan.pairs).not.toEqual(tablePairs());
  });

  it('fails when a top-level model class derives from a marked class', () => {
    const scan = scanLazyPairs({
      ...vendorTree,
      modelsHeader: `${vendorTree.modelsHeader}\nstruct llama_model_gemma4_child : public llama_model_gemma4 {\n};\n`,
    });
    expect(scan.errors).toEqual([
      expect.stringContaining(
        'llama_model_gemma4_child inherits lazy tensors from llama_model_gemma4',
      ),
    ]);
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
    const source = vendorTree.models['deepseek41.cpp'].replace(
      /tn\(LLM_TENSOR_PER_LAYER_TOKEN_EMBD, "weight"\)(?=[^;]*TENSOR_READ_LAZY)/,
      'ple_name',
    );
    const scan = scanLazyPairs(withModel('deepseek41.cpp', source));
    expect(scan.errors).toEqual([
      expect.stringContaining('lazy tensor name not resolved'),
    ]);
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
      withModel(
        'orphan.cpp',
        'static void load() {\n    auto * t = create_tensor(tn(LLM_TENSOR_PER_LAYER_TOKEN_EMBD, "weight"), {1}, TENSOR_READ_LAZY);\n}\n',
      ),
    );
    expect(scan.errors).toEqual([
      expect.stringContaining('orphan.cpp:2: enclosing llama_model_<x> class'),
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
