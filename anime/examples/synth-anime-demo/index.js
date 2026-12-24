// 只使用合成接口。每步由宿主重新加载脚本，跨步状态只保留处理阶段。
const origin = 'https://anime.example.invalid';
const read = (input, state, path, parse) => {
  const uri = origin + path;
  if (state === null) {
    return { type: 'NeedHttp', plan: { method: 'GET', uri }, continuation: { step: 'read' } };
  }
  const response = input.response;
  if (state.step !== 'read' || response.status !== 200 || response.uri !== uri) throw Error();
  return { type: 'Done', value: parse(JSON.parse(response.body)) };
};

const identifier = value => {
  if (typeof value !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(value)) throw Error();
  return value;
};

const list = (data, convert) => {
  if (!Array.isArray(data.items) || data.items.length > 2000) throw Error();
  return data.items.map((item, index) => {
    const name = item.title;
    if (typeof name !== 'string' || !name.trim() || name.length > 512 || /[\x00-\x1f\x7f]/.test(name)) throw Error();
    return convert(name.trim(), identifier(item.id), index);
  });
};

const search = (input, state) => {
  const keyword = input.keyword.trim();
  if (!keyword) throw Error();
  return read(input, state, '/search?q=' + __urlEncode(keyword), data =>
    list(data, (name, sourceRef) => ({ name, sourceRef })));
};

// 合成接口仅有一条线路，分集按 ep1、ep2 依次排列。url 在选集时只传递分集键。
const episodeKey = index => {
  if (!Number.isInteger(index) || index < 0 || index >= 2000) throw Error();
  return 'ep' + (index + 1);
};

const episodes = (input, state) =>
  read(input, state, '/episodes/' + identifier(input.sourceRef), data => {
    const items = list(data, (name, url, index) => {
      if (url !== episodeKey(index)) throw Error();
      return { name, url, number: index + 1 };
    });
    return items.length ? [{ name: '主线路', episodes: items }] : [];
  });

const resolve = (input, state) => {
  if (input.roadIndex !== 0 || input.url !== episodeKey(input.episodeIndex)) throw Error();
  const path = '/media/' + identifier(input.sourceRef) + '/' + input.url;
  return read(input, state, path, data => {
    if (data.playlist !== path + '.m3u8') throw Error();
    return { url: origin + data.playlist, format: 'hls' };
  });
};

defineAnimeSource({ search, episodes, resolve });
