const endpoint = 'https://lzizy.net/api.php/provide/vod/?ac=detail&';
const mediaHosts = new Set([
  'v.lzv22.com', 'v.lzcdn27.com', 'v.cdnlz14.com', 'v.cdnlz9.com',
  'v.cdnlz16.com', 'v.cdnlz30.com', 'v.lzcdn31.com'
]);

const read = (input, state, query, parse) => {
  const uri = endpoint + query;
  if (state === null) {
    return { type: 'NeedHttp', plan: { method: 'GET', uri }, continuation: { step: 'read' } };
  }
  const response = input.response;
  if (state.step !== 'read' || response.status !== 200 || response.uri !== uri) throw Error();
  const data = JSON.parse(response.body);
  if (data.code !== 1 || data.page !== 1 || !Array.isArray(data.list) || data.list.length > 20 ||
      !Number.isSafeInteger(data.total) || data.list.length !== Math.min(data.total, 20)) throw Error();
  return { type: 'Done', value: parse(data.list) };
};

const title = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) throw Error();
  return value.trim();
};

const sourceRef = item => {
  if (!Number.isSafeInteger(item.vod_id) || item.vod_id < 1) throw Error();
  return String(item.vod_id);
};

// 日期在路径首段，按集变化。只接受公开清单路径，不转交页面、参数或任意子域。
const allowed = address => {
  const match = /^https:\/\/([a-z0-9.]+)\/20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\/\d{2,6}_[a-f0-9]{8}\/index\.m3u8$/.exec(address);
  return match !== null && mediaHosts.has(match[1]);
};

const playlist = item => {
  if (!title(item.type_name).endsWith('动漫') ||
      item.vod_status !== 1 || item.vod_lock !== 0 || item.group_id !== 0 ||
      item.vod_points !== 0 || item.vod_points_play !== 0 || item.vod_trysee !== 0 ||
      item.vod_pwd !== '' || item.vod_pwd_play !== '') return null;
  const codes = item.vod_play_from.split('$$$');
  const lists = item.vod_play_url.split('$$$');
  if (codes.length !== lists.length || new Set(codes).size !== codes.length) throw Error();
  const index = codes.indexOf('lzm3u8');
  if (index < 0) return null;
  const entries = lists[index].split('#');
  if (entries.length > 2000) return null;
  const seen = new Set();
  const episodes = [];
  for (const entry of entries) {
    const separator = entry.indexOf('$');
    if (separator < 1) throw Error();
    const name = title(entry.slice(0, separator));
    const address = entry.slice(separator + 1);
    // 有一集超出权限就放弃整条线路，避免错位或截断。
    if (!allowed(address) || seen.has(name)) return null;
    seen.add(name);
    episodes.push({ name, address });
  }
  return episodes;
};

const search = (input, state) => {
  const keyword = title(input.keyword);
  if (keyword.includes('"')) throw Error();
  return read(input, state, 'wd=' + __urlEncode('"' + keyword + '"'), items => {
    const results = [];
    const seen = new Set();
    for (const item of items) {
      const ref = sourceRef(item);
      if (seen.has(ref)) throw Error();
      seen.add(ref);
      if (playlist(item)) results.push({ name: title(item.vod_name), sourceRef: ref });
    }
    return results;
  });
};

const detail = (input, state, parse) => {
  const ref = input.sourceRef;
  if (typeof ref !== 'string' || !/^[1-9]\d{0,15}$/.test(ref)) throw Error();
  return read(input, state, 'ids=' + ref, items => {
    if (items.length !== 1 || sourceRef(items[0]) !== ref) throw Error();
    const entries = playlist(items[0]);
    if (!entries) throw Error();
    return parse(entries);
  });
};

const episodeKey = (ref, name) => ref + ':lzm3u8:' + name;

const episodes = (input, state) => detail(input, state, entries => [{
  name: '量子 HLS',
  episodes: entries.map(({ name }) => {
    const episode = { name, url: episodeKey(input.sourceRef, name) };
    const match = /^第(\d{1,6}(?:\.\d{1,3})?)集$/.exec(name);
    if (match) episode.number = Number(match[1]);
    return episode;
  })
}]);

const resolve = (input, state) => {
  if (input.roadIndex !== 0 || !Number.isInteger(input.episodeIndex) ||
      input.episodeIndex < 0 || input.episodeIndex >= 2000 || typeof input.url !== 'string' ||
      !input.url.startsWith(episodeKey(input.sourceRef, '')) || input.url.length > 536) throw Error();
  return detail(input, state, entries => {
    const selected = entries[input.episodeIndex];
    if (!selected || input.url !== episodeKey(input.sourceRef, selected.name)) throw Error();
    return { url: selected.address, format: 'hls' };
  });
};

defineAnimeSource({ search, episodes, resolve });
