#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod control;
mod shell;
use control::control;
use shell::confirm;
use serde::Deserialize;
use serde_json::Value;
use std::{os::windows::process::CommandExt, path::PathBuf, process::Command};
use tauri::Manager;

#[derive(Deserialize)]
struct Paths { dootz: PathBuf, coditz: PathBuf }

fn paths() -> Paths {
    #[cfg(not(feature="fixture"))]
    { serde_json::from_str(include_str!("../../settings.json")).expect("Check settings.json") }
    #[cfg(feature="fixture")]
    {
        let home=PathBuf::from(std::env::var_os("DOOTZ_HOME").expect("test home required"));
        assert!(home.starts_with(std::env::temp_dir()) && home.join("fixture-only").is_file());
        Paths{dootz:PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."),coditz:home.join("fake-coditz")}
    }
}
fn node() -> Command {
    let mut cmd=Command::new("node.exe");
    cmd.creation_flags(0x08000000);
    cmd
}
fn cli() -> Command {
    let dir=paths().dootz;
    let mut cmd=node();
    cmd.current_dir(&dir).arg(dir.join("src/cli.ts"));
    cmd
}
#[tauri::command]
async fn wake_worker(name:String,chat_id:String,offline_only:Option<bool>)->Result<Value,String>{
    if name.is_empty() || !name.bytes().all(|b|b.is_ascii_alphanumeric() || b==b'_' || b==b'-')
        || chat_id.len()!=36 || link(&chat_id).is_none(){return Err("Invalid worker.".into())}
    let command=if offline_only.unwrap_or(false) {"desktop-wake-offline"} else {"desktop-wake"};
    let out=cli().args([command,&name,&chat_id]).output().map_err(|_|"Check dootz.")?;
    if !out.status.success(){return Err("Wake not confirmed. Check coditz.".into())}
    serde_json::from_slice(&out.stdout).map_err(|_|"Check the wake in coditz.".into())
}
#[tauri::command]
async fn snapshot(window:tauri::WebviewWindow,state:tauri::State<'_,control::State>) -> Result<Value,String> {
    let out=cli().args(["snapshot","--json"]).output().map_err(|_|"Check Node")?;
    if !out.status.success(){return Err("Check dootz".into())}
    let mut value:Value=serde_json::from_slice(&out.stdout).map_err(|_|"Cannot read snapshot")?;
    value["desktop"]=state.lock().unwrap().status();
    value["desktop"]["visible"]=Value::Bool(window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false));
    Ok(value)
}
fn link(target:&str)->Option<String>{
    match target {
        "codex"=>Some("codex://".into()),
        "live"=>Some("http://127.0.0.1:5000/live".into()),
        id if id.len()==36 && id.bytes().enumerate().all(|(n,b)|if matches!(n,8|13|18|23){b==b'-'}else{b.is_ascii_hexdigit()})=>Some(format!("codex://threads/{id}")),
        _=>None
    }
}
#[tauri::command]
fn open_link(target:String)->Result<(),String>{
    let url=link(&target).ok_or("Invalid chat")?;
    Command::new("explorer.exe").arg(url).spawn().map(|_|()).map_err(|_|"Cannot open".into())
}
fn prefs(app:&tauri::AppHandle)->Option<PathBuf>{
    let dir=match std::env::var_os("DOOTZ_HOME"){
        Some(home)=>PathBuf::from(home).join("desktop"),
        None=>app.path().app_local_data_dir().ok()?,
    };
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("window.json"))
}
fn restore(w:&tauri::WebviewWindow){
    if let Some([x,y,width,height])=prefs(w.app_handle()).and_then(|p|std::fs::read(p).ok()).and_then(|b|serde_json::from_slice::<[i32;4]>(&b).ok()){
        if width>0 && height>0 && w.monitor_from_point(x as f64,y as f64).ok().flatten().is_some(){
            let _=w.set_size(tauri::PhysicalSize::new(width as u32,height as u32));
            let _=w.set_position(tauri::PhysicalPosition::new(x,y));
        }
    }
}
fn save(w:&tauri::Window){
    if let (Some(path),Ok(p),Ok(s))=(prefs(w.app_handle()),w.outer_position(),w.inner_size()){
        if !w.is_minimized().unwrap_or(true){
            let _=std::fs::write(path,format!("[{},{},{},{}]",p.x,p.y,s.width,s.height));
        }
    }
}
fn main(){
    let Some(event)=shell::instance() else{return};
    tauri::Builder::default()
        .manage(control::State::default())
        .setup(move|app|shell::setup(app,event))
        .on_window_event(shell::window_event)
        .invoke_handler(tauri::generate_handler![snapshot,open_link,control,wake_worker])
        .run(tauri::generate_context!()).expect("Desktop failed");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn links_are_fixed(){
        assert!(link("https://example.org").is_none());
        assert!(link("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa").is_some());
        assert!(link("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa/").is_none());
    }
}
