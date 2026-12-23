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

const list = (data, field) => {
  if (!Array.isArray(data.items) || data.items.length > 2000) throw Error();
  return data.items.map(item => {
    const name = item.title;
    if (typeof name !== 'string' || !name.trim() || name.length > 512 || /[\x00-\x1f\x7f]/.test(name)) throw Error();
    return { name: name.trim(), [field]: identifier(item.id) };
  });
};

const search = (input, state) => {
  const keyword = input.keyword.trim();
  if (!keyword) throw Error();
  return read(input, state, '/search?q=' + __urlEncode(keyword), data => list(data, 'sourceRef'));
};

// 分集与解析的 JSON 由本示例约定。只用校验过的稳定标识组装路径。
const episodes = (input, state) =>
  read(input, state, '/episodes/' + identifier(input.sourceRef), data => list(data, 'episodeId'));

const resolve = (input, state) => {
  const path = '/media/' + identifier(input.sourceRef) + '/' + identifier(input.episodeId);
  return read(input, state, path, data => {
    if (data.playlist !== path + '.m3u8') throw Error();
    return { url: origin + data.playlist, isHls: true };
  });
};

defineAnimeSource({ search, episodes, resolve });
