import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/openai/index.ts',
    'src/anthropic/index.ts',
    'src/gemini/index.ts',
    'src/openai-compatible/index.ts',
    'src/registry/index.ts',
  ],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'node24',
});
