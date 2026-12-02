import { constants, accessSync, existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { separationPaths } from './config.js';
import { ffmpeg, run } from './audio.js';

const script = fileURLToPath(new URL('./separate.py', import.meta.url));
const modelNames = ['Kim_Vocal_2.onnx', 'UVR_MDXNET_KARA_2.onnx'];
const unavailable = '没装好去伴奏环境，请按 README 配置 Python、依赖和两个模型。';

let scope;
async function findScope() {
  if (process.platform === 'linux') {
    for (const manager of [[], ['--user']]) {
      const flags = [...manager, '--scope', '--quiet', '-p', 'MemoryMax=1500M', '-p', 'CPUQuota=300%', '--'];
      try {
        await run('systemd-run', [...flags, 'nice', '-n', '10', 'timeout', '5s', 'true'], { timeout: 5000 });
        return flags;
      } catch { /* 普通用户或容器可能没有可用的 scope。 */ }
    }
  }
  return null;
}

let queue = Promise.resolve();
function configuredSeparator(config) {
  const { python, models } = separationPaths(config) || {};
  if (!python || !models || !modelNames.every(name => existsSync(join(models, name)))) throw new Error(unavailable);
  try { accessSync(python, constants.X_OK); } catch { throw new Error(unavailable); }

  return (input, output, excerpt) => separateVocals(python, models, input, output, excerpt);
}

function separateVocals(python, models, input, output, excerpt) {
  const job = queue.then(async () => {
    const seconds = excerpt ? 180 : 1800;
    const args = ['-B', script, input, output, models];
    const flags = await (scope ??= findScope());
    const opts = { timeout: (seconds + 10) * 1000, killSignal: 'SIGKILL', maxBuffer: 65536,
      env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '3', MKL_NUM_THREADS: '1' } };
    try {
      if (flags) await run('systemd-run', [...flags, 'nice', '-n', '10', 'timeout', '-k', '5s', seconds + 's', python, ...args], opts);
      else await run(python, args, { ...opts, timeout: seconds * 1000 });
    } catch (err) {
      if (err.code === 'ENOENT' || /ModuleNotFoundError|ImportError/.test(err.stderr)) throw new Error(unavailable);
      throw new Error('去伴奏没有完成，可能超时、资源不足或模型损坏。');
    }
  });
  queue = job.catch(() => {});
  return job;
}

// 给模型前后各留 1.5 秒上下文，编码语音条时再裁掉。
export async function renderAudio(config, source, segment, separate) {
  const dir = mkdtempSync(join(dirname(source), '.audio-'));
  const clip = Boolean(segment);
  const id = randomUUID();
  let file = id + (clip ? '.ogg' : '.mp3');
  const pcm = join(dir, 'in.wav'), lead = join(dir, 'lead.wav');
  try {
    let input = source, start = segment?.start || 0, note = '';
    const from = Math.max(0, start - 1.5);
    try {
      // 默认安装不需要先解码一份供模型用的 WAV。
      const infer = separate ?? configuredSeparator(config);
      await ffmpeg([...(clip ? ['-ss', String(from)] : []), '-i', source,
        ...(clip ? ['-t', String(segment.end + 1.5 - from)] : []),
        '-vn', '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', pcm]);
      await infer(pcm, lead, clip);
      input = lead;
      start -= from;
    } catch (err) {
      if (!clip) throw err;
      note = err.message === unavailable ? unavailable : '去伴奏没有完成，这段保留了伴奏。';
    }

    const length = clip ? segment.end - segment.start : 0;
    const filters = [];
    if (!note) filters.push('highpass=f=65', 'loudnorm=I=-16:TP=-1.5:LRA=11');
    if (clip) filters.push(`afade=t=in:d=0.06,afade=t=out:st=${Math.max(0, length - 0.4)}:d=0.4`);
    const args = [...(clip ? ['-ss', String(start)] : []), '-i', input, ...(clip ? ['-t', String(length)] : []),
      '-vn', '-map_metadata', '-1', '-af', filters.join(',')];
    if (clip) {
      try { await ffmpeg([...args, '-ar', '48000', '-ac', '1', '-c:a', 'libopus', '-b:a', '64k', join(dir, file)]); }
      catch (err) {
        if (!/Unknown encoder ['"]?libopus/i.test(err.stderr)) throw err;
        file = id + '.mp3';
      }
    }
    if (file.endsWith('.mp3')) {
      await ffmpeg([...args, '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '160k', join(dir, file)]);
    }
    renameSync(join(dir, file), join(dirname(source), file));
    return { file, note };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
