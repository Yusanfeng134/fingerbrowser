import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// One1 合规风险识别 · 每 profile 内置扩展生成(仿 writeProxyAuthExtension 动态生成模式)。
// 静态资源(manifest/adapters/content/background)从打包 resources 拷入;每 profile 注入 one1-config.js。
// 注入的是 Local API loopback token(非 One1 凭证);One1 凭证只在主进程 One1DetectionService。

export interface WriteOne1ExtensionOptions {
  extensionDir: string;
  staticDir: string;
  localApiBaseUrl: string;
  token: string;
  profileId: string;
}

const STATIC_FILES = ['manifest.json', 'adapters.js', 'content.js', 'background.js'];

export function writeOne1Extension(options: WriteOne1ExtensionOptions): string {
  mkdirSync(options.extensionDir, { recursive: true });
  for (const file of STATIC_FILES) {
    copyFileSync(path.join(options.staticDir, file), path.join(options.extensionDir, file));
  }
  const config = `self.ONE1_CONFIG = ${JSON.stringify({
    baseUrl: options.localApiBaseUrl,
    token: options.token,
    profileId: options.profileId
  })};\n`;
  writeFileSync(path.join(options.extensionDir, 'one1-config.js'), config);
  return options.extensionDir;
}
