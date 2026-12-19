import { Thumbnail } from "@/components/common/Thumbnail";
import { listen } from "@tauri-apps/api/event";
import { FolderOpen, Globe, Image, Music2, Pencil, Plus, Search, Upload, X, ImagePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CardLibrary } from "@/components/panels/CardLibrary";
import type { Task } from "@/lib/ai";
import { importProjectMedia, isDesktopRuntime, pickMediaFiles } from "@/lib/ipc";
import { library, matchesAsset, type Asset } from "@/lib/library";
import { aspectRatio, createMediaNode, createNode } from "@/lib/node-factory";
import { editImages } from "@/lib/image-edit";
import { materialGraph } from "@/lib/batch";
import { useTasks } from "@/stores/tasks";
import { arrange, bounds } from "@/lib/canvas-geometry";
import { track } from "@/lib/import-media";
import { formatBytes, formatDuration } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import { useProjectStore } from "@/stores/project";
import { useSettingsStore } from "@/stores/settings";
import type { MonaNode } from "@/types/canvas";

const types = { all: "全部", favorite: "收藏", image: "图片", audio: "音频", video: "视频", text: "提示词", cards: "设定卡" };

export default function AssetsPage() {
  const project = useCanvasStore(s => s.projectId);
  const nodes = useCanvasStore(s => s.nodes);
  const cover=useCanvasStore(s=>s.cover?.assetId);
  const name = useProjectStore(s => s.activeProjectName);
  const [global, setGlobal] = useState(!project);
  const scope = global ? null : project;
  const [items, setItems] = useState<Asset[]>([]);
  const [revision, refresh] = useState(0);
  const [filter, setFilter] = useState<keyof typeof types>("all");
  const [query, setQuery] = useState("");
  const [chosen,setChosen] = useState<string[]>([]);
  const [batch,setBatch] = useState(false);
  const [ratio,setRatio] = useState("16:9");
  const [prompt,setPrompt] = useState("");
  const [kind,setKind] = useState<"image"|"video">("image");
  const [drag,setDrag] = useState<{x:number;y:number;ids:string[];active:boolean}>();
  const [editing, edit] = useState<Asset | "new">();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const desktop = isDesktopRuntime();
  const page = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void library.list(scope).then(rows => { if (active) setItems(rows); })
      .catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [scope, revision, desktop]);
  useEffect(() => {
    if (!scope || !desktop) return;
    const listener = listen<Task>("task-changed", ({ payload }) => {
      if (payload.projectId === scope && payload.status === "succeeded") refresh(x => x + 1);
    });
    return () => { void listener.then(off => off()); };
  }, [scope, desktop]);

  const titles = new Map(nodes.map(n => [n.id, n.data.title]));
  const source = (a: Asset) => a.meta.nodeId ? titles.get(a.meta.nodeId) ?? a.meta.nodeId : "";
  const shown = items.filter(a => (filter === "all" || filter === a.kind || (filter === "favorite" && a.meta.favorite)) && matchesAsset(a, query, source(a)));
  const selectedItems = chosen.flatMap(id=>items.find(a=>a.id===id) ?? []);
  const imagesOnly = selectedItems.every(a=>a.kind==="image");
  const videoOnly = selectedItems.some(a=>a.kind==="video" || a.kind==="audio");

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); refresh(x => x + 1); }
  }

  async function upload() {
    const files = await pickMediaFiles("all", true);
    if (!files.length) return;
    const failures: string[] = [];
    for (const file of files) {
      try { await (scope ? importProjectMedia(scope, file) : library.global(file)); }
      catch (err) { failures.push(String(err)); }
    }
    setFilter("all"); setQuery("");
    setNotice(`已导入 ${files.length - failures.length} 个素材`);
    if (failures.length) setError(`${failures.length} 个失败：${failures[0]}`);
  }

  async function makeNode(asset:Asset,project:string) {
    const { x, y, zoom } = useCanvasStore.getState().viewport;
    const position = { x: (window.innerWidth / 2 - x) / zoom - 130, y: (window.innerHeight / 2 - y) / zoom - 120 };
    let node: MonaNode;
    if (asset.kind === "text") {
      node = createNode("text", position);
      node.data = { title: asset.name, text: asset.content ?? "" };
    } else {
      const media = global ? await library.transfer(project, asset.id, false) : {
        assetId: asset.id, kind: asset.kind, name: asset.name, filePath: asset.filePath!,
        thumbPath: asset.thumbPath, width: asset.meta.width ?? null, height: asset.meta.height ?? null,
        sizeBytes: asset.meta.sizeBytes ?? 0, durationSec: asset.meta.durationSec,
      };
      node = createMediaNode(media, position);
    }
    return node;
  }

  async function addAssets(ids:string[]) {
    if(!project || !ids.length) return;
    const batch:MonaNode[]=[];
    for(const id of ids){
      const asset=items.find(a=>a.id===id);
      if(asset) batch.push(await makeNode(asset,project));
    }
    if(!batch.length)return;
    const state = useCanvasStore.getState();
    if (state.projectId !== project || useSettingsStore.getState().activeView !== "assets") return;
    const selected = state.nodes.filter(n => n.selected);
    const target = selected.length === 1 ? selected[0] : undefined;
    const node=batch[0];
    if(batch.length>1) {
      const grid=arrange(batch,"网格",false);
      const added=arrange([...state.nodes.map(n=>({...n,selected:false})),...grid.map(n=>({...n,selected:true}))],"避让重叠",true).slice(state.nodes.length);
      state.addNodes(added);
      const boxes=added.map(bounds);
      const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y));
      const w=Math.max(...boxes.map(b=>b.x+b.width))-x,h=Math.max(...boxes.map(b=>b.y+b.height))-y;
      const zoom=Math.max(0.2,Math.min(1,(window.innerWidth-120)/w,(window.innerHeight-260)/h));
      state.setViewport({x:window.innerWidth/2-(x+w/2)*zoom,y:(window.innerHeight-48)/2-(y+h/2)*zoom,zoom},true);
    }
    else if (target && target.type === node.type && !target.data.assetId && target.type !== "text") state.setMediaNode(target.id, node);
    else {
      while (state.nodes.some(n => n.position.x === node.position.x && n.position.y === node.position.y)) {
        node.position.x += 40; node.position.y += 32;
      }
      state.addNodes([node]);
    }
    useSettingsStore.getState().setActiveView("canvas");
  }

  async function processBatch(action:"crop"|"create"|"review") {
    if(!project || !selectedItems.length) return;
    const inputs: MonaNode[]=[];
    for(const asset of selectedItems) inputs.push(await makeNode(asset,project));
    const state = useCanvasStore.getState();
    if(state.projectId!==project || useSettingsStore.getState().activeView!=="assets") return;
    if(action==="crop") {
      const cropped=await editImages(project,inputs.map(n=>String(n.data.assetId)),{type:"centerCrop",ratio:aspectRatio(ratio)!});
      setGlobal(false);setItems([]);setQuery("");setFilter("image");
      setNotice(`已将 ${cropped.length} 张裁剪副本保存到项目素材，已选中，可继续套用提示词。`);
      setChosen(cropped.map(m=>m.assetId));
      return;
    }
    const graph=materialGraph(state.nodes,inputs,videoOnly?"video":kind,prompt.trim());
    state.insertWorkflow(graph,true);
    const box=bounds(graph.nodes[0]);
    const zoom=Math.min(1,(window.innerWidth-120)/box.width,(window.innerHeight-230)/box.height);
    state.setViewport({x:window.innerWidth/2-(box.x+box.width/2)*zoom,y:100-box.y*zoom,zoom},true);
    if(action==="review") useTasks.setState({review:{project, ids:graph.nodes.filter(n=>n.type==="group").map(n=>n.id)}});
    useSettingsStore.getState().setActiveView("canvas");
  }
  const draft = editing === "new" ? undefined : editing;
  return <div ref={page} className="h-full overflow-y-auto px-6 py-8"
    onPointerMove={e=>{
      if(drag&&!drag.active&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>6)setDrag({...drag,active:true});
    }}
    onPointerCancel={()=>setDrag(undefined)}
    onPointerUp={e=>{
      if(drag?.active&&document.elementFromPoint(e.clientX,e.clientY)?.closest("[data-asset-drop]"))
        void perform(()=>track(addAssets(drag.ids)));
      setDrag(undefined);
    }}>
    {drag?.active&&<div data-asset-drop className="fixed inset-y-16 right-4 z-40 grid w-52 place-items-center rounded-3xl border-2 border-dashed border-foreground bg-card shadow-lg hover:bg-accent">
      加入画布 · {drag.ids.length}
    </div>}
    <div className="mx-auto flex max-w-6xl flex-col gap-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold">素材库</h1>
          <p className="mt-1 text-muted-foreground">{global ? "跨项目复用角色、场景和提示词。加入画布时会在项目内保存副本。" : "导入素材、生成结果与抽帧图片自动归档，保留每次输出。"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!!chosen.length&&<>
            <Button size="sm" variant="outline" className="rounded-full" disabled={busy} onClick={()=>{setChosen([]);setBatch(false);}}>取消选择</Button>
            <Button size="sm" variant="outline" className="rounded-full" disabled={busy} onClick={()=>setBatch(!batch)}>批量处理</Button>
            <Button size="sm" disabled={busy} className="rounded-full" onClick={()=>void perform(()=>track(addAssets(chosen)))}>加入画布 · {chosen.length}</Button>
            {!global && project && <Button size="sm" variant="outline" disabled={busy} className="rounded-full" onClick={()=>void perform(async()=>{
              for(const id of chosen)await library.transfer(project,id,true);
              setNotice(`已复制 ${chosen.length} 项到全局资产`);setChosen([]);
            })}>复制到全局</Button>}
          </>}
          {global && <Button className="rounded-full" variant="outline" size="sm" disabled={!desktop || busy} onClick={() => edit("new")}><Plus />提示词</Button>}
          <Button className="rounded-full" size="sm" disabled={!desktop || busy} onClick={() => void perform(upload)}><Upload />{busy ? "处理中…" : "导入本地素材"}</Button>
        </div>
      </div>
      {batch && !!chosen.length && <fieldset disabled={busy || selectedItems.length!==chosen.length} className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <strong>已选 {chosen.length} 项</strong>
          {imagesOnly && <>
            <select aria-label="统一裁剪画幅" className="node-field font-mono" value={ratio} onChange={e=>setRatio(e.target.value)}>
              {["16:9","9:16","1:1","4:3","3:4"].map(r=><option key={r}>{r}</option>)}
            </select>
            <button className="version-action border" disabled={chosen.length>12} onClick={()=>void perform(()=>track(processBatch("crop")))}>统一居中裁剪</button>
            <span className="text-muted-foreground">最多 12 张，保留原图，副本存入项目。</span>
          </>}
        </div>
        <textarea className="node-field w-full" placeholder="为每份素材套用同一提示词，例如：雨夜街景，缓慢推进…" value={prompt} onChange={e=>setPrompt(e.target.value)}/>
        <div className="flex items-center gap-3">
          <select aria-label="生成类型" className="node-field" disabled={videoOnly} value={videoOnly?"video":kind} onChange={e=>setKind(e.target.value as "image"|"video")}>
            <option value="image">生成图片</option><option value="video">生成视频</option>
          </select>
          <span className="mr-auto text-muted-foreground">每份素材创建一组节点，提交前可逐项检查。</span>
          <button className="version-action border" disabled={!prompt.trim()} onClick={()=>void perform(()=>track(processBatch("create")))}>套用到画布</button>
          <button className="node-primary" disabled={!prompt.trim()} onClick={()=>void perform(()=>track(processBatch("review")))}>检查并运行</button>
        </div>
      </fieldset>}
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex rounded-full border bg-muted p-1">
          {[false,true].map(g => <button key={String(g)} disabled={busy || (!project && !g)} aria-pressed={global === g}
            className="max-w-56 truncate rounded-full px-4 py-2 text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground disabled:opacity-50"
            onClick={() => {
              if (g === global) return;
              setGlobal(g); setItems([]); setChosen([]); edit(undefined); setQuery(""); setFilter("all"); setError(""); setNotice("");
            }}>{g ? "全局资产" : `项目素材 · ${name ?? "请先打开项目"}`}</button>)}
        </div>
        {Object.entries(types).filter(([key]) => global ? key !== "favorite" : key !== "text" && key !== "cards").map(([key,label]) =>
          <button key={key} className="rounded-full px-3 py-1.5 hover:bg-muted aria-pressed:bg-accent" aria-pressed={filter === key}
            onClick={() => setFilter(key as keyof typeof types)}>{label}</button>)}
        <label className="flex items-center gap-2 rounded-full border bg-card px-3 py-2">
          <Search size={14} className="text-muted-foreground" />
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} className="w-44 outline-none" placeholder="名称、来源节点或 #标签" />
        </label>
      </div>
      {editing && <form key={draft?.id ?? "new"} className="grid grid-cols-[1fr_1fr_auto_auto] gap-2 rounded-2xl border bg-card p-4"
        onSubmit={e => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const label = String(form.get("name")).trim();
          const tags = String(form.get("tags")).split(/[\s,，、]+/);
          void perform(async () => {
            if (draft && draft.kind !== "text") await library.edit(scope, draft.id, label, tags);
            else await library.snippet(draft?.id ?? null, label, tags, String(form.get("content")));
            edit(undefined); setNotice("已保存");
          });
        }}>
        <input autoFocus required name="name" maxLength={255} className="node-field" placeholder="素材名称" defaultValue={draft?.name} />
        <input name="tags" className="node-field" placeholder="标签，用空格或逗号分隔，如 角色、场景" defaultValue={draft?.tags.join(" ")} />
        <Button className="rounded-full" size="sm" disabled={busy}>保存</Button>
        <Button type="button" className="rounded-full" size="icon-sm" variant="ghost" title="取消" onClick={() => edit(undefined)}><X /></Button>
        {(!draft || draft.kind === "text") && <textarea required name="content" className="node-field col-span-full min-h-20" placeholder="常用提示词片段" defaultValue={draft?.content ?? ""} />}
      </form>}
      {notice && <p role="status" className="text-success">{notice}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {global && desktop && (filter === "all" || filter === "cards") && <CardLibrary items={items} query={query} only={filter === "cards"}/>}
      {filter !== "cards" && !shown.length && <p className="rounded-3xl border border-dashed p-16 text-center text-muted-foreground">
        {!desktop ? "请在桌面端管理本地素材" : items.length ? "没有匹配项，试试其他关键词或类型" : "暂无素材，点击「导入本地素材」添加图片、音频或视频"}</p>}
      <div className="columns-3 gap-4 lg:columns-4">
        {shown.map(a => <article key={a.id} className={`mb-4 flex min-w-0 break-inside-avoid flex-col overflow-hidden rounded-2xl border bg-card ${chosen.includes(a.id)?"border-foreground":""}`}>
          <div className={`relative flex min-h-28 items-center justify-center overflow-hidden bg-muted select-none ${project?"cursor-grab":""}`}
            onPointerDown={e=>{
              if(busy||!project||e.button!==0||e.target instanceof HTMLInputElement)return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({x:e.clientX,y:e.clientY,ids:chosen.includes(a.id)?chosen:[a.id],active:false});
            }}>
            {a.kind === "text" ? <p className="line-clamp-4 px-4 leading-relaxed break-all whitespace-pre-wrap">{a.content}</p>
              : a.kind === "audio" ? <Music2 className="text-muted-foreground" />
              : a.thumbPath ? <Thumbnail draggable={false} path={a.thumbPath} loading="lazy" className="max-h-96 w-full object-contain" alt={a.name} />
                : <Image className="text-muted-foreground" />}
            <span className="absolute top-2 left-2 rounded-full bg-media/75 px-2 py-1 text-[10px] text-media-foreground">{types[a.kind]}</span>
            {project && <input type="checkbox" aria-label={`选择 ${a.name}`} checked={chosen.includes(a.id)} disabled={busy}
              onChange={e=>setChosen(e.target.checked?[...chosen,a.id]:chosen.filter(id=>id!==a.id))}
              className="absolute top-3 right-3 size-4 accent-foreground"/>}
          </div>
          <div className="flex flex-1 flex-col gap-2 p-3">
            <h3 title={a.name} className="truncate font-display text-sm font-medium">{a.name}</h3>
            <p className="truncate text-[11px] text-muted-foreground">{source(a) ? `来自 ${source(a)} · ` : ""}
              <span className="font-mono tabular-nums">{[formatDuration(a.meta.durationSec), formatBytes(a.meta.sizeBytes), new Date(a.createdAt).toLocaleString()].filter(Boolean).join(" · ")}</span>
            </p>
            <div className="flex flex-wrap gap-1">{a.tags.map(tag =>
              <button key={tag} className="max-w-full truncate rounded-full bg-muted px-2 py-1 text-[11px]" onClick={() => setQuery(`#${tag}`)}>#{tag}</button>)}</div>
            <div className="mt-auto flex items-center gap-1">
              <Button size="xs" className="mr-auto rounded-full" disabled={!project || busy} onClick={() => void perform(() => track(addAssets([a.id])))}>
                {project ? "加入画布" : "请先打开项目"}</Button>
              {!global && project && <Button size="icon-xs" variant="ghost" title="复制为全局资产" className="rounded-full" disabled={busy}
                onClick={() => void perform(async () => { await library.transfer(project, a.id, true); setNotice(`已将「${a.name}」复制到全局资产`); })}><Globe /></Button>}
              {scope && a.thumbPath && <Button size="icon-xs" variant={cover===a.id?"secondary":"ghost"} title={cover===a.id?"恢复自动封面":"设为项目封面"} aria-pressed={cover===a.id} className="rounded-full" disabled={busy}
                onClick={()=>void perform(async()=>{
                  const state=useCanvasStore.getState();
                  if(state.projectId!==scope)return;
                  useCanvasStore.setState({cover:cover===a.id?undefined:{assetId:a.id,thumbPath:a.thumbPath!}});
                  state.scheduleSave();
                  if(!await state.saveNow())throw Error("项目封面保存失败");
                  setNotice(cover===a.id?"已恢复自动封面":"已设为项目封面");
                })}><ImagePlus/></Button>}
              <Button size="icon-xs" variant="ghost" title="编辑名称和标签" className="rounded-full" disabled={busy} onClick={() => {
                edit(a); page.current?.scrollTo({ top: 0 });
              }}><Pencil /></Button>
              {a.filePath && <Button size="icon-xs" variant="ghost" title="在资源管理器中显示" className="rounded-full"
                onClick={() => void library.reveal(scope, a.id).catch(e => setError(String(e)))}><FolderOpen /></Button>}
            </div>
          </div>
        </article>)}
      </div>
    </div>
  </div>;
}
