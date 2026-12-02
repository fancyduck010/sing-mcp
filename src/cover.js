import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { duration, ffmpeg } from './audio.js';
import * as netease from './netease.js';
import { client } from './shengxian.js';

/** { song } = name / link / id, or { file } = a local audio file. Returns { file, title, seconds, lines }. */
export async function cover(config, { song, file, title } = {}) {
  const sx = client(config.shengxian);
  const dir = mkdtempSync(join(tmpdir(), 'sing-'));
  try {
    let source, name, chorus, lines = [];
    if (file) {
      if (!existsSync(file)) throw new Error(`找不到文件 ${file}`);
      source = file; name = title || basename(file).replace(/\.\w+$/, '');
    } else {
      const hit = await netease.find(song);
      source = join(dir, 'original.mp3');
      writeFileSync(source, await netease.download(hit.id, config.netease?.musicU));
      name = `${hit.title}${hit.artists ? ` - ${hit.artists}` : ''}`;
      [lines, chorus] = await Promise.all([netease.lyrics(hit.id).catch(() => []), netease.chorus(hit.id)]);
    }
    const total = await duration(source);
    // long songs: skip a long intro and keep five minutes
    const skip = total > 330 ? 30 : 0;
    if (skip) lines = lines.map(l => ({ ...l, at: Math.round((l.at - skip) * 100) / 100 })).filter(l => l.at >= 0);
    lines = lines.filter(l => l.at < 300);
    const m4a = join(dir, 'source.m4a');
    await ffmpeg([...(skip ? ['-ss', String(skip)] : []), '-i', source, '-t', '300', '-c:a', 'aac', '-b:a', '192k', m4a]);
    const seconds = Math.min(300, total - skip);
    const sung = await sx.cover(readFileSync(m4a), seconds, name.split(' - ')[0], config.shengxian.voice);
    mkdirSync(config.outDir, { recursive: true });
    const out = join(config.outDir, `${randomUUID()}.mp3`);
    const raw = join(dir, 'sung.bin');
    writeFileSync(raw, sung);
    const pending = out + '.part';
    try {
      await ffmpeg(['-i', raw, '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', pending]);
      const finishedSeconds = await duration(pending);
      renameSync(pending, out);
      return { file: out, title: name, seconds: finishedSeconds, lines, chorus, skip };
    } finally { rmSync(pending, { force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
