const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// 连续重复 2～4 句才算，较长的重复段权重更高。
function repeatedStart(lines) {
  const phrases = new Map();
  const scores = new Map();
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i].at;
    let phrase = lines[i].key;
    for (let n = 2; n <= 4 && i + n <= lines.length; n++) {
      const line = lines[i + n - 1];
      if (line.at - start >= 30) break;
      phrase += '|' + line.key;
      const times = phrases.get(phrase) || [];
      times.push(start);
      phrases.set(phrase, times);
    }
  }
  for (const [phrase, times] of phrases) {
    const weight = phrase.split('|').length ** 2;
    for (const at of times) {
      const repeats = times.filter(other => Math.abs(other - at) >= 12).length;
      if (repeats) scores.set(at, (scores.get(at) || 0) + weight * repeats);
    }
  }
  return scores;
}

export function selectSegment({ seconds, lines = [], chorus, skip = 0 }) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('成品时长无效');
  const timed = lines.filter(l => l.at >= 0 && l.at < seconds && l.text)
    .map(l => ({ at: l.at, key: normalize(l.text) })).filter(l => l.key).sort((a, b) => a.at - b.at);
  let start, stop = seconds, method;
  if (chorus && chorus.start - skip >= 0 && Math.min(seconds, chorus.end - skip) - (chorus.start - skip) >= 12) {
    start = chorus.start - skip;
    const near = timed.reduce((best, l) => Math.abs(l.at - start) < Math.abs(best - start) ? l.at : best, Infinity);
    stop = Math.min(seconds, chorus.end - skip);
    if (Math.abs(near - start) <= 5 && stop - near >= 12) start = near;
    method = 'netease';
  } else {
    let highScore = 0;
    for (const [at, score] of repeatedStart(timed)) {
      if (seconds - at >= 12 && (score > highScore || (score === highScore && at < start))) {
        start = at; highScore = score; method = 'repeated-lyrics';
      }
    }
    if (start == null) {
      start = Math.max(0, Math.min(seconds - 25, seconds * 0.58));
      start = timed.find(l => l.at >= start && l.at <= start + 8 && seconds - l.at >= 18)?.at ?? start;
      method = 'later-middle';
    }
  }
  start = Math.max(0, start - 0.18);
  const limit = Math.min(stop, start + 20);
  const boundary = limit < stop && timed.filter(l => l.at >= limit - 4 && l.at <= limit).at(-1);
  return { start, end: boundary ? boundary.at : limit, method };
}
