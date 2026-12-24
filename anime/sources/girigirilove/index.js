const endpoint = 'https://m3u8.girigirilove.com/api.php/Vod/';
const roadNames = new Map([['chs', '简体字幕'], ['cht', '繁体字幕']]);

const read = (input, state, path, parse) => {
  const uri = endpoint + path;
  if (state === null) {
    return { type: 'NeedHttp', plan: { method: 'GET', uri }, continuation: { step: 'read' } };
  }
  const response = input.response;
  if (state.step !== 'read' || response.status !== 200 || response.uri !== uri) throw Error();
  const data = JSON.parse(response.body);
  if (data.code !== 1 || !data.info || typeof data.info !== 'object') throw Error();
  return { type: 'Done', value: parse(data.info) };
};

const title = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) throw Error();
  return value.trim();
};

const search = (input, state) => {
  const keyword = input.keyword.trim();
  if (!keyword || keyword.length > 512) throw Error();
  return read(input, state, 'get_list?vod_name=' + __urlEncode(keyword) + '&offset=0&limit=24', info => {
    if (!Array.isArray(info.rows) || info.rows.length > 24) throw Error();
    const seen = new Set();
    return info.rows.map(item => {
      const id = item.vod_id;
      if (!Number.isSafeInteger(id) || id < 1 || seen.has(id)) throw Error();
      seen.add(id);
      return { name: title(item.vod_name), sourceRef: String(id) };
    });
  });
};

// 只接受站内直链。禁止查询参数、编码路径、相对段及外部播放器。
const mediaFormat = url => {
  if (url.length > 8192 || /[\x00-\x20\x7f]/.test(url)) return null;
  if (/^https:\/\/ana\.girigirilove\.com\/zijian\/(?:oldanime|anime)\/(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.mp4$/.test(url)) return 'mp4';
  if (/^https:\/\/akua\.girigirilove\.com\/zijian\/oldanime\/(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.m3u8$/.test(url)) return 'hls';
  return null;
};

const episodeInfo = name => {
  const match = /^(SP)?(\d{1,6}(?:\.\d+)?)$/i.exec(name);
  if (!match) return {};
  const number = Number(match[2]);
  if (number >= 1000000) return {};
  return match[1] ? { number, kind: 'special' } : { number };
};

const detail = (input, state, parse) => {
  const ref = input.sourceRef;
  if (typeof ref !== 'string' || !/^[1-9]\d{0,15}$/.test(ref)) throw Error();
  return read(input, state, 'get_detail?vod_id=' + ref, info => {
    if (!Number.isSafeInteger(info.vod_id) || String(info.vod_id) !== ref ||
        info.vod_status !== 1 || info.vod_lock !== 0 || info.group_id !== 0 ||
        info.vod_points !== 0 || info.vod_points_play !== 0 || info.vod_trysee !== 0 ||
        info.vod_pwd !== '' || info.vod_pwd_play !== '') throw Error();
    if (info.vod_play_from === '' && info.vod_play_url === '') return parse([]);
    const codes = info.vod_play_from.split('$$$');
    const lists = info.vod_play_url.split('$$$');
    if (codes.length !== lists.length || codes.length > 2000 || new Set(codes).size !== codes.length) throw Error();
    const roads = [];
    let count = 0;
    for (const [index, code] of codes.entries()) {
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(code) || !lists[index]) throw Error();
      const seen = new Set();
      const episodes = [];
      const entries = lists[index].split('#');
      if (entries.length > 2000) throw Error();
      for (const entry of entries) {
        const separator = entry.indexOf('$');
        if (separator < 1) throw Error();
        const name = title(entry.slice(0, separator));
        const url = entry.slice(separator + 1);
        const format = mediaFormat(url);
        // 线路里出现未声明的主机或格式时整条跳过，不能移动其余集的下标。
        if (!format) break;
        if (seen.has(name)) throw Error();
        seen.add(name);
        episodes.push({ name, key: ref + ':' + code + ':' + name, url, format });
      }
      if (episodes.length !== entries.length) continue;
      count += episodes.length;
      if (count > 2000) throw Error();
      roads.push({ name: roadNames.get(code) || code, episodes });
    }
    if (!roads.length) throw Error();
    return parse(roads);
  });
};

const episodes = (input, state) => detail(input, state, roads => roads.map(road => ({
  name: road.name,
  episodes: road.episodes.map(({ name, key }) => ({ name, url: key, ...episodeInfo(name) }))
})));

const resolve = (input, state) => {
  for (const index of [input.roadIndex, input.episodeIndex]) {
    if (!Number.isInteger(index) || index < 0 || index >= 2000) throw Error();
  }
  if (typeof input.url !== 'string' || !input.url.startsWith(input.sourceRef + ':') || input.url.length > 562) throw Error();
  return detail(input, state, roads => {
    const selected = roads[input.roadIndex]?.episodes[input.episodeIndex];
    if (!selected || selected.key !== input.url) throw Error();
    return { url: selected.url, format: selected.format };
  });
};

defineAnimeSource({ search, episodes, resolve });
