/**
 * 验证脚本共用工具：
 * - createChecks：记录断言结果，失败时以非零退出码结束
 * - ensureDevServer：复用已运行的 Vite 服务器，或自动启动一个（便于 CI 独立运行）
 */

export function createChecks() {
  let passed = 0;
  const failures = [];

  function record(ok, name, detail) {
    if (ok) {
      passed++;
      return;
    }
    const message = detail ? `${name}：${detail}` : name;
    failures.push(message);
    console.error(`  ✗ ${message}`);
  }

  const check = (name, condition, detail = "") => record(Boolean(condition), name, detail);
  const eq = (name, actual, expected) =>
    record(
      Object.is(actual, expected),
      name,
      `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
    );
  const deepEq = (name, actual, expected) =>
    record(
      JSON.stringify(actual) === JSON.stringify(expected),
      name,
      `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
    );

  function finish() {
    console.log(`\n检查结果：${passed} 通过，${failures.length} 失败`);
    if (failures.length) process.exitCode = 1;
    return failures.length === 0;
  }

  return { check, eq, deepEq, finish };
}

export const DEV_SERVER_URL = "http://127.0.0.1:5173/";

export async function ensureDevServer(url = DEV_SERVER_URL) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (response.ok) return { url, external: true, close: async () => {} };
  } catch {
    // 未运行：下面启动一个
  }

  const { createServer } = await import("vite");
  const server = await createServer({
    logLevel: "error",
    server: { port: 5173, host: "127.0.0.1", strictPort: true },
  });
  await server.listen();
  return {
    url,
    external: false,
    close: async () => {
      await server.close();
    },
  };
}
