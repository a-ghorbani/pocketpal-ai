const {execFileSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT_PATH = path.join(__dirname, '..', 'verify-android-payload.js');
const MANIFEST_PATH = path.join(
  __dirname,
  '..',
  'android-payload-manifest.json',
);
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));

const ELF64_SHDR_SIZE = 64;
const ELF64_SYM_SIZE = 24;

/**
 * A minimal little-endian AArch64 ELF64 shared object carrying nothing but a
 * `.dynsym` and its string table.
 *
 * Synthetic rather than committed binaries: the cases that matter most here —
 * a `.dynsym` that is absent, or present but empty — are artifacts no compiler
 * emits, and a committed `.so` could not be reviewed.
 */
function buildElf(symbols, {omitDynsym = false, emptyDynsym = false} = {}) {
  let dynstr = Buffer.from([0]);
  const nameOffsets = [];
  for (const symbol of symbols) {
    nameOffsets.push(dynstr.length);
    dynstr = Buffer.concat([
      dynstr,
      Buffer.from(symbol.name, 'utf-8'),
      Buffer.from([0]),
    ]);
  }

  const entries = emptyDynsym ? 1 : symbols.length + 1;
  const dynsym = Buffer.alloc(entries * ELF64_SYM_SIZE);
  if (!emptyDynsym) {
    symbols.forEach((symbol, i) => {
      const at = (i + 1) * ELF64_SYM_SIZE;
      dynsym.writeUInt32LE(nameOffsets[i], at);
      dynsym.writeUInt8(0x12, at + 4); // STB_GLOBAL | STT_FUNC
      dynsym.writeUInt16LE(symbol.defined ? 1 : 0, at + 6);
    });
  }

  const align8 = n => n + ((8 - (n % 8)) % 8);
  const dynstrOffset = ELF64_SHDR_SIZE;
  const dynsymOffset = align8(dynstrOffset + dynstr.length);
  const shoff = align8(dynsymOffset + dynsym.length);
  const sectionCount = omitDynsym ? 2 : 3;

  const header = Buffer.alloc(ELF64_SHDR_SIZE);
  header.writeUInt32BE(0x7f454c46, 0);
  header.writeUInt8(2, 4); // ELFCLASS64
  header.writeUInt8(1, 5); // ELFDATA2LSB
  header.writeUInt8(1, 6); // EV_CURRENT
  header.writeUInt16LE(3, 16); // ET_DYN
  header.writeUInt16LE(0xb7, 18); // EM_AARCH64
  header.writeUInt32LE(1, 20);
  header.writeBigUInt64LE(BigInt(shoff), 0x28);
  header.writeUInt16LE(ELF64_SHDR_SIZE, 52);
  header.writeUInt16LE(ELF64_SHDR_SIZE, 0x3a);
  header.writeUInt16LE(sectionCount, 0x3c);

  const sections = Buffer.alloc(sectionCount * ELF64_SHDR_SIZE);
  const writeSection = (index, {type, offset, size, link = 0, entsize = 0}) => {
    const at = index * ELF64_SHDR_SIZE;
    sections.writeUInt32LE(type, at + 4);
    sections.writeBigUInt64LE(BigInt(offset), at + 24);
    sections.writeBigUInt64LE(BigInt(size), at + 32);
    sections.writeUInt32LE(link, at + 40);
    sections.writeBigUInt64LE(BigInt(entsize), at + 56);
  };
  writeSection(1, {type: 3, offset: dynstrOffset, size: dynstr.length}); // SHT_STRTAB
  if (!omitDynsym) {
    writeSection(2, {
      type: 11, // SHT_DYNSYM
      offset: dynsymOffset,
      size: dynsym.length,
      link: 1,
      entsize: ELF64_SYM_SIZE,
    });
  }

  const out = Buffer.alloc(shoff + sections.length);
  header.copy(out, 0);
  dynstr.copy(out, dynstrOffset);
  dynsym.copy(out, dynsymOffset);
  sections.copy(out, shoff);
  return out;
}

const REQUIRED_HEXAGON_SYMBOLS = [
  'ggml_backend_hexagon_reg',
  'ggml_backend_is_hexagon',
];

const CORE_PATCH_MARKER = 'rnllama_patch_abort_v4';
const JSI_PATCH_MARKER = 'rnllama_jsi_patch_ownership_v4';
const SGEMM_SYMBOL = 'llamafile_sgemm';

const isJniWrapper = lib => lib.startsWith('librnllama_jni');
const isArm64Variant = lib => lib.startsWith('librnllama_v8');

/** A library as the patched from-source build emits it: its symbols defined. */
function patchedElf(lib, {withSgemm = isArm64Variant(lib)} = {}) {
  return buildElf([
    {
      name: isJniWrapper(lib) ? JSI_PATCH_MARKER : CORE_PATCH_MARKER,
      defined: true,
    },
    ...(withSgemm ? [{name: SGEMM_SYMBOL, defined: true}] : []),
    {name: 'lm_ggml_backend_reg_count', defined: true},
    {name: 'malloc', defined: false},
  ]);
}

/**
 * A `.dynsym` carrying the two required symbols as defined entries unless
 * `withRequired` is false, plus hexagon-named and non-matching noise so a
 * reader that keys off name substrings rather than the declared names would
 * reach a different verdict.
 */
function hexagonDynsym({withRequired = true} = {}) {
  const symbols = [];
  if (withRequired) {
    for (const name of REQUIRED_HEXAGON_SYMBOLS) {
      symbols.push({name, defined: true});
    }
  }
  symbols.push({name: CORE_PATCH_MARKER, defined: true});
  symbols.push({name: SGEMM_SYMBOL, defined: true});
  for (const name of REQUIRED_HEXAGON_SYMBOLS) {
    symbols.push({name: `lm_${name}`, defined: true});
  }
  symbols.push({name: 'lm_ggml_hexagon_session_init', defined: true});
  symbols.push({name: 'lm_ggml_backend_reg_count', defined: true});
  symbols.push({name: 'malloc', defined: false});
  return buildElf(symbols);
}

/**
 * A DSP library as far as the check is concerned: ELF32, little-endian, and
 * targeting EM_QDSP6. The real ones are 650-730 KB of Hexagon code; only the
 * header is asserted, so only the header is built.
 */
function buildDspStub(machine = 164) {
  const out = Buffer.alloc(52);
  out.writeUInt32BE(0x7f454c46, 0);
  out.writeUInt8(1, 4); // ELFCLASS32
  out.writeUInt8(1, 5); // ELFDATA2LSB
  out.writeUInt8(1, 6);
  out.writeUInt16LE(3, 16); // ET_DYN
  out.writeUInt16LE(machine, 18);
  return out;
}

const PLAIN_ELF = buildElf([
  {name: 'lm_ggml_backend_reg_count', defined: true},
  {name: 'malloc', defined: false},
]);

/** The entry map of an artifact that satisfies the committed manifest. */
function conformingEntries(prefix = '') {
  const entries = {};
  for (const abi of manifest.abis) {
    for (const lib of abi.requiredLibs) {
      entries[`${prefix}lib/${abi.abi}/${lib}`] =
        /_hexagon/.test(lib) && !isJniWrapper(lib)
          ? hexagonDynsym()
          : patchedElf(lib);
    }
    for (const asset of abi.requiredAssets) {
      entries[`${prefix}${asset}`] = buildDspStub();
    }
  }
  return entries;
}

let workspace;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-android-payload-'));
});

afterEach(() => {
  fs.rmSync(workspace, {recursive: true, force: true});
});

function writeArchive(name, entries) {
  const staging = fs.mkdtempSync(path.join(workspace, 'staging-'));
  const roots = new Set();
  for (const [entry, contents] of Object.entries(entries)) {
    const target = path.join(staging, entry);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, contents);
    roots.add(entry.split('/')[0]);
  }
  const archive = path.join(workspace, name);
  execFileSync('zip', ['-q', '-r', '-X', archive, ...roots], {cwd: staging});
  return archive;
}

function runScript(scriptPath, args) {
  try {
    return {
      status: 0,
      output: execFileSync('node', [scriptPath, ...args], {encoding: 'utf-8'}),
    };
  } catch (err) {
    return {
      status: err.status,
      output: `${err.stdout || ''}${err.stderr || ''}`,
    };
  }
}

function runGate(args) {
  return runScript(SCRIPT_PATH, args);
}

function gateApk(entries, extraArgs = []) {
  return runGate([
    '--apk',
    writeArchive('app-prod-release.apk', entries),
    ...extraArgs,
  ]);
}

describe('the variant allowlist', () => {
  // The allowlist gradle compiles and the payload the gate demands must come
  // from the same declaration, or a build can satisfy one and not the other.
  it('is derived from the manifest, bare variant names, wrappers dropped', () => {
    const {status, output} = runGate(['--print-variants']);
    expect(status).toBe(0);
    expect(output.trim()).toBe(
      'rnllama,rnllama_v8,rnllama_v8_2,rnllama_v8_2_dotprod,rnllama_v8_2_dotprod_i8mm,rnllama_v8_2_dotprod_i8mm_hexagon_opencl,rnllama_x86_64',
    );
  });

  it('needs no artifact, so it is safe to call before anything is built', () => {
    expect(runGate(['--print-variants']).status).toBe(0);
  });
});

describe('a conforming artifact', () => {
  it('passes', () => {
    const {status, output} = gateApk(conformingEntries());
    expect(status).toBe(0);
    expect(output).toContain('PASS');
    expect(output).toContain('extra rnllama libraries: none');
  });

  it('passes as an app bundle, whose entries sit under base/', () => {
    const archive = writeArchive(
      'app-prod-release.aab',
      conformingEntries('base/'),
    );
    const {status, output} = runGate(['--aab', archive]);
    expect(status).toBe(0);
    expect(output).toContain('PASS');
  });

  it('fails as an app bundle if checked without the base/ prefix', () => {
    const archive = writeArchive('app-prod-release.aab', conformingEntries());
    expect(runGate(['--aab', archive]).status).toBe(1);
  });

  // The bundle path must judge the library it found, not merely find one. A
  // prefix that matched nothing would report the same "PASS" as a sound build.
  it('fails as an app bundle whose backend library is the broken one', () => {
    const entries = conformingEntries('base/');
    entries[
      'base/lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'
    ] = hexagonDynsym({withRequired: false});
    const archive = writeArchive('app-prod-release.aab', entries);
    const {status, output} = runGate(['--aab', archive]);
    expect(status).toBe(1);
    expect(output).toContain(
      'base/lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so',
    );
    expect(output).toContain('does not export');
  });

  it('writes the same report to --report', () => {
    const reportPath = path.join(workspace, 'payload-report.txt');
    const {output} = gateApk(conformingEntries(), ['--report', reportPath]);
    expect(fs.readFileSync(reportPath, 'utf-8')).toBe(output);
  });
});

describe('the Hexagon backend', () => {
  it('fails when the required symbols are absent, naming both', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      hexagonDynsym({withRequired: false});
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    for (const name of REQUIRED_HEXAGON_SYMBOLS) {
      expect(output).toContain(`MISSING  ${name}`);
    }
    expect(output).toContain('does not export');
    expect(output).toContain('issues/858');
  });

  it('fails when a required symbol is only an undefined import', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      buildElf([
        {name: 'ggml_backend_hexagon_reg', defined: false},
        {name: 'ggml_backend_is_hexagon', defined: true},
      ]);
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('MISSING  ggml_backend_hexagon_reg');
  });

  // Each pre-0.13.0-rc.5 name ends with its unprefixed successor, so a reader
  // matching by substring or suffix would pass an old artifact.
  it('fails when only the lm_-prefixed names of older llama.rn are defined', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      buildElf([
        {name: 'lm_ggml_backend_hexagon_reg', defined: true},
        {name: 'lm_ggml_backend_is_hexagon', defined: true},
      ]);
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('MISSING  ggml_backend_hexagon_reg');
    expect(output).toContain('MISSING  ggml_backend_is_hexagon');
  });

  it('names the llama.rn version the symbols were read from', () => {
    const installed = JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          '..',
          '..',
          'node_modules',
          'llama.rn',
          'package.json',
        ),
        'utf-8',
      ),
    ).version;

    const {status, output} = gateApk(conformingEntries());
    expect(status).toBe(0);
    expect(output).toContain(`.dynsym entries, llama.rn ${installed}`);
  });

  it('reads unknown when llama.rn is not installed, and still passes', () => {
    // One level below the workspace root so `__dirname/..` is a directory this
    // test created: os.tmpdir() is /tmp on CI, where a node_modules could exist.
    const isolated = path.join(workspace, 'isolated');
    fs.mkdirSync(isolated);
    const copy = path.join(isolated, 'verify-android-payload.js');
    fs.copyFileSync(SCRIPT_PATH, copy);
    const archive = writeArchive('app-prod-release.apk', conformingEntries());

    const {status, output} = runScript(copy, [
      '--manifest',
      MANIFEST_PATH,
      '--apk',
      archive,
    ]);
    expect(status).toBe(0);
    expect(output).toContain('llama.rn unknown');
  });

  it('reports the installed tree, not the declared pin, when the two disagree', () => {
    const isolated = path.join(workspace, 'isolated');
    fs.mkdirSync(isolated);
    const copy = path.join(isolated, 'verify-android-payload.js');
    fs.copyFileSync(SCRIPT_PATH, copy);
    fs.mkdirSync(path.join(workspace, 'node_modules', 'llama.rn'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(workspace, 'node_modules', 'llama.rn', 'package.json'),
      JSON.stringify({name: 'llama.rn', version: '0.0.0-installed'}),
    );
    fs.writeFileSync(
      path.join(workspace, 'package.json'),
      JSON.stringify({dependencies: {'llama.rn': '0.0.0-declared'}}),
    );
    const archive = writeArchive('app-prod-release.apk', conformingEntries());

    const {status, output} = runScript(copy, [
      '--manifest',
      MANIFEST_PATH,
      '--apk',
      archive,
    ]);
    expect(status).toBe(0);
    expect(output).toContain('llama.rn 0.0.0-installed');
    expect(output).not.toContain('0.0.0-declared');
  });
});

describe('the llama.rn patch markers', () => {
  const coreLibs = abi => abi.requiredLibs.filter(lib => !isJniWrapper(lib));

  it('are demanded of every required library, core and wrapper alike', () => {
    for (const abi of manifest.abis) {
      for (const lib of abi.requiredLibs) {
        const demanded = abi.requiredSymbols
          .filter(rule => rule.lib === lib)
          .flatMap(rule => rule.mustExport);
        expect(demanded).toContain(
          isJniWrapper(lib) ? JSI_PATCH_MARKER : CORE_PATCH_MARKER,
        );
      }
    }
  });

  it('fails when a core library lacks the core marker, with the patch hint', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod.so'] = PLAIN_ELF;
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain(`MISSING  ${CORE_PATCH_MARKER}`);
    expect(output).toContain(
      `lib/arm64-v8a/librnllama_v8_2_dotprod.so in app-prod-release.apk does not export ${CORE_PATCH_MARKER}`,
    );
    expect(output).toContain('patches/');
    expect(output).not.toContain('Hexagon (NPU) backend was not compiled');
  });

  it('fails when a JNI wrapper lacks the JSI marker', () => {
    const entries = conformingEntries();
    entries['lib/x86_64/librnllama_jni_x86_64.so'] = PLAIN_ELF;
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain(
      `lib/x86_64/librnllama_jni_x86_64.so in app-prod-release.apk does not export ${JSI_PATCH_MARKER}`,
    );
  });

  // Prebuilt core libraries next to wrappers compiled from patched sources:
  // the JSI half of the fix without the abort half.
  it('fails a prebuilt-shaped artifact that carries only the JSI marker', () => {
    const entries = conformingEntries();
    for (const abi of manifest.abis) {
      for (const lib of coreLibs(abi)) {
        entries[`lib/${abi.abi}/${lib}`] = /_hexagon/.test(lib)
          ? buildElf(
              REQUIRED_HEXAGON_SYMBOLS.map(name => ({name, defined: true})),
            )
          : PLAIN_ELF;
      }
    }
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    for (const abi of manifest.abis) {
      for (const lib of coreLibs(abi)) {
        expect(output).toContain(
          `lib/${abi.abi}/${lib} in app-prod-release.apk does not export ${CORE_PATCH_MARKER}`,
        );
      }
    }
    expect(output).not.toContain(`does not export ${JSI_PATCH_MARKER}`);
  });

  it('fails an artifact built from the previous patch, carrying only the _v3 markers', () => {
    const previous = {
      [CORE_PATCH_MARKER]: 'rnllama_patch_abort_v3',
      [JSI_PATCH_MARKER]: 'rnllama_jsi_patch_ownership_v3',
    };
    const entries = conformingEntries();
    for (const [name, elf] of Object.entries(entries)) {
      let bytes = elf.toString('latin1');
      for (const [current, old] of Object.entries(previous)) {
        bytes = bytes.split(current).join(old);
      }
      entries[name] = Buffer.from(bytes, 'latin1');
    }
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain(`MISSING  ${CORE_PATCH_MARKER}`);
    expect(output).toContain(`MISSING  ${JSI_PATCH_MARKER}`);
  });

  it('fails when a marker is only an undefined import', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama.so'] = buildElf([
      {name: CORE_PATCH_MARKER, defined: false},
    ]);
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain(`MISSING  ${CORE_PATCH_MARKER}`);
  });
});

describe('the llamafile sgemm symbol', () => {
  it('is demanded of the arm64 CPU-feature libraries and nothing else', () => {
    const demanding = manifest.abis.flatMap(abi =>
      abi.requiredSymbols
        .filter(rule => rule.mustExport.includes(SGEMM_SYMBOL))
        .map(rule => rule.lib),
    );
    expect(demanding).toEqual([
      'librnllama_v8.so',
      'librnllama_v8_2.so',
      'librnllama_v8_2_dotprod.so',
      'librnllama_v8_2_dotprod_i8mm.so',
      'librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so',
    ]);
  });

  // What a library built or cached from the patch before sgemm looks like.
  it('fails a library that carries the core marker but not the symbol', () => {
    const lib = 'librnllama_v8_2_dotprod_i8mm.so';
    const entries = conformingEntries();
    entries[`lib/arm64-v8a/${lib}`] = patchedElf(lib, {withSgemm: false});
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain(
      `lib/arm64-v8a/${lib} in app-prod-release.apk does not export ${SGEMM_SYMBOL}`,
    );
    expect(output).not.toContain(`MISSING  ${CORE_PATCH_MARKER}`);
    expect(output).toContain('older version of the patch');
  });
});

describe('the rule kind', () => {
  const backendRule = rules => rules.find(rule => rule.kind === 'backend');

  function gateWithManifest(edit, entries = conformingEntries()) {
    const edited = JSON.parse(JSON.stringify(manifest));
    edit(edited.abis[0].requiredSymbols);
    const manifestPath = path.join(workspace, 'kind.json');
    fs.writeFileSync(manifestPath, JSON.stringify(edited));
    return gateApk(entries, ['--manifest', manifestPath]);
  }

  it.each([
    ['no kind', rule => delete rule.kind],
    [
      'an unknown kind',
      rule => {
        rule.kind = 'other';
      },
    ],
  ])('refuses a rule with %s', (_label, edit) => {
    const {status, output} = gateWithManifest(rules => edit(rules[0]));
    expect(status).toBe(1);
    expect(output).toContain('has no kind backend or patch-marker');
  });

  it("prints a patch-marker rule's why when its symbol is missing", () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama.so'] = PLAIN_ELF;
    const {status, output} = gateWithManifest(rules => {
      rules.find(rule => rule.lib === 'librnllama.so').why = 'marker why';
    }, entries);
    expect(status).toBe(1);
    expect(output).toContain('marker why');
    expect(output).not.toContain('Hexagon (NPU) backend was not compiled');
  });

  it('prints the Hexagon text for a backend rule, even one carrying a why', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      hexagonDynsym({withRequired: false});
    const {status, output} = gateWithManifest(rules => {
      backendRule(rules).why = 'stray why';
    }, entries);
    expect(status).toBe(1);
    expect(output).toContain('Hexagon (NPU) backend was not compiled');
    expect(output).not.toContain('stray why');
  });
});

describe('the declared payload', () => {
  it('fails when a required library is missing, naming the entry', () => {
    const entries = conformingEntries();
    delete entries['lib/arm64-v8a/librnllama_v8_2_dotprod.so'];
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain(
      'MISSING  lib/arm64-v8a/librnllama_v8_2_dotprod.so',
    );
    expect(output).toContain('ORG_GRADLE_PROJECT_rnllamaVariants');
  });

  it('fails when a DSP asset is missing', () => {
    const entries = conformingEntries();
    delete entries['assets/ggml-hexagon/libggml-htp-v73.so'];
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('MISSING  assets/ggml-hexagon/libggml-htp-v73.so');
  });

  it('permits and reports extra variants, so forcing prebuilts still passes', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_i8mm.so'] = PLAIN_ELF;
    entries['lib/arm64-v8a/librnllama_jni_v8_2_i8mm.so'] = PLAIN_ELF;
    const {status, output} = gateApk(entries);
    expect(status).toBe(0);
    expect(output).toContain(
      'extra rnllama libraries: librnllama_jni_v8_2_i8mm.so, librnllama_v8_2_i8mm.so',
    );
  });
});

describe('a check that cannot run', () => {
  // Every case below must fail. A gate that passes because it read nothing is
  // worse than no gate: it reports the artifact as sound on no evidence.
  it('fails when the artifact is not a readable archive', () => {
    const archive = path.join(workspace, 'truncated.apk');
    fs.writeFileSync(archive, Buffer.from('PK truncated'));
    const {status, output} = runGate(['--apk', archive]);
    expect(status).toBe(1);
    expect(output).toContain('proven nothing about it');
  });

  // Titled for the outcome, not the mechanism: an empty entry trips the
  // zero-byte guard and the ELF length check alike, so this asserts that an
  // unreadable library fails, not which of the two guards caught it.
  it('fails when a required library holds nothing readable', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      Buffer.alloc(0);
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('UNREADABLE');
    expect(output).toContain('proven nothing about it');
  });

  it('fails when the library has no .dynsym section', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      buildElf([{name: 'ggml_backend_hexagon_reg', defined: true}], {
        omitDynsym: true,
      });
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('no .dynsym section');
  });

  it('fails when .dynsym is present but empty', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      buildElf([], {
        emptyDynsym: true,
      });
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('.dynsym is empty');
  });

  it('fails when the library is not an ELF object at all', () => {
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      Buffer.alloc(256, 0x41);
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('not an ELF object');
  });

  it('fails when asked to check nothing', () => {
    expect(runGate([]).status).toBe(1);
  });

  it('refuses --print-variants alongside an artifact rather than skipping the check', () => {
    const archive = writeArchive('app-prod-release.apk', conformingEntries());
    const {status, output} = runGate(['--print-variants', '--apk', archive]);
    expect(status).toBe(1);
    expect(output).toContain('does not check an artifact');
  });

  it('fails when the artifact is not there at all', () => {
    const {status, output} = runGate([
      '--apk',
      path.join(workspace, 'never-built.apk'),
    ]);
    expect(status).toBe(1);
    expect(output).toContain('proven nothing about it');
  });

  it('fails when the artifact is a readable archive holding nothing', () => {
    const archive = writeArchive('app-prod-release.apk', {
      'META-INF/placeholder': Buffer.from('x'),
    });
    expect(runGate(['--apk', archive]).status).toBe(1);
  });

  it('fails when the library has had its section headers stripped', () => {
    const stripped = Buffer.from(PLAIN_ELF);
    stripped.writeBigUInt64LE(0n, 0x28); // e_shoff
    stripped.writeUInt16LE(0, 0x3c); // e_shnum
    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      stripped;
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('section headers are absent');
  });

  // The report is the evidence the check ran. Failing to write it while
  // reporting success would leave a pass nobody can audit.
  it('fails when it cannot write the report, even if the artifact is sound', () => {
    const {status, output} = gateApk(conformingEntries(), [
      '--report',
      path.join(workspace, 'no-such-directory', 'payload-report.txt'),
    ]);
    expect(status).toBe(1);
    expect(output).toContain('FAIL');
    // Exit code aside, a human scanning the log must not see a pass.
    expect(output).not.toContain('PASS:');
  });

  it('fails when the manifest declares no libraries for an ABI', () => {
    const weakened = path.join(workspace, 'no-libs.json');
    fs.writeFileSync(
      weakened,
      JSON.stringify({abis: [{abi: 'arm64-v8a', requiredLibs: []}]}),
    );
    const archive = writeArchive('app-prod-release.apk', conformingEntries());
    const {status, output} = runGate([
      '--apk',
      archive,
      '--manifest',
      weakened,
    ]);
    expect(status).toBe(1);
    expect(output).toContain('declares no required libraries');
  });

  it('fails when the manifest declares no symbol rules', () => {
    const weakened = path.join(workspace, 'no-symbol-rules.json');
    const stripped = JSON.parse(JSON.stringify(manifest));
    for (const abi of stripped.abis) {
      abi.requiredSymbols = [];
    }
    fs.writeFileSync(weakened, JSON.stringify(stripped));
    const archive = writeArchive('app-prod-release.apk', conformingEntries());
    const {status, output} = runGate([
      '--apk',
      archive,
      '--manifest',
      weakened,
    ]);
    expect(status).toBe(1);
    expect(output).toContain('declares no symbol rules');
  });

  // The regression that motivated this check satisfied every library and asset
  // rule; the symbol rule was the only thing that caught it. A rule that names
  // a library but asserts nothing about it therefore restores the incident with
  // CI green, and counting rules rather than reading them would not notice.
  it.each([
    ['a rule that asserts nothing', rule => delete rule.mustExport],
    [
      'a rule whose mustExport has been emptied',
      rule => {
        rule.mustExport = [];
      },
    ],
    ['a rule naming no library', rule => delete rule.lib],
  ])('fails on %s', (_label, weaken) => {
    const weakened = path.join(workspace, 'weakened.json');
    const edited = JSON.parse(JSON.stringify(manifest));
    weaken(edited.abis[0].requiredSymbols[0]);
    fs.writeFileSync(weakened, JSON.stringify(edited));

    const entries = conformingEntries();
    entries['lib/arm64-v8a/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so'] =
      hexagonDynsym({withRequired: false});
    const archive = writeArchive('app-prod-release.apk', entries);

    const {status, output} = runGate([
      '--apk',
      archive,
      '--manifest',
      weakened,
    ]);
    expect(status).toBe(1);
    expect(output).toContain('its backend would not be checked');
  });

  // Every list in the manifest needs a floor. An emptied list is the cheapest
  // edit that unblocks a build, and it degrades silently: the rule simply
  // stops being checked and nothing else covers it.
  it.each([
    [
      'an accelerator ABI with no required assets',
      abis => {
        abis[0].requiredAssets = [];
      },
      'no required assets',
    ],
    [
      'an accelerator ABI whose requiredAssets is absent',
      abis => {
        delete abis[0].requiredAssets;
      },
      'no required assets',
    ],
    [
      'an accelerator ABI whose only rule examines a different library',
      abis => {
        abis[0].requiredSymbols = [
          {
            lib: 'librnllama.so',
            kind: 'backend',
            mustExport: ['lm_ggml_backend_reg_count'],
          },
        ];
      },
      'no symbol rule examining it',
    ],
    [
      "an accelerator ABI whose only rule examines the accelerator's JNI wrapper",
      abis => {
        abis[0].requiredSymbols = [
          {
            lib: 'librnllama_jni_v8_2_dotprod_i8mm_hexagon_opencl.so',
            kind: 'backend',
            mustExport: ['Java_com_rnllama_RNLlama_nativeSetLoadedLibrary'],
          },
        ];
      },
      'no symbol rule examining it',
    ],
    [
      'an accelerator ABI whose only accelerator rule checks the patch marker',
      abis => {
        abis[0].requiredSymbols = abis[0].requiredSymbols.filter(
          rule => rule.kind !== 'backend',
        );
      },
      'no symbol rule examining it',
    ],
    [
      'an accelerator ABI declaring assets with no machine to check them against',
      abis => {
        delete abis[0].requiredAssetElfMachine;
      },
      'no requiredAssetElfMachine',
    ],
    [
      'an accelerator ABI with no symbol rule, even when another ABI has one',
      abis => {
        abis[0].requiredSymbols = [];
        abis[1].requiredSymbols = [
          {
            lib: 'librnllama_x86_64.so',
            kind: 'backend',
            mustExport: ['lm_ggml_backend_reg_count'],
          },
        ];
      },
      'no symbol rule',
    ],
  ])('fails on %s', (_label, weaken, fragment) => {
    const weakened = path.join(workspace, 'weakened-abi.json');
    const edited = JSON.parse(JSON.stringify(manifest));
    weaken(edited.abis);
    fs.writeFileSync(weakened, JSON.stringify(edited));

    const archive = writeArchive('app-prod-release.apk', conformingEntries());
    const {status, output} = runGate([
      '--apk',
      archive,
      '--manifest',
      weakened,
    ]);
    expect(status).toBe(1);
    expect(output).toContain(fragment);
  });

  it('reports the assets row even when none are declared', () => {
    // The summary claims assets were checked, so a manifest declaring none
    // must be visible in the report rather than simply omitting the line.
    // x86_64 declares no assets, which is legitimate — it carries no
    // accelerator. The committed manifest already has this shape.
    const {output} = gateApk(conformingEntries());
    expect(output).toContain('assets: 0/0 present');
  });

  // A new fail-closed assertion with no test is how the previous holes became
  // possible: it works today, and nothing holds it there.
  it('fails on an ABI tree the manifest never declared', () => {
    const entries = conformingEntries();
    entries['lib/armeabi-v7a/librnllama.so'] = PLAIN_ELF;
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('UNDECLARED  lib/armeabi-v7a/');
    expect(output).toContain('which the manifest does not declare');
  });

  it('reports the ABI trees it found, so the enumeration is visible', () => {
    const {output} = gateApk(conformingEntries());
    expect(output).toContain('ABIs in the artifact: arm64-v8a, x86_64');
  });

  it('enumerates ABI trees in a bundle too, under its base/ prefix', () => {
    const entries = conformingEntries('base/');
    entries['base/lib/armeabi-v7a/librnllama.so'] = PLAIN_ELF;
    const archive = writeArchive('app-prod-release.aab', entries);
    const {status, output} = runGate(['--aab', archive]);
    expect(status).toBe(1);
    expect(output).toContain('UNDECLARED  base/lib/armeabi-v7a/');
  });

  it('fails when a DSP asset is present but is not a DSP object', () => {
    const entries = conformingEntries();
    entries['assets/ggml-hexagon/libggml-htp-v73.so'] = buildDspStub(183); // EM_AARCH64
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('WRONG MACHINE');
    expect(output).toContain('is not a DSP library');
  });

  it('fails when a DSP asset is not an ELF object at all', () => {
    const entries = conformingEntries();
    entries['assets/ggml-hexagon/libggml-htp-v73.so'] = Buffer.alloc(64, 0x41);
    const {status, output} = gateApk(entries);
    expect(status).toBe(1);
    expect(output).toContain('proven nothing about it');
  });

  it('refuses a manifest declaring no accelerator ABI at all', () => {
    // Otherwise every accelerator floor is satisfied vacuously, and the ABI
    // enumeration compares only against what the manifest names.
    const weakened = path.join(workspace, 'no-accelerator-abi.json');
    fs.writeFileSync(
      weakened,
      JSON.stringify({
        abis: [
          {
            abi: 'armeabi-v7a',
            requiredLibs: ['librnllama.so', 'librnllama_jni.so'],
            requiredAssets: [],
            requiredSymbols: [
              {
                lib: 'librnllama.so',
                kind: 'backend',
                mustExport: ['lm_ggml_backend_reg_count'],
              },
            ],
          },
        ],
      }),
    );
    const entries = {
      'lib/armeabi-v7a/librnllama.so': buildElf([
        {name: 'lm_ggml_backend_reg_count', defined: true},
      ]),
      'lib/armeabi-v7a/librnllama_jni.so': PLAIN_ELF,
    };
    const archive = writeArchive('app-prod-release.apk', entries);
    const {status, output} = runGate([
      '--apk',
      archive,
      '--manifest',
      weakened,
    ]);
    expect(status).toBe(1);
    expect(output).toContain('no accelerator library');
  });

  it('refuses a wrappers-only manifest before it can yield an empty allowlist', () => {
    const weakened = path.join(workspace, 'wrappers-only.json');
    const edited = JSON.parse(JSON.stringify(manifest));
    for (const abi of edited.abis) {
      abi.requiredLibs = abi.requiredLibs.filter(lib =>
        lib.startsWith('librnllama_jni'),
      );
    }
    fs.writeFileSync(weakened, JSON.stringify(edited));

    // Stripping the libraries also strips the accelerator, so this is refused
    // by the accelerator floor. variantsFromManifest keeps its own empty-list
    // guard as a backstop: an empty value would make gradle pass no
    // -DRNLLAMA_ANDROID_VARIANTS, and CMake reads that as "build everything".
    const {status, output} = runGate([
      '--print-variants',
      '--manifest',
      weakened,
    ]);
    expect(status).toBe(1);
    expect(output).toContain('no accelerator library');
  });

  it('refuses a repeated --apk rather than checking only the last one', () => {
    const first = writeArchive('first.apk', conformingEntries());
    const second = writeArchive('second.apk', conformingEntries());
    const {status, output} = runGate(['--apk', first, '--apk', second]);
    expect(status).toBe(1);
    expect(output).toContain('given twice');
  });

  it('fails when the manifest declares no ABIs', () => {
    const emptyManifest = path.join(workspace, 'empty-manifest.json');
    fs.writeFileSync(emptyManifest, JSON.stringify({abis: []}));
    const archive = writeArchive('app-prod-release.apk', conformingEntries());
    const {status, output} = runGate([
      '--apk',
      archive,
      '--manifest',
      emptyManifest,
    ]);
    expect(status).toBe(1);
    expect(output).toContain('declares no ABIs');
  });
});
