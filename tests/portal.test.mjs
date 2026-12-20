import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Script } from 'node:vm';

const read = name => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');
const page = read('index.html');
const envelope = JSON.parse(read('catalog.json'));
const payload = Buffer.from(envelope.signed, 'base64url');
const signer = envelope.signers.find(key => envelope.signatures.some(sig => sig.keyId === key.keyId));

test('签名目录、公钥指纹和添加链接一致', () => {
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: signer.publicKey }, format: 'jwk' });
  const signature = envelope.signatures.find(sig => sig.keyId === signer.keyId);
  const message = Buffer.concat([Buffer.from('SXD1-mangaplugin\n'), payload]);
  assert.ok(verify(null, message, key, Buffer.from(signature.sig, 'base64url')));
  const hash = createHash('sha256').update(Buffer.from(signer.publicKey, 'base64url')).digest('hex').toUpperCase();
  assert.ok(page.includes(hash.match(/.{8}/g).join(' ')));
  const link = new URL(page.match(/href="(superxd-manga:\/\/add-repo\?[^"]+)"/)[1].replaceAll('&amp;', '&'));
  assert.equal(link.searchParams.get('fingerprint'), hash);
  assert.match(link.searchParams.get('url'), /^https:\/\/.+\/catalog\.json$/);
});

test('单文件门户使用已发布包，内联脚本可编译', () => {
  assert.doesNotMatch(page, /<script[^>]+src=|<link[^>]+stylesheet|\{\{[a-z.]+\}\}/i);
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  new Script(scripts[0][1]);
  const items = JSON.parse(scripts[0][1].match(/const packages = (.+);/)[1]);
  const plugins = JSON.parse(payload).plugins.filter(p => !p.withdrawn);
  assert.equal(items.length, plugins.length);
  for (const plugin of plugins) {
    const item = items.find(row => row.id === plugin.id);
    for (const field of ['version', 'sha256', 'size', 'url']) assert.equal(item[field], plugin[field]);
    assert.ok(item.network.length && item.ratings.length && item.languages.length);
  }
});
