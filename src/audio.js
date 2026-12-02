import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const run = promisify(execFile);
const options = { timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 };

export function ffmpeg(args) {
  return run(process.env.FFMPEG || 'ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], options);
}

export async function duration(file) {
  const { stdout } = await run(process.env.FFPROBE || 'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], options);
  const seconds = Number(stdout.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('无法读取成品时长');
  return seconds;
}
