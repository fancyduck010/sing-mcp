import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { duration } from './audio.js';
import { selectSegment } from './segments.js';
import { renderAudio } from './separation.js';

const indexPath = dir => join(dir, 'songs.json');

function readIndex(dir) {
  try {
    const rows = JSON.parse(readFileSync(indexPath(dir), 'utf8'));
    if (!Array.isArray(rows)) throw new Error();
    return rows;
  }
  catch (err) { if (err.code === 'ENOENT') return []; throw new Error('无法读取 songs.json，请检查存档。'); }
}

export function listSongs(dir) {
  if (!existsSync(dir)) return [];
  const rows = readIndex(dir);
  const indexed = new Set(rows.map(row => row.music));
  // 旧版本只有“歌名-时间戳.mp3”。首次切片时再补上时长和高潮时间。
  for (const file of readdirSync(dir)) {
    const match = /^(.+)-([a-z0-9]{7,9})\.mp3$/i.exec(file);
    if (match && !indexed.has(file)) rows.push({ title: match[1].replace(/_/g, ' '), music: file,
      created: parseInt(match[2], 36), lines: [] });
  }
  return rows.filter(row => existsSync(join(dir, row.music))).sort((a, b) => b.created - a.created);
}

async function saveSong(dir, song) {
  const path = indexPath(dir);
  const release = await lockfile.lock(path, { realpath: false, retries: { retries: 80, minTimeout: 20, maxTimeout: 200, randomize: true } });
  const tmp = join(dir, '.' + randomUUID() + '.json');
  try {
    const rows = readIndex(dir);
    const index = rows.findIndex(row => row.music === song.music);
    if (index < 0) rows.push(song);
    else rows[index] = { ...rows[index], ...song };
    writeFileSync(tmp, JSON.stringify(rows, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
    await release();
  }
}

const normalize = title => title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || title.trim();

function cached(dir, row, mode) {
  return row[mode] && existsSync(join(dir, row[mode]));
}

async function playback(config, song, mode, separate) {
  const dir = config.outDir, music = join(dir, song.music);
  if (mode === 'music') return { title: song.title, file: music, note: '' };
  let row = song;
  if (!cached(dir, row, mode)) {
    // stdio 和网址模式可能共用一个目录。同一首只由拿到锁的一方生成。
    const release = await lockfile.lock(music, { retries: { forever: true, maxRetryTime: 31 * 60_000, minTimeout: 100, maxTimeout: 1500, randomize: true } });
    try {
      row = readIndex(dir).find(r => r.music === song.music) || song;
      if (!cached(dir, row, mode)) {
        row.seconds ??= await duration(music);
        row.segment ??= selectSegment(row);
        const result = await renderAudio(config, music, mode === 'clip' ? row.segment : null, separate);
        row[mode] = result.file;
        if (mode === 'clip') row.clipNote = result.note;
        try { await saveSong(dir, row); }
        catch (err) { rmSync(join(dir, result.file), { force: true }); throw err; }
      }
    } finally { await release(); }
  }
  return { title: row.title, file: join(dir, row[mode]), note: mode === 'clip' ? row.clipNote : '' };
}

export async function archiveCover(config, result, separate) {
  const { title, seconds, lines, file } = result;
  const row = { title, seconds, lines, music: basename(file), segment: selectSegment(result), created: Date.now() };
  mkdirSync(config.outDir, { recursive: true });
  await saveSong(config.outDir, row);
  return playback(config, row, 'clip', separate);
}

export function replaySong(config, { song, mode = 'clip' }, separate) {
  const query = normalize(song);
  const rows = listSongs(config.outDir);
  const row = query && (rows.find(r => normalize(r.title) === query) || rows.find(r => normalize(r.title).includes(query)));
  if (!row) throw new Error('没有找到这首存档，调用 replay_song 不填歌名可以看歌单。');
  if (!['clip', 'vocals', 'music'].includes(mode)) throw new Error('mode 要写 clip、vocals 或 music。');
  return playback(config, row, mode, separate);
}
