/**
 * 向量化调用计数器（ADR-0105 检索用量真实计数）
 *
 * 包裹底层向量函数：每次调用先递增一次尝试计数再执行底层调用，
 * 即使底层向量化失败抛出异常（被上层降级逻辑捕获）也已计入实际尝试次数。
 */
export function createEmbeddingCallCounter(
  embedFn: (query: string) => Promise<number[]>
): {
  wrapped: (query: string) => Promise<number[]>;
  count: () => number;
} {
  let attempts = 0;
  return {
    wrapped: (query: string) => {
      attempts += 1;
      return embedFn(query);
    },
    count: () => attempts,
  };
}
