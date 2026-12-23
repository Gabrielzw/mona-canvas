use super::*;
use crate::{config::initialize_data_paths, providers::settings::Settings};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use uuid::Uuid;

struct Fixture {
    paths: DataPaths,
    db: Database,
    project: String,
}

#[test]
fn paged_tasks_isolate_projects_and_retain_the_selected_version() {
    let f = Fixture::new();
    let db = &f.db;
    let other = db.create_project("其他项目").unwrap().id;
    let make = |project: &str| {
        let plans = graph::plan(&f.graph(), "llm", false, &Settings::default(), &[]).unwrap();
        db.enqueue(project, &plans, None).unwrap();
        plans.into_iter().next().unwrap()
    };
    let mut first = String::new();
    for i in 0..31 {
        let p = make(&f.project);
        db.finish(&db.task(&p.id).unwrap(), &p.job, "", "", None, Some("结果"))
            .unwrap();
        if i == 0 {
            first = p.id;
        }
    }
    db.select_output(&f.project, &first).unwrap();
    let recent = db.output_page(&f.project, None, 8, None).unwrap();
    assert_eq!(recent.len(), 9);
    assert_eq!((recent[0].total, recent[0].ordinal), (31, 31));
    assert_eq!(recent[8].id, first);
    assert!(recent[8].active);
    let pending = make(&other);
    db.set_paused(&other, true).unwrap();
    let failed = make(&f.project);
    db.stop(&failed.id, Some("网络异常"), false).unwrap();
    assert_eq!(db.task_page(None, "all", 0).unwrap().rows.len(), 30);
    let page = db.task_page(Some(&f.project), "all", 1).unwrap();
    assert_eq!((page.total, page.rows.len()), (32, 2));
    assert_eq!(page.rows[1].id, first);
    let active = db.task_page(None, "active", 0).unwrap();
    assert_eq!(active.total, 1);
    assert_eq!(active.rows[0].id, pending.id);
    assert!(active
        .projects
        .iter()
        .any(|p| p.id == other && p.paused && p.active == 1 && p.failed == 0));
    assert_eq!(
        db.task_page(Some(&f.project), "failed", 0).unwrap().total,
        1
    );
    assert!(db.retry_selected(&other, &[failed.id.clone()]).is_err());
    let retried = db.retry(&failed.id, false).unwrap();
    assert_eq!(db.task_page(None, "failed", 0).unwrap().total, 0);
    assert!(db.task(&failed.id).unwrap().superseded);
    let canvas = db.canvas_tasks(&f.project).unwrap();
    assert_eq!(canvas.len(), 1);
    assert_eq!(canvas[0].id, retried);
    db.stop(&retried, Some("失败"), false).unwrap();
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE tasks SET input_json=json_set(input_json,'$.archived',1) WHERE id=?1",
            [&retried],
        )
        .unwrap();
    assert!(db.retry(&retried, false).is_err());
    assert!(db.retry_selected(&f.project, &[retried]).is_err());
    assert_eq!(db.task_page(None, "failed", 0).unwrap().total, 0);
}

#[test]
fn workflow_uses_frozen_inputs_and_stops_invalidation_at_locks() {
    let f = Fixture::new();
    let db = &f.db;
    let raw = f.graph();
    let plans = graph::plan(&raw, "llm", true, &Settings::default(), &[]).unwrap();
    db.enqueue(&f.project, &plans, None).unwrap();
    for p in &plans {
        let file = f.paths.cache_dir.join(&p.id);
        std::fs::write(&file, b"test").unwrap();
        db.finish(
            &db.task(&p.id).unwrap(),
            &p.job,
            "p",
            file.to_str().unwrap(),
            None,
            None,
        )
        .unwrap();
    }
    let review = |doc: &str| {
        graph::review(
            doc,
            &[Settings::default()],
            &db.outputs(&f.project).unwrap(),
            &[],
        )
        .unwrap()
    };
    assert!(review(&raw).states.values().all(|s| *s == "fresh"));
    db.save_project_canvas(&f.project, &raw, "{}", 1, None)
        .unwrap();
    let previous = db.read_outputs(&f.project, true).unwrap();
    let changed = raw.replace("写风景", "画海岸");
    assert_eq!(review(&changed).states["video"], "waiting");
    let image = &plans[1].id;
    db.lock_output(&f.project, image, true).unwrap();
    let r = review(&changed);
    assert_eq!(r.states["image"], "locked");
    assert_eq!(r.states["video"], "fresh");
    assert!(db.remove_output(&f.project, image).is_err());
    let again = graph::plan(
        &raw,
        "image",
        false,
        &Settings::default(),
        &db.outputs(&f.project).unwrap(),
    )
    .unwrap();
    assert!(db.enqueue(&f.project, &again, None).is_err());
    let downstream = graph::plan(&raw, "video", false, &Settings::default(), &previous).unwrap();
    assert!(db
        .enqueue_checked(&f.project, &downstream, None, Some((&raw, &previous)))
        .is_err());
    assert!(db.tasks(None).unwrap().is_empty());
    db.lock_output(&f.project, image, false).unwrap();
    db.enqueue(&f.project, &again, None).unwrap();
    assert!(db.lock_output(&f.project, image, true).is_err());
    let p = &again[0];
    db.finish(
        &db.task(&p.id).unwrap(),
        &p.job,
        "p",
        f.paths.cache_dir.join(image).to_str().unwrap(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(review(&raw).states["video"], "changed");
    let queue = Queue::start(db.clone(), f.paths.clone(), |_| {}).unwrap();
    queue.set_paused(&f.project, true).unwrap();
    let revision = queue.review(&f.project).unwrap().revision;
    db.select_output(&f.project, image).unwrap();
    let error = queue
        .run_group(&f.project, &["video".into()], false, Some(&revision))
        .unwrap_err();
    assert!(error.to_string().contains("清单已变化"));
    assert_eq!(db.tasks(Some(&f.project)).unwrap().len(), 4);
}

#[test]
fn busy_workspace_defers_migration_and_cannot_duplicate_a_claim() {
    use crate::{config::open_data_paths, workspace};
    let f = Fixture::new();
    let root = &f.paths.data_root;
    let parent = std::env::temp_dir().join(format!("mona-target-{}", Uuid::new_v4()));
    std::fs::create_dir(&parent).unwrap();
    let (_, running) = open_data_paths(root.clone()).unwrap();
    let plans = graph::plan(&f.graph(), "llm", false, &Settings::default(), &[]).unwrap();
    f.db.enqueue(&f.project, &plans, None).unwrap();
    let dest = workspace::schedule(root, root, Some(parent.clone()))
        .unwrap()
        .unwrap();
    assert!(open_data_paths(root.clone()).is_err());
    assert!(!dest.exists());
    assert_eq!(workspace::pending(root).unwrap().as_ref(), Some(&dest));
    assert!(f.db.claim(&plans[0].id).unwrap());
    drop(running);
    let (paths, migrated) = open_data_paths(root.clone()).unwrap();
    assert_eq!(paths.data_root, dest);
    assert!(open_data_paths(root.clone()).is_err());
    assert!(workspace::pending(root).unwrap().is_none());
    // On later switches, the bootstrap directory and the busy source differ.
    let next_parent = parent.join("next");
    std::fs::create_dir(&next_parent).unwrap();
    let next = workspace::schedule(root, &dest, Some(next_parent))
        .unwrap()
        .unwrap();
    assert!(open_data_paths(root.clone()).is_err());
    assert!(!next.exists());
    assert_eq!(workspace::pending(root).unwrap(), Some(next));
    let db = Database::open(&paths.db_path).unwrap();
    db.recover().unwrap();
    assert!(!db.claim(&plans[0].id).unwrap());
    drop(db);
    drop(migrated);
    std::fs::remove_dir_all(parent).unwrap();
}

#[test]
fn cards_freeze_project_overrides_and_check_limits_before_submission() {
    use crate::db::cards::Card;
    let f = Fixture::new();
    let image = f.paths.cache_dir.join("front.png");
    image::RgbImage::new(8, 4).save(&image).unwrap();
    let global = crate::media::import_media(&f.paths, &f.db, None, &image, None, None).unwrap();
    let mut card = Card {
        id: String::new(),
        kind: "角色".into(),
        name: "林小雨".into(),
        description: "短发".into(),
        outfit: "蓝衣".into(),
        images: [Some("other-project".into()), None, None],
    };
    assert!(f.db.save_card(card.clone()).is_err());
    card.images[0] = Some(global.asset_id.clone());
    f.db.save_card(card.clone()).unwrap();
    assert!(f.db.save_card(card).is_err());
    let cards = f.db.cards().unwrap();
    let mut graph = json!({"nodes":[
        {"id":"text","type":"text","data":{"text":"@林小雨 站在街上，@林小雨 回头。"}},
        {"id":"i","type":"image","data":{"cardUses":{(cards[0].id.clone()):{"outfit":"黄雨衣"}}}},
        {"id":"v","type":"video","data":{"duration":"4","prompt":"推进"}}
    ],"edges":[{"source":"text","target":"i"},{"source":"text","target":"v"},{"source":"i","target":"v","targetHandle":"first"}]});
    let mut settings = Settings::default();
    let plan = |canvas: &Value, s: &Settings| {
        graph::plan_scope(
            &canvas.to_string(),
            &["i".into(), "v".into()],
            false,
            s,
            &[],
            &cards,
        )
    };
    let jobs = plan(&graph, &settings).unwrap();
    assert!(matches!(&jobs[0].job.reference,Some(MediaSource::Global(id)) if id==&global.asset_id));
    assert_eq!(jobs[0].job.card_context.matches("黄雨衣").count(), 1);
    assert!(jobs[1].job.card_context.contains("蓝衣"));
    assert!(jobs[1].job.references.is_empty());
    assert!(matches!(&jobs[1].job.first,Some(MediaSource::Output(id)) if id==&jobs[0].id));
    settings.reference_limits.insert(settings.image.clone(), 0);
    assert!(plan(&graph, &settings).is_err());
    graph["nodes"][1]["data"]["cardUses"][&cards[0].id]["image"] = json!(-1);
    assert!(plan(&graph, &settings).unwrap()[0].job.reference.is_none());
    assert!(f.db.tasks(None).unwrap().is_empty());
}

#[test]
fn pause_stops_only_new_submissions_and_retry_relinks_only_selected_failures() {
    let f = Fixture::new();
    let db = &f.db;
    let jobs = graph::plan(&f.graph(), "llm", true, &Settings::default(), &[]).unwrap();
    db.enqueue(&f.project, &jobs, None).unwrap();
    let (a, b, c) = (&jobs[0].id, &jobs[1].id, &jobs[2].id);
    db.advance(a, "polling", -1, Some("remote")).unwrap();
    db.set_paused(&f.project, true).unwrap();
    assert!(Database::open(&f.paths.db_path)
        .unwrap()
        .paused(&f.project)
        .unwrap());
    assert!(!db.claim(b).unwrap());
    assert_eq!(db.tasks(None).unwrap().len(), 1);
    assert_eq!(db.tasks(Some(&f.project)).unwrap().len(), 3);
    db.set_paused(&f.project, false).unwrap();
    assert!(db.claim(b).unwrap());
    for id in [a, b, c] {
        db.stop(id, Some("failed"), false).unwrap();
    }
    assert!(db.retry_selected(&f.project, &[b.clone()]).is_err());
    assert!(db.retry_selected("other", &[a.clone()]).is_err());
    let retry = db
        .retry_selected(&f.project, &[a.clone(), b.clone()])
        .unwrap();
    assert_eq!(retry.len(), 2);
    assert_eq!(retry[1].job.dependencies, [retry[0].id.clone()]);
    assert_eq!(
        retry[1]
            .job
            .prompt
            .render(&|id| {
                assert_eq!(id, retry[0].id);
                Ok("雨夜".into())
            })
            .unwrap(),
        "绘制 场景：雨夜"
    );
    let all = db
        .retry_selected(&f.project, &[a.clone(), b.clone(), c.clone()])
        .unwrap();
    assert!(matches!(&all[2].job.first,Some(MediaSource::Output(id)) if id==&all[1].id));
    db.enqueue(&f.project, &retry, None).unwrap();
    assert_eq!(db.tasks(None).unwrap().len(), 2);
    assert!(db.enqueue(&f.project, &all, None).is_err());
}

#[test]
fn newest_first_retry_propagates_failure_even_in_an_old_reversed_queue() {
    let f = Fixture::new();
    let db = &f.db;
    let jobs = graph::plan(&f.graph(), "llm", true, &Settings::default(), &[]).unwrap();
    db.enqueue(&f.project, &jobs, None).unwrap();
    for job in &jobs {
        db.stop(&job.id, Some("failed"), false).unwrap();
    }
    let ids = db
        .tasks(Some(&f.project))
        .unwrap()
        .into_iter()
        .map(|t| t.id)
        .collect::<Vec<_>>();
    let mut retry = db.retry_selected(&f.project, &ids).unwrap();
    assert_eq!(
        retry.iter().map(|p| p.node.as_str()).collect::<Vec<_>>(),
        ["llm", "image", "video"]
    );
    retry.reverse();
    db.enqueue(&f.project, &retry, None).unwrap();
    db.stop(&retry[2].id, Some("failed again"), false).unwrap();
    let (send, recv) = std::sync::mpsc::channel();
    let _queue = Queue::start(db.clone(), f.paths.clone(), move |t| {
        let _ = send.send((t.node_id, t.status));
    })
    .unwrap();
    for node in ["image", "video"] {
        assert_eq!(
            recv.recv_timeout(Duration::from_secs(3)).unwrap(),
            (node.into(), "failed".into())
        );
    }
    assert!(db.tasks(None).unwrap().is_empty());
}

#[test]
fn downstream_retry_uses_only_the_recovered_remote_result() {
    let f = Fixture::new();
    let db = &f.db;
    let jobs = graph::plan(&f.graph(), "llm", true, &Settings::default(), &[]).unwrap();
    db.enqueue(&f.project, &jobs, None).unwrap();
    let (text, image, video) = (&jobs[0].id, &jobs[1].id, &jobs[2].id);
    let finish = |id: &str, path: &str| {
        db.finish(
            &db.task(id).unwrap(),
            &db.job(id).unwrap(),
            "test",
            path,
            None,
            None,
        )
        .unwrap();
    };
    finish(text, "text.txt");
    db.submitted(image, "remote", None).unwrap();
    db.stop(image, Some("timeout"), false).unwrap();
    db.stop(video, Some("blocked"), false).unwrap();
    let mut other = graph::plan(
        &f.graph(),
        "image",
        false,
        &Settings::default(),
        &db.outputs(&f.project).unwrap(),
    )
    .unwrap();
    db.enqueue(&f.project, &other, None).unwrap();
    db.submitted(&other[0].id, "remote", None).unwrap();
    finish(&other[0].id, "other.png");
    assert!(db.retry(video, false).is_err());
    let first = db.retry(image, true).unwrap();
    db.stop(&first, Some("timeout"), false).unwrap();
    let recovered = db.retry(&first, true).unwrap();
    finish(&recovered, "found.png");
    other[0].id = Uuid::new_v4().to_string();
    db.enqueue(&f.project, &other, None).unwrap();
    finish(&other[0].id, "later.png");
    let batch = db
        .retry_selected(&f.project, std::slice::from_ref(video))
        .unwrap();
    let single = db.retry(video, false).unwrap();
    for job in [&batch[0].job, &db.job(&single).unwrap()] {
        assert_eq!(job.dependencies, [recovered.clone()]);
        assert!(matches!(&job.first, Some(MediaSource::Output(id)) if id == &recovered));
        assert!(matches!(&job.last, Some(MediaSource::Output(id)) if id == &recovered));
    }
    assert_eq!(db.task(image).unwrap().status, "failed");
    assert_eq!(db.job(video).unwrap().dependencies, [image.clone()]);
}

#[test]
fn group_runs_only_members_in_dependency_order_and_saves_tiles() {
    let f = Fixture::new();
    let source = f.paths.cache_dir.join("board.png");
    image::RgbaImage::from_pixel(17, 11, image::Rgba([120, 40, 90, 255]))
        .save(&source)
        .unwrap();
    let tiles = crate::media::edit::save(
        &f.paths,
        &f.db,
        &f.project,
        &[source.clone()],
        crate::media::edit::Edit::Split {
            x: vec![0.5],
            y: vec![0.5],
        },
    )
    .unwrap();
    assert_eq!(f.db.list_project_assets(&f.project).unwrap().len(), 4);
    assert!(tiles
        .iter()
        .all(|m| std::path::Path::new(m.thumb_path.as_ref().unwrap()).exists()));
    assert_eq!(image::image_dimensions(source).unwrap(), (17, 11));
    let mut raw: Value = serde_json::from_str(&f.graph()).unwrap();
    let members = ["image".into(), "llm".into()];
    let settings = Settings::default();
    let plans = graph::plan_scope(&raw.to_string(), &members, false, &settings, &[], &[]).unwrap();
    assert_eq!(
        plans.iter().map(|p| p.node.as_str()).collect::<Vec<_>>(),
        ["llm", "image"]
    );
    assert_eq!(plans[1].job.dependencies, [plans[0].id.clone()]);
    raw["nodes"][1]["data"]["count"] = json!(4);
    assert!(graph::plan_scope(
        &raw.to_string(),
        &["video".into(), "image".into(), "llm".into()],
        false,
        &settings,
        &[],
        &[]
    )
    .is_err());
}

#[test]
fn local_frame_jobs_preserve_real_first_middle_last_and_feed_video() {
    use crate::media::{ffmpeg, import_project_media};
    let f = Fixture::new();
    let clip = f.paths.cache_dir.join("测试 clip.mp4");
    let status = std::process::Command::new(ffmpeg::binary().unwrap())
        .args(["-loglevel","error","-f","lavfi","-i",
            "color=red:s=160x90:r=4:d=1[r];color=green:s=160x90:r=4:d=1[g];color=blue:s=160x90:r=4:d=0.25[b];[r][g][b]concat=n=3:v=1:a=0",
            "-c:v","mpeg4"]).arg(&clip).status().unwrap();
    assert!(status.success());
    let times = ffmpeg::frame_times(&clip, &f.paths.cache_dir).unwrap();
    assert_eq!(times, (0..9).map(|i| f64::from(i) / 4.).collect::<Vec<_>>());
    let asset = import_project_media(&f.paths, &f.db, &f.project, &clip, None).unwrap();
    assert!(asset.thumb_path.is_some());
    assert_eq!((asset.width, asset.height), (Some(160), Some(90)));
    let (send, recv) = std::sync::mpsc::channel();
    let q = Queue::start(f.db.clone(), f.paths.clone(), move |t| {
        let _ = send.send(t);
    })
    .unwrap();
    for (mode, channel) in [("first", 0), ("at", 1), ("last", 2)] {
        let raw = json!({"schema_version":1,"nodes":[
            {"id":"source","type":"videoInput","data":{"assetId":asset.asset_id}},
            {"id":"still","type":"frame","data":{"mode":mode,"seconds":"1.25","title":"抽帧"}},
            {"id":"next","type":"video","data":{"prompt":"继续","duration":"5"}}
        ],"edges":[{"source":"source","target":"still","targetHandle":"in"},
                    {"source":"still","target":"next","targetHandle":"first"}]})
        .to_string();
        f.db.save_project_canvas(&f.project, &raw, "{}", 1, None)
            .unwrap();
        q.run(&f.project, "still", false).unwrap();
        loop {
            let t = recv.recv_timeout(Duration::from_secs(10)).unwrap();
            if t.finished_at.is_none() {
                continue;
            }
            assert_eq!(t.status, "succeeded", "{:?}", t.error);
            break;
        }
        let outputs = f.db.outputs(&f.project).unwrap();
        let current = outputs.iter().find(|o| o.active).unwrap();
        let pixel = image::open(&current.file_path)
            .unwrap()
            .to_rgb8()
            .get_pixel(1, 1)
            .0;
        assert!(
            pixel[channel] > 100 && pixel[(channel + 1) % 3] < 15 && pixel[(channel + 2) % 3] < 15
        );
        let plans = graph::plan(&raw, "next", false, &Settings::default(), &outputs).unwrap();
        assert!(matches!(&plans[0].job.first,Some(MediaSource::Output(id)) if id==&current.id));
    }
    assert_eq!(f.db.list_project_assets(&f.project).unwrap().len(), 4);
}

impl Fixture {
    fn new() -> Self {
        let paths =
            initialize_data_paths(std::env::temp_dir().join(format!("mona-ai-{}", Uuid::new_v4())))
                .unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        let project = db.create_project("生成测试").unwrap().id;
        Self { paths, db, project }
    }

    fn graph(&self) -> String {
        json!({"schema_version":1,"nodes":[
            {"id":"video","type":"video","data":{"title":"成片","prompt":"静态镜头","duration":"5","size":"16:9"}},
            {"id":"image","type":"image","data":{"title":"首帧","prompt":"绘制 {{input}}","size":"16:9"}},
            {"id":"text","type":"text","data":{"text":"场景：{{input}}"}},
            {"id":"llm","type":"llm","data":{"title":"脚本","model":"test-chat","prompt":"写风景","temperature":"0.5"}}
        ],"edges":[
            {"source":"llm","target":"text","targetHandle":"in"},
            {"source":"text","target":"image","targetHandle":"in"},
            {"source":"image","target":"video","targetHandle":"first"},
            {"source":"image","target":"video","targetHandle":"last"}
        ]}).to_string()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self
            .db
            .save_provider(Settings::default(), Some(String::new()), None);
        self.db = Database::open(std::path::Path::new(":memory:")).unwrap();
        let _ = std::fs::remove_dir_all(&self.paths.data_root);
    }
}

#[test]
fn synced_catalog_checks_node_kind_duration_and_media_before_queueing() {
    let mut settings = Settings::default();
    settings.catalog = crate::providers::catalog::read(&json!({"data":[
        {"id":"image-nb3-1K","type":"image"},
        {"id":"video-kling-4.5-480p","type":"video","input_limits":{"images":2,"videos":0,"audios":0}},
        {"id":"seedance-2.5-720","type":"video","input_limits":{"images":30,"videos":10,"audios":0}}
    ]}), true, false).unwrap();
    let plan = |model: &str, seconds: u32, port: &str| {
        let doc = json!({"nodes":[
            {"id":"a","type":if port=="referenceAudio" {"audioInput"} else {"imageInput"},"data":{"assetId":"a"}},
            {"id":"b","type":"video","data":{"model":model,"duration":seconds.to_string(),"prompt":"镜头","size":"16:9"}}
        ],"edges":[{"source":"a","target":"b","targetHandle":port}]});
        graph::plan(&doc.to_string(), "b", false, &settings, &[])
    };
    assert!(plan("image-nb3-1K", 5, "reference").is_err());
    assert!(plan("video-kling-4.5-480p", 5, "reference").is_err());
    assert!(plan("video-kling-4.5-480p", 5, "first").is_ok());
    assert!(plan("seedance-2.5-720", 31, "reference").is_err());
    assert!(plan("seedance-2.5-720", 30, "referenceAudio").is_err());
    let jobs = plan("seedance-2.5-720", 30, "reference").unwrap();
    assert_eq!(jobs[0].job.settings.catalog.len(), 1);
}

#[test]
fn video_bindings_follow_typed_sources_and_fail_closed_on_disconnect() {
    let mut canvas = json!({"nodes":[
        {"id":"a","type":"imageInput","data":{"assetId":"one"}},
        {"id":"b","type":"imageInput","data":{"assetId":"two"}},
        {"id":"c","type":"audioInput","data":{"assetId":"song"}},
        {"id":"d","type":"videoInput","data":{"assetId":"clip"}},
        {"id":"t","type":"text","data":{"text":"[image1]"}},
        {"id":"v","type":"video","data":{"duration":"5",
          "prompt":"{{input}} [Image1][audio1][video1]和[image1] [image12] @Image1",
          "promptBindings":{"image1":"b","audio1":"c","video1":"d"}}}
    ],"edges":[
        {"source":"a","target":"v","targetHandle":"reference"},
        {"source":"c","target":"v","targetHandle":"referenceAudio"},
        {"source":"b","target":"v","targetHandle":"reference"},
        {"source":"d","target":"v","targetHandle":"referenceVideo"},
        {"source":"t","target":"v","targetHandle":"in"}
    ]});
    let plan = |v: &Value| graph::plan(&v.to_string(), "v", false, &Settings::default(), &[]);
    let render = |v: &Value| {
        plan(v).unwrap()[0]
            .job
            .prompt
            .render(&|_| unreachable!())
            .unwrap()
    };
    assert_eq!(
        render(&canvas),
        "[image1] @Image2@Audio1@Video1和@Image2 [image12] @Image1"
    );
    canvas["edges"].as_array_mut().unwrap().remove(0);
    assert_eq!(
        render(&canvas),
        "[image1] @Image1@Audio1@Video1和@Image1 [image12] @Image1"
    );
    canvas["nodes"][5]["data"]["promptBindings"]["image1"] = json!("c");
    assert!(plan(&canvas).is_err());
    canvas["nodes"][5]["data"]["promptBindings"]["image1"] = json!("a");
    assert!(plan(&canvas).is_err());
}

#[test]
fn video_references_validate_sources_exclusivity_and_old_snapshots() {
    let mut canvas = json!({"nodes":[
        {"id":"img","type":"imageInput","data":{"assetId":"i"}},
        {"id":"audio","type":"audioInput","data":{"assetId":"a"}},
        {"id":"video","type":"video","data":{"prompt":"跳舞","duration":"5"}}
    ],"edges":[{"source":"img","target":"video","targetHandle":"reference"}]});
    let plan = |v: &Value| graph::plan(&v.to_string(), "video", false, &Settings::default(), &[]);
    let jobs = plan(&canvas).unwrap();
    let mut legacy = serde_json::to_value(&jobs[0].job).unwrap();
    legacy.as_object_mut().unwrap().remove("references");
    legacy["reference"] = json!({"Asset":"i"});
    let old: Job = serde_json::from_value(legacy).unwrap();
    assert!(old.references.is_empty());
    assert!(matches!(old.reference, Some(MediaSource::Asset(id)) if id=="i"));
    canvas["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"source":"audio","target":"video","targetHandle":"referenceAudio"}));
    assert!(plan(&canvas).is_ok());
    canvas["edges"][0]["targetHandle"] = json!("first");
    assert!(plan(&canvas).is_err());
    canvas["edges"][0]["targetHandle"] = json!("reference");
    canvas["edges"][1]["targetHandle"] = json!("referenceVideo");
    assert!(plan(&canvas).is_err());
    canvas["edges"][1] = canvas["edges"][0].clone();
    assert!(plan(&canvas).is_err());
}

#[test]
fn restart_never_reposts_and_cancel_wins_against_completion() {
    let f = Fixture::new();
    let db = &f.db;
    let plans = graph::plan(&f.graph(), "llm", true, &Settings::default(), &[]).unwrap();
    assert_eq!(
        plans.iter().map(|p| p.node.as_str()).collect::<Vec<_>>(),
        ["llm", "image", "video"]
    );
    assert!(graph::plan(&f.graph(), "video", false, &Settings::default(), &[]).is_err());
    db.enqueue(&f.project, &plans, None).unwrap();
    assert!(db.enqueue(&f.project, &plans, None).is_err());
    assert!(db.delete_project(&f.project).is_err());
    let [a, b, c] = [&plans[0], &plans[1], &plans[2]];
    db.advance(&a.id, "submitting", 2, None).unwrap();
    db.advance(&b.id, "polling", 42, Some("remote-1")).unwrap();
    db.recover().unwrap();
    assert_eq!(db.task(&a.id).unwrap().status, "failed");
    assert_eq!(
        db.task(&b.id).unwrap().external.as_deref(),
        Some("remote-1")
    );
    assert_eq!(db.task(&c.id).unwrap().status, "pending");
    assert!(matches!(db.readiness(&b.job).unwrap(), Readiness::Blocked));
    db.stop(&b.id, None, false).unwrap();
    let cancelled = db.task(&b.id).unwrap();
    assert!(db.finish(&cancelled, &b.job, "", "", None, None).is_err());
    assert!(db.outputs(&f.project).unwrap().is_empty());
    assert!(matches!(db.readiness(&c.job).unwrap(), Readiness::Blocked));
}

#[test]
fn four_images_choose_before_retry_and_keep_pinned_references() {
    let f = Fixture::new();
    let db = &f.db;
    let raw = json!({"schema_version":1,"nodes":[
        {"id":"a","type":"image","data":{"model":"draw","prompt":"海边","count":4,"size":"3:2"}},
        {"id":"b","type":"image","data":{"model":"edit","prompt":"夕阳"}}
    ],"edges":[{"source":"a","target":"b","targetHandle":"reference"}]})
    .to_string();
    let settings = Settings::default();
    assert!(graph::plan(&raw, "a", true, &settings, &[]).is_err());
    let plans = graph::plan(&raw, "a", false, &settings, &[]).unwrap();
    assert_eq!(plans.len(), 4);
    db.enqueue(&f.project, &plans, None).unwrap();
    let other = graph::plan(&raw, "a", false, &settings, &[]).unwrap();
    assert!(db.enqueue(&f.project, &other, None).is_err());
    let finish = |id: &str| {
        let task = db.task(id).unwrap();
        db.finish(
            &task,
            &db.job(id).unwrap(),
            "海边",
            &format!("{id}.png"),
            None,
            None,
        )
        .unwrap();
    };
    let third = &plans[2].id;
    assert!(db.task(third).unwrap().progress.is_none());
    db.advance(third, "polling", -1, Some("remote-3")).unwrap();
    db.stop(third, Some("轮询超时"), false).unwrap();
    finish(&plans[1].id);
    finish(&plans[0].id);
    let picked = &plans[0].id;
    db.select_output(&f.project, picked).unwrap();
    finish(&plans[3].id);
    let outputs = db.outputs(&f.project).unwrap();
    assert_eq!(outputs.len(), 3);
    assert_eq!(outputs.iter().find(|o| o.active).unwrap().id, *picked);
    let downstream = graph::plan(&raw, "b", false, &settings, &outputs).unwrap();
    let query = db.retry(third, true).unwrap();
    assert_eq!(
        db.task(&query).unwrap().external.as_deref(),
        Some("remote-3")
    );
    db.stop(&query, Some("未找到结果"), false).unwrap();
    let retry = db.retry(&query, false).unwrap();
    assert!(db.retry(&query, false).is_err());
    let task = db.task(&retry).unwrap();
    assert!(task.external.is_none());
    assert_eq!(task.batch.unwrap().slot, 2);
    finish(&retry);
    let results = db.outputs(&f.project).unwrap();
    assert_eq!(results.len(), 4);
    assert_eq!(results.iter().filter(|o| o.active).count(), 1);
    assert_eq!(results.iter().find(|o| o.active).unwrap().id, *picked);
    assert_eq!(results[0].params["size"], "3:2");
    db.remove_output(&f.project, picked).unwrap();
    assert!(db.select_output(&f.project, picked).is_err());
    let remaining = db.outputs(&f.project).unwrap();
    assert_eq!(remaining.len(), 3);
    assert_eq!(remaining.iter().filter(|o| o.active).count(), 1);
    assert_eq!(
        db.media_path(
            &f.project,
            downstream[0].job.reference.as_ref().unwrap(),
            "image"
        )
        .unwrap(),
        std::path::PathBuf::from(format!("{picked}.png"))
    );
}

#[test]
fn version_selection_pins_downstream_inputs_and_retry_resumes_remote() {
    let f = Fixture::new();
    let db = &f.db;
    let plans = graph::plan(&f.graph(), "llm", false, &Settings::default(), &[]).unwrap();
    db.enqueue(&f.project, &plans, None).unwrap();
    let a = &plans[0];
    let mut t = db.task(&a.id).unwrap();
    db.finish(&t, &a.job, "", "a.txt", None, Some("海边"))
        .unwrap();
    let mut latest = graph::plan(&f.graph(), "llm", false, &Settings::default(), &[]).unwrap();
    db.enqueue(&f.project, &latest, None).unwrap();
    t = db.task(&latest.remove(0).id).unwrap();
    db.finish(&t, &a.job, "", "b.txt", None, Some("森林"))
        .unwrap();
    db.select_output(&f.project, &a.id).unwrap();
    let outputs = db.outputs(&f.project).unwrap();
    assert_eq!(outputs.iter().filter(|o| o.active).count(), 1);
    let images = graph::plan(&f.graph(), "image", false, &Settings::default(), &outputs).unwrap();
    db.select_output(&f.project, &t.id).unwrap();
    let image = &images[0];
    assert_eq!(
        image
            .job
            .prompt
            .render(&|id| db.text(&f.project, id))
            .unwrap(),
        "绘制 场景：海边"
    );
    db.enqueue(&f.project, &images, None).unwrap();
    db.advance(&image.id, "downloading", 95, Some("img123"))
        .unwrap();
    db.stop(&image.id, Some("网络中断"), false).unwrap();
    let retry = db.retry(&image.id, true).unwrap();
    assert_eq!(db.task(&retry).unwrap().external.as_deref(), Some("img123"));
}

#[cfg(windows)]
#[test]
fn recovered_job_polls_without_post_and_cancellation_releases_slot() {
    let f = Fixture::new();
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let s = Settings {
        base_url: format!("http://{}/v1", socket.local_addr().unwrap()),
        concurrency: 1,
        ..Default::default()
    };
    f.db.save_provider(s.clone(), Some(Uuid::new_v4().to_string()), None)
        .unwrap();
    let graph = json!({"nodes":[
        {"id":"a","type":"video","data":{"prompt":"A","duration":"5"}},
        {"id":"b","type":"video","data":{"prompt":"B","duration":"5"}}
    ],"edges":[]})
    .to_string();
    let mut ids = Vec::new();
    for node in ["a", "b"] {
        let plans = graph::plan(&graph, node, false, &s, &[]).unwrap();
        f.db.enqueue(&f.project, &plans, None).unwrap();
        f.db.advance(&plans[0].id, "polling", 20, Some(node))
            .unwrap();
        ids.push(plans[0].id.clone());
    }
    let (send, recv) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        for id in ["a", "b"] {
            let (mut stream, _) = socket.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line.trim(), format!("GET /v1/videos/{id} HTTP/1.1"));
            for h in reader.lines() {
                if h.unwrap().is_empty() {
                    break;
                }
            }
            let data = if id == "a" {
                r#"{"status":"running","progress":42}"#
            } else {
                r#"{"status":"failed","error":{"message":"参数不符"}}"#
            };
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
                data.len()
            )
            .unwrap();
        }
    });
    let q = Queue::start(f.db.clone(), f.paths.clone(), move |t| {
        let _ = send.send(t);
    })
    .unwrap();
    let mut cancelled = false;
    loop {
        let t = recv.recv_timeout(Duration::from_secs(5)).unwrap();
        if t.node_id == "a" && t.progress == Some(42) && t.status == "polling" {
            q.cancel(&ids[0]).unwrap();
            cancelled = true;
        }
        if t.node_id == "b" {
            assert!(cancelled);
            if t.finished_at.is_some() {
                assert_eq!(t.error.as_deref(), Some("参数不符"));
                assert!(!t.resumable);
                break;
            }
        }
    }
    assert_eq!(f.db.task(&ids[0]).unwrap().status, "cancelled");
    server.join().unwrap();
    drop(q);
    assert!(matches!(
        recv.recv_timeout(Duration::from_secs(2)),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
    ));
}

// Real HTTP, Windows Credential Manager and SQLite, without any paid requests.
#[cfg(windows)]
#[test]
fn local_provider_runs_full_graph() {
    let f = Fixture::new();
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", socket.local_addr().unwrap());
    let mut s = Settings {
        base_url: format!("{base}/v1"),
        concurrency: 1,
        ..Default::default()
    };
    let key = Uuid::new_v4().to_string();
    s.rules.entry(s.video.clone()).or_default().price = Some(1.25);
    s.rules.entry(s.image.clone()).or_default().price = Some(0.95);
    let db = &f.db;
    db.save_provider(s.clone(), Some(key.clone()), None)
        .unwrap();
    let raw: String = db
        .conn
        .lock()
        .unwrap()
        .query_row("SELECT config_json FROM provider_configs", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(!raw.contains(&key));
    assert!(db
        .provider()
        .unwrap()
        .key(false, "https://other.invalid/v1", None)
        .is_err());
    let server = std::thread::spawn(move || {
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(4, 4)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        for expected in [
            "GET /v1/account",
            "GET /v1/models",
            "POST /v1/chat/completions",
            "POST /v1/upload",
            "POST /v1/images/generations",
            "GET /v1/images/generations/i1",
            "GET /frame",
            "POST /v1/upload",
            "POST /v1/upload",
            "POST /v1/videos",
            "GET /v1/videos/v1",
            "GET /movie",
            "POST /v1/upload",
            "POST /v1/upload",
            "POST /v1/upload",
            "POST /v1/videos",
            "GET /remix",
        ] {
            let (mut stream, _) = socket.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            assert!(request.starts_with(&format!("{expected} ")), "{request}");
            let mut length = 0;
            let mut auth = false;
            let mut content_type = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                let (name, value) = line.split_once(':').unwrap();
                if name.eq_ignore_ascii_case("content-length") {
                    length = value.trim().parse().unwrap();
                }
                if name.eq_ignore_ascii_case("content-type") {
                    content_type = value.trim().to_string();
                }
                if name.eq_ignore_ascii_case("authorization") {
                    auth = true;
                    assert!(value.trim() == format!("Bearer {key}"));
                }
            }
            // Every response URL in this fixture is on the configured origin.
            assert!(auth, "{expected} must carry same-origin authorization");
            let mut bytes = vec![0; length];
            reader.read_exact(&mut bytes).unwrap();
            let body: Value = serde_json::from_slice(&bytes).unwrap_or_default();
            let response = match expected {
                "GET /v1/account" => json!({"balance":1234}),
                "GET /v1/models" => json!({"data":[{"id":"test-chat"}]}),
                "POST /v1/chat/completions" => {
                    assert_eq!(body["messages"][0]["content"], "写风景");
                    json!({"choices":[{"message":{"content":"海边"}}]})
                }
                "POST /v1/images/generations" => {
                    assert_eq!(
                        body["prompt"],
                        "绘制 场景：海边 @林小雨\n角色 @林小雨：短发；补充设定：雨衣"
                    );
                    assert_eq!(body["image_url"], format!("{base}/input"));
                    assert_eq!(body["async"], true);
                    json!({"task_id":"i1","status":"processing"})
                }
                "GET /v1/images/generations/i1" => {
                    json!({"status":"completed","usage":{"cost":"0.42","currency":"USD"},"data":[{"url":format!("{base}/frame")}]})
                }
                "POST /v1/upload" if content_type == "video/mp4" => {
                    assert_eq!(bytes, b"\0\0\0\x18ftypisom");
                    json!({"url":format!("{base}/clip")})
                }
                "POST /v1/upload" if content_type == "audio/mpeg" => {
                    assert_eq!(bytes, b"ID3-example");
                    json!({"url":format!("{base}/music")})
                }
                "POST /v1/upload" => {
                    assert_eq!(content_type, "image/png");
                    assert_eq!(bytes, png.get_ref().as_slice());
                    json!({"url":format!("{base}/input")})
                }
                "POST /v1/videos" if body["prompt"] == "混合参考 @Image1 @Audio1 @Video1" => {
                    assert_eq!(body["extra_images"], json!([format!("{base}/input")]));
                    assert_eq!(body["extra_videos"], json!([format!("{base}/clip")]));
                    assert_eq!(body["extra_audios"], json!([format!("{base}/music")]));
                    assert!(body.get("image_url").is_none());
                    assert!(body.get("first_frame_url").is_none());
                    json!({"video_url":format!("{base}/remix")})
                }
                "POST /v1/videos" => {
                    assert_eq!(body["first_frame_url"], format!("{base}/input"));
                    assert_eq!(body["last_frame_url"], body["first_frame_url"]);
                    assert!(body.get("image_url").is_none());
                    assert_eq!(body["duration"], 5);
                    json!({"task_id":"v1","status":"queued"})
                }
                "GET /v1/videos/v1" => {
                    json!({"status":"completed","video_url":format!("{base}/movie")})
                }
                _ => Value::Null,
            };
            let data = match expected {
                "GET /frame" => png.get_ref().clone(),
                "GET /movie" | "GET /remix" => b"\0\0\0\x18ftypisom".to_vec(),
                _ => serde_json::to_vec(&response).unwrap(),
            };
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                data.len()
            )
            .unwrap();
            stream.write_all(&data).unwrap();
        }
    });
    let client = Provider::new(
        s.clone(),
        db.provider()
            .unwrap()
            .key(false, &s.base_url, None)
            .unwrap(),
    )
    .unwrap();
    let probe = tauri::async_runtime::block_on(client.probe(false)).unwrap();
    assert_eq!(serde_json::to_value(probe).unwrap()["balance"], 12.34);
    let audio = f.paths.cache_dir.join("music.mp3");
    std::fs::write(&audio, b"ID3-example").unwrap();
    let asset = crate::media::import_project_media(&f.paths, db, &f.project, &audio, Some("audio"))
        .unwrap();
    assert!(asset.thumb_path.is_none());
    let front = f.paths.cache_dir.join("front.png");
    image::RgbImage::new(4, 4).save(&front).unwrap();
    let image = crate::media::import_media(&f.paths, db, None, &front, None, None).unwrap();
    db.save_card(crate::db::cards::Card {
        id: String::new(),
        kind: "角色".into(),
        name: "林小雨".into(),
        description: "短发".into(),
        outfit: "蓝衣".into(),
        images: [Some(image.asset_id), None, None],
    })
    .unwrap();
    let card = db.cards().unwrap().remove(0);
    let mut canvas: Value = serde_json::from_str(&f.graph()).unwrap();
    canvas["nodes"][1]["data"]["prompt"] = json!("绘制 {{input}} @林小雨");
    canvas["nodes"][1]["data"]["cardUses"] = json!({(card.id):{"outfit":"雨衣"}});
    canvas["nodes"].as_array_mut().unwrap().extend([
        json!({"id":"audio","type":"audioInput","data":{"assetId":asset.asset_id}}),
        json!({"id":"remix","type":"video","data":{
            "prompt":"混合参考 [image2] [audio1] [video1]","duration":"6",
            "promptBindings":{"image2":"image","audio1":"audio","video1":"video"}
        }}),
    ]);
    canvas["edges"].as_array_mut().unwrap().extend([
        json!({"source":"image","target":"remix","targetHandle":"reference"}),
        json!({"source":"audio","target":"remix","targetHandle":"referenceAudio"}),
        json!({"source":"video","target":"remix","targetHandle":"referenceVideo"}),
    ]);
    db.save_project_canvas(&f.project, &canvas.to_string(), "{}", 1, None)
        .unwrap();
    let (send, recv) = std::sync::mpsc::channel();
    let queue = Queue::start(db.clone(), f.paths.clone(), move |t| {
        let _ = send.send(t);
    })
    .unwrap();
    queue.set_paused(&f.project, true).unwrap();
    assert_eq!(queue.run(&f.project, "llm", true).unwrap(), 4);
    assert!(db.tasks(None).unwrap().is_empty());
    assert!(db
        .tasks(Some(&f.project))
        .unwrap()
        .iter()
        .all(|t| t.status == "pending"));
    queue.set_paused(&f.project, false).unwrap();
    let mut done = Vec::new();
    while done.len() < 4 {
        let t = recv.recv_timeout(Duration::from_secs(18)).unwrap();
        assert_ne!(t.status, "failed", "{:?}", t.error);
        if t.status == "succeeded" {
            done.push(t.node_id);
        }
    }
    assert_eq!(done, ["llm", "image", "video", "remix"]);
    let usage = serde_json::to_value(db.usage().unwrap()).unwrap();
    let rows = usage.as_array().unwrap();
    assert!(rows
        .iter()
        .any(|r| r["actual"] == 0.42 && r["currency"] == "USD" && r["estimate"].is_null()));
    assert!(rows.iter().any(|r| r["estimate"] == 2.5 && r["count"] == 2));
    assert!(rows.iter().any(|r| r["unknown"] == 1));
    assert!(queue
        .run_group(&f.project, &["image".into(), "video".into()], true, None)
        .is_err());
    assert_eq!(db.tasks(Some(&f.project)).unwrap().len(), 4);
    drop(queue);
    assert!(matches!(
        recv.recv_timeout(Duration::from_secs(2)),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
    ));
    server.join().unwrap();
    let outputs = db.outputs(&f.project).unwrap();
    assert_eq!(outputs.len(), 4);
    let remix = outputs.iter().find(|o| o.node_id == "remix").unwrap();
    assert_eq!(
        remix.params["template"],
        "混合参考 [image2] [audio1] [video1]"
    );
    assert_eq!(remix.params["promptBindings"]["image2"], "image");
    assert!(outputs
        .iter()
        .all(|o| std::path::Path::new(&o.file_path).is_file() && o.active));
    assert!(std::path::Path::new(outputs[2].thumb_path.as_ref().unwrap()).is_file());
    assert_eq!(
        std::fs::read_to_string(&outputs[3].file_path).unwrap(),
        "海边"
    );
}

#[cfg(windows)]
#[test]
fn comparisons_freeze_settings_and_validate_the_entire_request_list() {
    let f = Fixture::new();
    let a = Settings::default();
    let mut b = Settings {
        id: Uuid::new_v4().to_string(),
        name: "另一站".into(),
        base_url: "http://localhost:12345/v1".into(),
        ..Default::default()
    };
    b.rules.entry("B".into()).or_default().ratios = Some(vec!["9:16".into()]);
    let db = &f.db;
    for s in [&a, &b] {
        db.save_provider(s.clone(), Some(Uuid::new_v4().to_string()), None)
            .unwrap();
    }
    let canvas = json!({"schema_version":1,"nodes":[{"id":"n","type":"image","data":{"prompt":"傍晚","size":"16:9","count":4}}],"edges":[]});
    db.save_project_canvas(&f.project, &canvas.to_string(), "{}", 1, None)
        .unwrap();
    db.set_paused(&f.project, true).unwrap();
    let q = Queue::start(db.clone(), f.paths.clone(), |_| {}).unwrap();
    let choices = [(a.id.clone(), "A".into()), (b.id.clone(), "B".into())];
    assert!(q.compare(&f.project, "n", &choices).is_err());
    assert!(db.tasks(Some(&f.project)).unwrap().is_empty());
    b.rules.get_mut("B").unwrap().ratios = Some(vec![]);
    db.save_provider(b.clone(), None, None).unwrap();
    assert_eq!(q.compare(&f.project, "n", &choices).unwrap(), 2);
    let tasks = db.tasks(Some(&f.project)).unwrap();
    assert_eq!(tasks.len(), 2);
    let job = db.job(&tasks[0].id).unwrap();
    assert_eq!(job.url(), b.base_url);
    assert!(job.size.is_empty());
    assert_eq!(job.prompt.render(&|_| unreachable!()).unwrap(), "傍晚");
    assert_eq!(db.job(&tasks[1].id).unwrap().size, "16:9");
    db.save_provider(b, Some(String::new()), None).unwrap();
}
