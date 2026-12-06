/**
 * token 用量的归一形状。
 * inputTokens 是含缓存的输入总量，cacheReadTokens 与 cacheWriteTokens 是其中的子集；
 * outputTokens 是含思考的输出总量，reasoningTokens 是其中的子集。
 */
export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
}
