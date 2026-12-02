// stdio 和网址模式共用同一套工具。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { load } from './config.js';
import { cover } from './cover.js';
import { archiveCover, listSongs, replaySong } from './library.js';
import { client, LoginError } from './shengxian.js';

const text = t => ({ content: [{ type: 'text', text: t }] });
const fail = err => text(err instanceof LoginError
  ? `${err.message}。（这是声线那边的登录：请主人在手机上重新抓一次包，运行 npm run config。）`
  : `没唱成：${err.message}`);

/** `linkFor(file)` turns a finished audio file into what the user can open: a path on this computer, or a web link. */
export function createServer({ linkFor = file => file } = {}) {
  const server = new McpServer({ name: 'sing-mcp', version: '0.3.0' });

  server.tool('cover_song',
    '用你自己的声音翻唱一首歌：照原曲的旋律、断句和伴奏，只把人声换成你的。song 写歌名（可带歌手）或网易云链接（music.163.com、163cn.tv 短链接、App 分享出来的整段文字都行）；手里有音频文件就写 file（运行这个服务的电脑上的路径）。每首消耗 30 声线积分，一次只唱一首。先把高潮清唱发给主人（没装去伴奏时是带伴奏的片段），整首留着，主人要了再给。听唱过的歌用 replay_song。只给主人自己听，不要公开发布。',
    { song: z.string().max(400).optional(), file: z.string().optional(), title: z.string().max(80).optional() },
    async ({ song, file, title }) => {
      if (!song && !file) return text('要写 song（歌名或网易云链接）或 file（音频文件路径）。');
      try {
        const config = load();
        const r = await cover(config, { song, file, title });
        const words = r.lines.length ? `\n\n歌词（秒数是在成品里唱到的时间）：\n${r.lines.map(l => `[${l.at.toFixed(1)}] ${l.text}`).join('\n')}` : '\n\n（这首没有找到歌词）';
        const music = `整首带伴奏 MP3（主人要了再给）：${linkFor(r.file)}`;
        let clip;
        try { clip = await archiveCover(config, r); }
        catch { return text(`《${r.title}》已经唱好，存档或切片未完成。保留整首链接，无需重唱。\n${music}${words}`); }
        const seconds = Math.round(r.seconds);
        const label = clip.note ? '带伴奏的高潮片段' : '高潮清唱';
        return text(`唱好了：《${r.title}》，${Math.floor(seconds / 60)}分${seconds % 60}秒。\n${label}（先发给主人）：${linkFor(clip.file)}\n${music}${clip.note ? '\n' + clip.note : ''}${words}`);
      } catch (err) { return fail(err); }
    });

  server.tool('replay_song',
    '从存档找唱过的歌，不重唱、不花积分。不写 song 就列歌单；写歌名的一部分即可，重名取最近一次。mode 默认 clip（高潮语音条），vocals 是整首清唱，首次在本机去伴奏后缓存，music 是整首带伴奏。',
    { song: z.string().max(400).optional(), mode: z.enum(['clip', 'vocals', 'music']).optional() },
    async ({ song, mode = 'clip' }) => {
      try {
        const config = load();
        if (!song?.trim()) return text(listSongs(config.outDir).map(row => row.title).join('\n') || '还没有唱过的歌。');
        const r = await replaySong(config, { song, mode });
        const label = mode === 'clip' ? (r.note ? '带伴奏的高潮片段' : '高潮清唱') : (mode === 'music' ? '整首带伴奏' : '整首清唱');
        return text(`《${r.title}》${label}：${linkFor(r.file)}${r.note ? '\n' + r.note : ''}`);
      } catch (err) { return text(`存档再听未完成：${err.message}`); }
    });

  server.tool('list_voices', '列出声线账号里的音色（克隆的和官方的），★ 是翻唱正在用的。', {},
    async () => {
      try {
        const c = load(), list = await client(c.shengxian).voices(), chosen = c.shengxian.voice?.characterId;
        return text(list.map(v => `${v.characterId === chosen ? '★ ' : ''}${v.name}${v.cloned ? '（克隆）' : ''}`).join('\n') || '还没有音色');
      } catch (err) { return fail(err); }
    });

  server.tool('points', '查声线还剩多少积分（每首翻唱 30）。', {},
    async () => {
      try { const n = await client(load().shengxian).points(); return text(`声线还剩 ${n} 积分，大约还能唱 ${Math.floor(n / 30)} 首。`); }
      catch (err) { return fail(err); }
    });

  return server;
}
