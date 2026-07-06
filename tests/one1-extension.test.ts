import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeOne1Extension } from '../src/main/domain/one1-extension';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeStatic(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'one1-static-'));
  dirs.push(dir);
  for (const f of ['manifest.json', 'adapters.js', 'content.js', 'background.js']) {
    writeFileSync(path.join(dir, f), `// ${f}\n`);
  }
  return dir;
}

describe('writeOne1Extension', () => {
  it('拷入静态文件并写入每 profile 配置(含 loopback token/profileId)', () => {
    const staticDir = fakeStatic();
    const target = mkdtempSync(path.join(tmpdir(), 'one1-ext-'));
    dirs.push(target);
    const extDir = path.join(target, 'one1-extension');
    const result = writeOne1Extension({
      extensionDir: extDir,
      staticDir,
      localApiBaseUrl: 'http://127.0.0.1:17345',
      token: 'loopback-token',
      profileId: 'p-42'
    });
    expect(result).toBe(extDir);
    for (const f of ['manifest.json', 'adapters.js', 'content.js', 'background.js', 'one1-config.js']) {
      expect(existsSync(path.join(extDir, f))).toBe(true);
    }
    const cfg = readFileSync(path.join(extDir, 'one1-config.js'), 'utf-8');
    expect(cfg).toContain('http://127.0.0.1:17345');
    expect(cfg).toContain('loopback-token');
    expect(cfg).toContain('p-42');
    expect(cfg).toContain('self.ONE1_CONFIG');
  });
});
