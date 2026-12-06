import { describe, expect, it } from 'vitest';

describe('@xiaolu-agent/tools 构建产物', () => {
  it('入口文件可按 exports 映射的路径加载', async () => {
    const entryModule = await import('../dist/index.js');

    expect(entryModule).toBeDefined();
  });
});
