import { afterEach, expect, it, vi } from "vitest";

const storage = { getItem: vi.fn(), setItem: vi.fn() };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

async function load(url: string, desktop = "1") {
  vi.resetModules();
  vi.stubEnv("LUMI_DESKTOP", desktop);
  vi.stubGlobal("window", { location: new URL(url), sessionStorage: storage });
  return (await import("./live")).base;
}

const studio = "http://127.0.0.1:3000/";
const fallback = "http://127.0.0.1:8000";

it("普通构建保持 API 配置并忽略启动参数", async () => {
  vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "http://localhost:8888/");
  expect(await load(studio + "?apiPort=9999", "0")).toBe("http://localhost:8888");
  expect(storage.setItem).not.toHaveBeenCalled();
});

it("安装版使用启动端口，切换页面后复用会话端口", async () => {
  expect(await load(studio + "?apiPort=65535")).toBe("http://127.0.0.1:65535");
  expect(storage.setItem).toHaveBeenCalledWith("lumi.desktop.apiPort", "65535");
  storage.getItem.mockReturnValue("65535");
  expect(await load(studio + "chip")).toBe("http://127.0.0.1:65535");
});

it.each(["", "0", "01", "65536", "1.5", "1e3", "-1", "9000@host", "9000&apiPort=9001"])("拒绝非法或重复端口 %s", async port => {
  expect(await load(studio + "?apiPort=" + port)).toBe(fallback);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it("拒绝非本机页面和非法会话端口", async () => {
  storage.getItem.mockReturnValue("9999@host");
  expect(await load("http://127.0.0.1.example/?apiPort=9000")).toBe(fallback);
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(await load(studio)).toBe(fallback);
});

it("会话存储不可用时仍接受有效启动端口", async () => {
  storage.setItem.mockImplementation(() => { throw new Error(); });
  expect(await load("http://localhost:3000/?apiPort=1")).toBe("http://127.0.0.1:1");
});
