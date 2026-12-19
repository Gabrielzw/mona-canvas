import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushCanvasWithImports } from "@/lib/import-media";
import { useUpdater } from "@/stores/updater";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock("@/lib/import-media", () => ({ flushCanvasWithImports: vi.fn() }));
vi.mock("@/stores/canvas", () => ({ useCanvasStore: { getState: () => ({ saveError: "磁盘已满" }) } }));

const state = useUpdater.getState;
const call = vi.mocked(invoke);
const release = { version: "1.2.3", notes: "新版", verified: false };

beforeEach(() => {
  vi.stubGlobal("document", { querySelector: vi.fn(), activeElement: null });
  vi.stubGlobal("HTMLElement", class {});
  useUpdater.setState(useUpdater.getInitialState(), true);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("deduplicates checks and lets the user retry an offline startup without a dialog", async () => {
  call.mockRejectedValueOnce("网络不可用").mockResolvedValueOnce(null);
  await Promise.all([state().check(true), state().check()]);
  expect(call).toHaveBeenCalledTimes(1);
  expect(state()).toMatchObject({ open: false, phase: "idle", error: "网络不可用" });
  await state().check();
  expect(state()).toMatchObject({ phase: "current", error: undefined });
});

it("does not interrupt an open dialog and reuses a verified download on recheck", async () => {
  vi.mocked(document.querySelector).mockReturnValueOnce({} as Element);
  call.mockResolvedValueOnce(release).mockResolvedValueOnce({ ...release, verified: true });
  await state().check(true);
  expect(state()).toMatchObject({ phase: "available", open: false });
  await state().check();
  expect(state()).toMatchObject({ phase: "ready", open: true });
});

it("allows cancellation and retry but never installs an unverified download", async () => {
  call.mockResolvedValueOnce(release);
  await state().check();
  let cancel!: () => void;
  call.mockImplementationOnce((_command, args) => new Promise((_, reject) => {
    const { progress } = args as { progress: { onmessage: (value: object) => void } };
    progress.onmessage({ downloaded: 32, total: 64 });
    cancel = () => reject("已取消下载");
  })).mockImplementationOnce(async () => cancel());
  const pending = state().download();
  expect(state().progress?.downloaded).toBe(32);
  await state().cancel();
  expect(call).toHaveBeenLastCalledWith("cancel_update_download");
  await pending;
  expect(state()).toMatchObject({ phase: "available", error: undefined, progress: undefined });
  call.mockRejectedValueOnce("签名不匹配");
  await state().download();
  await state().install();
  expect(flushCanvasWithImports).not.toHaveBeenCalled();
  expect(state()).toMatchObject({ phase: "available", error: "签名不匹配" });
  await state().download();
  expect(state().phase).toBe("ready");
});

it("blocks installation on save failure and installs only the displayed version after saving", async () => {
  call.mockResolvedValueOnce(release);
  await state().check();
  await state().download();
  vi.mocked(flushCanvasWithImports).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await state().install();
  expect(state().error).toContain("磁盘已满");
  expect(state().phase).toBe("ready");
  expect(call).not.toHaveBeenCalledWith("install_update", expect.anything());
  await state().install();
  expect(call).toHaveBeenLastCalledWith("install_update", { version: release.version });
});
