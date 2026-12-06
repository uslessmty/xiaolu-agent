import { describe, expect, it } from 'vitest';

describe('@xiaolu-agent/models 构建产物', () => {
  it('根入口与五个子路径都可按 exports 映射加载', async () => {
    await expect(import('../dist/index.js')).resolves.toBeDefined();
    await expect(import('../dist/openai/index.js')).resolves.toBeDefined();
    await expect(import('../dist/anthropic/index.js')).resolves.toBeDefined();
    await expect(import('../dist/gemini/index.js')).resolves.toBeDefined();
    await expect(import('../dist/openai-compatible/index.js')).resolves.toBeDefined();
    await expect(import('../dist/registry/index.js')).resolves.toBeDefined();
  });
});
