use super::*;
use std::{
    cell::RefCell,
    sync::mpsc::{self, Receiver, TryRecvError},
};
use workspace::Workspace;

type Stage = Arc<Mutex<Option<&'static str>>>;
thread_local! {static CURRENT:RefCell<Option<Stage>>=const {RefCell::new(None)};}
pub fn progress(label: &'static str) -> Res<()> {
    CURRENT.with(|slot| {
        if let Some(stage) = slot.borrow().as_ref() {
            let mut value = stage.lock().unwrap();
            if value.is_none() {
                return Err("Cancelled".into());
            }
            *value = Some(label);
        }
        Ok(())
    })
}
struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
struct Finished {
    ws: Workspace,
    dir: Staging,
    result: V,
}
impl Finished {
    fn publish(mut self, live: &mut Workspace) -> Res<V> {
        let mut created = vec![];
        let commit = (|| -> Res<()> {
            let raw = self.dir.0.join("data/raw");
            if raw.exists() {
                for item in raw.read_dir()? {
                    let file = item?;
                    let target = live.root.join("data/raw").join(file.file_name());
                    // Reserve the name without replacing a file that appeared during the job.
                    let mut source = fs::File::open(file.path())?;
                    let mut dest = fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&target)?;
                    created.push(target);
                    std::io::copy(&mut source, &mut dest)?;
                    dest.sync_all()?;
                }
            }
            self.ws.staging = None;
            self.ws.save()
        })();
        if let Err(e) = commit {
            for file in created {
                let _ = fs::remove_file(file);
            }
            return Err(e);
        }
        *live = self.ws;
        Ok(self.result)
    }
}
pub struct Job {
    pub id: String,
    stage: Stage,
    receiver: Option<Receiver<Res<Finished>>>,
    result: V,
}
impl Drop for Job {
    fn drop(&mut self) {
        *self.stage.lock().unwrap() = None;
    }
}
impl Job {
    pub fn start(
        live: &Workspace,
        path: &str,
        body: V,
        files: Vec<(String, Vec<u8>)>,
    ) -> Res<Self> {
        let key = id();
        let stage = Arc::new(Mutex::new(Some("Preparing workspace")));
        let worker = stage.clone();
        let mut ws = live.clone();
        let dir = ws.root.with_file_name(format!("job-{key}"));
        fs::create_dir(&dir)?;
        ws.staging = Some(dir.clone());
        let dir = Staging(dir);
        let (sender, receiver) = mpsc::channel();
        let path = path.to_owned();
        std::thread::Builder::new()
            .name("cipher-job".into())
            .spawn(move || {
                CURRENT.with(|slot| slot.replace(Some(worker)));
                let result = (|| {
                    progress("Starting job")?;
                    let output =
                        ws.route("POST", &path, &json!({}), &body, files, &Grants::default())?;
                    progress("Finalizing results")?;
                    let mut envelope: V = serde_json::from_slice(&output.1)?;
                    Ok(Finished {
                        ws,
                        dir,
                        result: envelope["result"].take(),
                    })
                })();
                let _ = sender.send(result);
            })?;
        Ok(Self {
            id: key,
            stage,
            receiver: Some(receiver),
            result: V::Null,
        })
    }
    pub fn status(&self) -> V {
        json!({"id":self.id,"status":"running","can_cancel":true,"stage":*self.stage.lock().unwrap()})
    }
    pub fn poll(&mut self, live: &mut Workspace, cancel: bool) -> V {
        if let Some(rx) = &self.receiver {
            self.result = if cancel {
                *self.stage.lock().unwrap() = None;
                json!({"status":"cancelled","detail":"Cancelled"})
            } else {
                let outcome = match rx.try_recv() {
                    Err(TryRecvError::Empty) => return self.status(),
                    Err(_) => Err("Worker stopped unexpectedly".into()),
                    Ok(r) => r.and_then(|done| done.publish(live)),
                };
                match outcome {
                    Ok(v) => json!({"status":"completed","result":v}),
                    Err(e) => json!({"status":"failed","detail":e.to_string()}),
                }
            };
            self.receiver = None;
            self.result["id"] = json!(self.id);
            self.result["can_cancel"] = json!(false);
        }
        self.result.clone()
    }
}
