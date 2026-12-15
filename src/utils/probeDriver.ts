// Spike only: a file-driven harness that times the memory probe with a chat
// model resident (dictation target) and with nothing loaded (load target).
// The host writes probe-req.json into the app's external files dir; results go
// to probe-res.jsonl there and to logcat ([PROBE]).
import {Platform} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {
  addNativeLogListener,
  initLlama,
  LlamaContext,
  toggleNativeLog,
} from 'llama.rn';

import NativeHardwareInfo from '../specs/NativeHardwareInfo';
import {memMark} from './memRecorder';

const dir =
  Platform.OS === 'android'
    ? RNFS.ExternalDirectoryPath
    : RNFS.DocumentDirectoryPath;
const ios = Platform.OS === 'ios';
const reqPath = `${dir}/probe-req.json`;
const resPath = `${dir}/probe-res.jsonl`;

let ctx: LlamaContext | null = null;
let busy = false;
let logLines: string[] = [];

const write = async (obj: Record<string, unknown>) => {
  const line = JSON.stringify({t: Date.now(), ...obj});
  console.log('[PROBE] ' + line);
  try {
    await RNFS.appendFile(resPath, line + '\n', 'utf8');
  } catch (e) {
    console.warn('[PROBE] append failed', e);
  }
};

const signals = async () => {
  try {
    return await NativeHardwareInfo.getMemorySignals();
  } catch (e) {
    return {error: String(e)};
  }
};

const keepLog = (text: string) =>
  /buffer size|n_vocab|KV buffer|kv_cache: size|graph nodes/.test(text);

async function run(req: any) {
  const id = req.id;
  switch (req.op) {
    case 'load': {
      if (ctx) {
        await ctx.release();
        ctx = null;
      }
      logLines = [];
      const before = await signals();
      const t0 = Date.now();
      memMark(`drv:load:start ${req.path} ctx=${req.n_ctx}`);
      const model = req.path.startsWith('/') ? req.path : `${dir}/${req.path}`;
      ctx = await initLlama({
        model,
        n_ctx: req.n_ctx,
        n_batch: 512,
        n_ubatch: 512,
        // App defaults per platform unless the request overrides them.
        use_mmap: req.use_mmap ?? ios,
        use_mlock: false,
        n_gpu_layers: req.n_gpu_layers ?? (ios ? 99 : 0),
        flash_attn_type: req.flash_attn_type ?? (ios ? 'auto' : 'off'),
        n_threads: req.n_threads ?? 4,
      } as any);
      const loadMs = Date.now() - t0;
      memMark('drv:load:end');
      if (req.fill_tokens) {
        // Write some KV rows the way a chat would, so resident memory isn't just weights.
        const prompt = 'The quick brown fox jumps over the lazy dog. '.repeat(
          Math.ceil(req.fill_tokens / 10),
        );
        await ctx.completion({prompt, n_predict: 1, temperature: 0} as any);
      }
      await new Promise(r => setTimeout(r, req.settle_ms ?? 3000));
      const after = await signals();
      await write({id, op: 'load', path: req.path, n_ctx: req.n_ctx, loadMs, before, after, log: logLines});
      return;
    }
    case 'release': {
      if (ctx) {
        await ctx.release();
        ctx = null;
      }
      await new Promise(r => setTimeout(r, req.settle_ms ?? 2000));
      await write({id, op: 'release', after: await signals()});
      return;
    }
    case 'probe': {
      const before = await signals();
      memMark(`drv:probe:start ${req.tag ?? ''} target_kb=${req.targetKb}`);
      const t0 = Date.now();
      const r = await NativeHardwareInfo.probeMemory(
        req.targetKb,
        req.chunkKb ?? 65536,
        // Settled stops. Android: own VmSwap +150 MB or MemAvailable < 0.25 GB.
        // iOS: memorystatus_level < 15 % or os_proc_available_memory < 300 MB.
        req.swapKb ?? (ios ? 0 : 153600),
        req.floorKb ?? (ios ? 307200 : 262144),
        0,
        req.levelFloor ?? (ios ? 15 : 0),
      );
      const wallMs = Date.now() - t0;
      memMark(`drv:probe:end stop=${r.stopReason} reached_kb=${r.reachedKb} ms=${r.ms}`);
      const settle = await new Promise(res => setTimeout(res, 300)).then(signals);
      await write({id, op: 'probe', tag: req.tag, targetKb: req.targetKb, wallMs, r, before, after300: settle, chat: !!ctx});
      return;
    }
    case 'signals':
      await write({id, op: 'signals', s: await signals(), chat: !!ctx});
      return;
    default:
      await write({id, op: 'error', error: `unknown op ${req.op}`});
  }
}

async function tick() {
  if (busy) {
    return;
  }
  busy = true;
  try {
    if (await RNFS.exists(reqPath)) {
      const text = await RNFS.readFile(reqPath, 'utf8');
      await RNFS.unlink(reqPath);
      let req: any;
      try {
        req = JSON.parse(text);
      } catch (e) {
        await write({op: 'error', error: 'bad json ' + String(e)});
        return;
      }
      try {
        await run(req);
      } catch (e) {
        await write({id: req.id, op: req.op, error: String(e)});
      }
    }
  } catch (e) {
    console.warn('[PROBE] tick', e);
  } finally {
    busy = false;
  }
}

export function startProbeDriver(): void {
  toggleNativeLog(true).catch(() => undefined);
  addNativeLogListener((_level, text) => {
    if (keepLog(text) && logLines.length < 200) {
      logLines.push(text.trim());
    }
  });
  write({op: 'driver-start'});
  setInterval(tick, 500);
}
