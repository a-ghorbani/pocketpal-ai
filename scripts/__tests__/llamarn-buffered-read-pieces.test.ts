import * as fs from 'fs';
import * as path from 'path';

const LLAMA_MMAP = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  'llama.rn',
  'vendor',
  'llama.cpp',
  'src',
  'llama-mmap.cpp',
);

// Bionic before Android 14 aborts on a single read() above INT_MAX; the
// kernel itself caps one read at 0x7ffff000.
const MAX_SAFE_READ = 0x7ffff000n;

const source = fs.readFileSync(LLAMA_MMAP, 'utf-8');

// The POSIX impl follows the Windows one in the file.
function bufferedBranch(): string {
  const posixRead = source.lastIndexOf('void read_raw_unsafe(');
  const open = source.indexOf('if (fd == -1) {', posixRead);
  let depth = 0;
  for (let i = source.indexOf('{', open); i < source.length; i++) {
    if (source[i] === '{') {
      depth++;
    } else if (source[i] === '}' && --depth === 0) {
      return source.slice(open, i + 1);
    }
  }
  return '';
}

function constantValue(name: string): bigint | undefined {
  const decl = source.match(
    new RegExp(`constexpr size_t ${name} = (\\d+)ull << (\\d+);`),
  );
  return decl ? BigInt(decl[1]) * 2n ** BigInt(decl[2]) : undefined;
}

describe('llama.rn buffered model reads', () => {
  const branch = bufferedBranch();
  const freads = [...branch.matchAll(/std::fread\(([^;]*)\);/g)];

  it('finds the POSIX buffered branch of read_raw_unsafe', () => {
    expect(branch).toContain('unexpectedly reached end of file');
    expect(freads).toHaveLength(1);
  });

  it('never passes more than the piece size to one fread', () => {
    const [, args] = freads[0];
    const length = args.split(',')[1].trim();
    const piece = branch.match(
      new RegExp(
        `const size_t ${length} = std::min\\(to_read - bytes_read, (\\w+)\\);`,
      ),
    );
    expect(piece).not.toBeNull();
    const cap = constantValue(piece![1]);
    expect(cap).toBeDefined();
    expect(cap! <= MAX_SAFE_READ).toBe(true);
  });

  it('reads each piece after the previous one, in a loop that advances by it', () => {
    const [, args] = freads[0];
    expect(args.split(',')[0]).toMatch(/\+ bytes_read$/);
    expect(branch).toMatch(/while \(bytes_read < to_read\)/);
    expect(branch).toMatch(/bytes_read \+= piece;/);
  });
});
