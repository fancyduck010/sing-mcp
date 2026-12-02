import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { archiveCover, listSongs, replaySong } from '../src/library.js';
import { duration, ffmpeg } from '../src/audio.js';
import { separationPaths } from '../src/config.js';

// 测试进程不使用本机可能已经安装的模型。
delete process.env.SING_SEPARATE_PYTHON;
delete process.env.SING_SEPARATE_MODELS;

async function setup(t, length = 2) {
  const outDir = mkdtempSync(join(tmpdir(), 'sing-test-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const file = join(outDir, randomUUID() + '.mp3');
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=44100', '-t', String(length), file]);
  return { config: { outDir }, mix: { title: '练习曲 - 现场', file, seconds: await duration(file), lines: [{ at: 0, text: '第一句' }] } };
}

test('存下歌词和选段，三种再听模式复用文件，并发请求只做一次整首分离', async t => {
  const { config, mix } = await setup(t, 48);
  const jobs = [];
  async function separate(input, output, excerpt) {
    jobs.push({ excerpt, seconds: await duration(input) });
    copyFileSync(input, output);
  }
  const clip = await archiveCover(config, mix, separate);
  assert.equal(clip.note, '');
  assert.match(clip.file, /\.(ogg|mp3)$/);
  const [row] = listSongs(config.outDir);
  assert.equal(row.music, basename(mix.file));
  assert.equal(row.clip, basename(clip.file));
  assert.deepEqual(row.lines, mix.lines);
  assert.equal(row.vocals, undefined);
  assert.ok(Math.abs(await duration(clip.file) - (row.segment.end - row.segment.start)) < 0.05);
  assert.ok(jobs[0].excerpt && Math.abs(jobs[0].seconds - 23) < 0.05);

  const query = { song: '练 习曲' };
  assert.equal((await replaySong(config, query, separate)).file, clip.file);
  assert.equal((await replaySong(config, { ...query, mode: 'music' }, separate)).file, mix.file);
  const replay = () => replaySong(config, { ...query, mode: 'vocals' }, separate);
  const [first, second] = await Promise.all([replay(), replay()]);
  assert.equal(first.file, second.file);
  assert.equal((await replay()).file, first.file);
  assert.ok(Math.abs(await duration(first.file) - mix.seconds) < 0.1);
  assert.equal(basename(first.file), JSON.parse(readFileSync(join(config.outDir, 'songs.json')))[0].vocals);
  assert.deepEqual(jobs.map(j => j.excerpt), [true, false]);
});

test('缺少环境时返回能播放的带伴奏片段，整首清唱可以在安装后重试', async t => {
  const { config, mix } = await setup(t);
  const missing = { ...config, separate: { python: join(config.outDir, 'missing'), models: config.outDir } };
  const saved = await archiveCover(missing, mix);
  assert.match(saved.note, /没装/);
  assert.ok(await duration(saved.file) > 1.9);
  assert.deepEqual(await replaySong(missing, { song: '现场' }), saved);
  await assert.rejects(replaySong(missing, { song: '现场', mode: 'vocals' }), /没装/);
  const vocals = await replaySong(config, { song: '现场', mode: 'vocals' }, (input, output) => copyFileSync(input, output));
  assert.ok(existsSync(vocals.file));
  assert.ok(!readdirSync(config.outDir).some(name => name.startsWith('.audio-') || name.endsWith('.lock')));
});

test('两个成品同时入库互不覆盖；损坏的索引不会被新歌覆盖', async t => {
  const { config, mix } = await setup(t);
  const other = { ...mix, title: '另一首', file: join(config.outDir, randomUUID() + '.mp3') };
  copyFileSync(mix.file, other.file);
  const fail = () => { throw Error('模拟推理中断'); };
  const clips = await Promise.all([archiveCover(config, mix, fail), archiveCover(config, other, fail)]);
  assert.equal(listSongs(config.outDir).length, 2);
  assert.ok(clips.every(c => /保留了伴奏/.test(c.note)));
  const path = join(config.outDir, 'songs.json');
  writeFileSync(path, 'bad');
  await assert.rejects(archiveCover(config, mix, fail), /songs.json/);
  assert.equal(readFileSync(path, 'utf8'), 'bad');
});

test('旧版 MP3 可直接再听和补切片段', async t => {
  const { config, mix } = await setup(t);
  const file = join(config.outDir, '旧歌_-_现场-' + Date.now().toString(36) + '.mp3');
  copyFileSync(mix.file, file);
  assert.equal(listSongs(config.outDir)[0].title, '旧歌 - 现场');
  assert.equal((await replaySong(config, { song: '旧歌', mode: 'music' })).file, file);
  await replaySong(config, { song: '旧歌' }, (input, output) => copyFileSync(input, output));
  assert.equal(listSongs(config.outDir).length, 1);
  assert.ok(listSongs(config.outDir)[0].segment);
});

test('环境变量优先于配置', t => {
  const python = join(tmpdir(), 'custom-python'), models = join(tmpdir(), 'custom-models');
  t.after(() => { delete process.env.SING_SEPARATE_PYTHON; delete process.env.SING_SEPARATE_MODELS; });
  process.env.SING_SEPARATE_PYTHON = python;
  process.env.SING_SEPARATE_MODELS = models;
  assert.deepEqual(separationPaths({ separate: { python: 'first', models: 'second' } }), { python, models });
});
