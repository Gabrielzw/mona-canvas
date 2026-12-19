import { expect, test } from "vitest";
import { currentBatch, elapsedTime, taskHint, type Output, type Task } from "@/lib/ai";
import { frameIndex, versionImpact } from "@/lib/versions";
import { createNode } from "@/lib/node-factory";
import type { Storyboard } from "@/types/canvas";

test("乱序完成与第三张重试后，按原格位展示每张最新结果", () => {
  const task = (id: string, slot: number, status: Task["status"], batch = "group") =>
    ({ id, status, batch: { id: batch, slot, count: 4 } }) as Task;
  const tasks = [task("retry",2,"polling"),task("four",3,"succeeded"),task("failed",2,"failed"),
    task("two",1,"succeeded"),task("one",0,"succeeded"),task("old",0,"failed","old")];
  expect(currentBatch(tasks,tasks[0]).map(t => t.id)).toEqual(["one","two","retry","four"]);
});

test("项目副本的输出与素材编号不同，移除前仍可列出引用和受影响的下游", () => {
  const pos = { x: 0, y: 0 };
  const input = createNode("videoInput",pos);
  input.data.assetId = "asset";
  const frame = createNode("frame",pos);
  const board: Storyboard = { portrait:false,narration:null,shots:[
    { id:"shot",assetId:"asset",start:0,end:null,muted:false },
  ] };
  const o = { id:"output",assetId:"asset",nodeId:"video",active:true,filePath:"a.mp4" } as Output;
  const edges = [{ id:"edge",source:"video",target:frame.id }];
  expect(versionImpact(o,[input,frame],edges,board)).toEqual(["节点「视频」","节点「抽帧」","分镜 1"]);
  expect(versionImpact({...o,active:false},[input,frame],edges,board)).toEqual(["节点「视频」","分镜 1"]);
});

test("不等间隔视频按实际帧时间定位，末帧与浮点边界不偏移", () => {
  const times = [0,0.041,0.081,0.213,0.25];
  expect([0,0.04099999,0.18,0.213,0.4].map(t => frameIndex(times,t))).toEqual([0,1,2,3,4]);
});

test("错误语义优先于 HTTP 通用分类，耗时在任务结束时停止", () => {
  expect(taskHint("HTTP 429 · 余额不足")).toContain("余额");
  expect(taskHint("HTTP 403 · 内容审核未通过")).toContain("提示词");
  expect(taskHint("HTTP 401")).toContain("设置");
  expect(taskHint("HTTP 429")).toContain("稍后");
  expect(taskHint("timeout")).toContain("查询原任务");
  const task = { createdAt: "2026-01-01T10:00:00Z", finishedAt: "2026-01-01T10:01:23Z" } as Task;
  expect(elapsedTime(task,Date.parse("2026-01-01T11:00:00Z"))).toBe("01:23");
});
