import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chorus } from '../src/netease.js';
import { selectSegment } from '../src/segments.js';

test('副歌接口取指定歌曲，将毫秒换成秒；离线仍可选段', async () => {
  const fetcher = async () => ({ json: async () => ({ chorus: [
    { id: 20, startTime: 1000, endTime: 2000 }, { id: 21, startTime: 63000, endTime: 87000 },
  ] }) });
  assert.deepEqual(await chorus(21, fetcher), { start: 63, end: 87 });
  assert.equal(await chorus(22, fetcher), null);
  assert.equal(await chorus(21, async () => { throw Error(); }), null);
});

const lines = [
  [16, '副歌第一句'], [20, '副歌第二句'], [25, '过渡'], [32, '重复前的主歌'],
  [40, '下一句'], [51, '尾句'], [62, '副歌第一句！'], [66, '副歌第二句'],
].map(([at, text]) => ({ at, text }));

test('副歌按裁掉的前奏平移一次，优先对齐歌词', () => {
  const segment = selectSegment({ seconds: 80, lines, skip: 30, chorus: { start: 63, end: 98 } });
  assert.deepEqual(segment, { start: 31.82, end: 51, method: 'netease' });
});

test('副歌超出成品时退到连续重复歌词', () => {
  for (const chorus of [null, { start: 130, end: 155 }, { start: 2, end: 12 }]) {
    const segment = selectSegment({ seconds: 80, lines, skip: 30, chorus });
    assert.equal(segment.method, 'repeated-lyrics');
    assert.equal(segment.start, 15.82);
    assert.ok(segment.end - segment.start <= 20);
  }
});

test('没有歌词时取中后段；短歌不越界', () => {
  const segment = selectSegment({ seconds: 200 });
  assert.equal(segment.method, 'later-middle');
  assert.ok(segment.start > 100 && Math.abs(segment.end - segment.start - 20) < 0.001);
  assert.deepEqual(selectSegment({ seconds: 0.5 }), { start: 0, end: 0.5, method: 'later-middle' });
  assert.throws(() => selectSegment({ seconds: NaN }));
});
