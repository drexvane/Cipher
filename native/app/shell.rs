use super::*;
use std::collections::HashMap;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    platform::windows::IconExtWindows,
    window::{Icon, Window, WindowBuilder, WindowId},
};
use wry::{WebContext, WebView, WebViewBuilder};

type Action = (WindowId, String);
const BRIDGE: &str = r#"
if (window===window.top && location.protocol==='http:') {
 let seq=0;
 const replies=new Map();
 window.__cipherReply=(n,v)=>{replies.get(n)?.(v);replies.delete(n)};
 const invoke=action=>new Promise(resolve=>{
    replies.set(++seq,resolve);
    window.ipc.postMessage(JSON.stringify([seq,action]));
 });
 window.pywebview={api:{
   desktop_window:invoke, choose_workspace_folder:()=>invoke('folder'),
   claim_existing_workspace:email=>invoke('claim:'+email),
   open_chat_window:id=>invoke('chat:'+id)
 }};
}"#;
fn create(
    target: &EventLoopWindowTarget<Action>,
    proxy: EventLoopProxy<Action>,
    url: &str,
    ctx: &mut WebContext,
) -> Res<(Window, WebView)> {
    let window = WindowBuilder::new()
        .with_title("Cipher")
        .with_window_icon(Icon::from_resource(1, None).ok())
        .with_decorations(false)
        .with_resizable(true)
        .with_inner_size(LogicalSize::new(1350., 900.))
        .with_min_inner_size(LogicalSize::new(850., 600.))
        .build(target)?;
    let id = window.id();
    let prefix = url.split('?').next().unwrap().to_string();
    let view = WebViewBuilder::new_with_web_context(ctx)
        .with_url(url)
        .with_initialization_script(BRIDGE)
        .with_navigation_handler(move |dest| dest.starts_with(&prefix))
        .with_ipc_handler(move |request| {
            let _ = proxy.send_event((id, request.into_body()));
        })
        .build(&window)?;
    Ok((window, view))
}
pub fn open(
    url: String,
    home: PathBuf,
    grants: Grants,
    claim: Option<(String, String)>,
) -> Res<()> {
    let events = EventLoopBuilder::<Action>::with_user_event().build();
    let proxy = events.create_proxy();
    let mut ctx = WebContext::new(Some(home.join("WebView")));
    let pair = create(&events, proxy.clone(), &url, &mut ctx)?;
    let primary = pair.0.id();
    let mut windows = HashMap::from([(pair.0.id(), pair)]);
    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                windows.remove(&window_id);
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::Resized(_),
                ..
            } => {
                if let Some((w, v)) = windows.get(&window_id) {
                    let _ = v.evaluate_script(&format!(
                        "window.dispatchEvent(new CustomEvent('cipherwindowstate',{{detail:{}}}))",
                        w.is_maximized()
                    ));
                }
            }
            Event::UserEvent((key, raw)) => {
                let Ok((seq, command)) = serde_json::from_str::<(u64, String)>(&raw) else {
                    return;
                };
                let Some((window, _)) = windows.get(&key) else {
                    return;
                };
                let mut result = json!(true);
                match command.as_str() {
                    cmd if cmd.starts_with("claim:") => {
                        result = json!(claim
                            .as_ref()
                            .filter(|(email, _)| key == primary
                                && cmd.strip_prefix("claim:") == Some(email.as_str()))
                            .map(|(_, ticket)| ticket.as_str())
                            .unwrap_or(""));
                    }
                    "minimize" => window.set_minimized(true),
                    "state" => result = json!(window.is_maximized()),
                    "maximize" => {
                        let next = !window.is_maximized();
                        window.set_maximized(next);
                        result = json!(next);
                    }
                    "close" => {
                        windows.remove(&key);
                    }
                    "move" => {
                        let _ = window.drag_window();
                    }
                    "folder" => {
                        result = V::Null;
                        if let Some(path) = rfd::FileDialog::new().pick_folder() {
                            let ticket = id();
                            grants.lock().unwrap().insert(ticket.clone(), path);
                            result = json!(ticket);
                        }
                    }
                    cmd if cmd == "new" || cmd.starts_with("chat:") => {
                        let mut next = url.clone();
                        if let Some(chat) = cmd.strip_prefix("chat:") {
                            if chat.len() != 32 || !chat.bytes().all(|b| b.is_ascii_hexdigit()) {
                                return;
                            }
                            next.push_str(&format!("&chat={chat}"));
                        }
                        if let Ok(pair) = create(target, proxy.clone(), &next, &mut ctx) {
                            windows.insert(pair.0.id(), pair);
                        } else {
                            result = json!(false);
                        }
                    }
                    _ => result = V::Null,
                }
                if let Some((_, view)) = windows.get(&key) {
                    let _ = view.evaluate_script(&format!("window.__cipherReply({seq},{result})"));
                }
            }
            _ => {}
        }
        if windows.is_empty() {
            *flow = ControlFlow::Exit;
        }
    });
}
