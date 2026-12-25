use super::{cli,paths};
use serde_json::{json,Value};
use std::{io::{BufRead,BufReader,Read},process::{Child,Stdio},sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}},thread};

type Log=Arc<Mutex<Vec<String>>>;
#[derive(Default)]
pub struct Children {
    relay:Option<Child>,
    services:Option<Child>,
    ended:bool,
    service_error:Arc<AtomicBool>,
    log:Log,
}
pub type State=Mutex<Children>;

// Only fixed messages cross into the page. CLI errors can contain private text.
fn safe_line(line:&str)->&'static str{
    if line.contains("already running") {"Relay already running"}
    else if line.contains("No relay token") {"Set up relay access"}
    else if line.contains("relay on ") {"Relay started"}
    else if line.contains("not reachable") {"Waiting for coditz"}
    else if line.contains("401") {"Check relay access"}
    else if line.contains("reconnected") {"Connected to coditz"}
    else if line.contains("busy") {"Chat is busy"}
    else if line.contains("queued") {"Sent to Codex"}
    else if line.contains("paused") {"Paused"}
    else {"Check dootz status"}
}
fn watch(stream:impl Read+Send+'static,log:Log){
    thread::spawn(move||{
        for line in BufReader::new(stream).lines().map_while(Result::ok) {
            let mut list=log.lock().unwrap();
            if list.len()==8 {list.remove(0);}
            list.push(safe_line(&line).into());
        }
    });
}
impl Children {
    pub fn status(&mut self)->Value{
        if self.relay.as_mut().is_some_and(|c|matches!(c.try_wait(),Ok(Some(_)))) {
            self.relay=None;
            self.ended=true;
        }
        if self.services.as_mut().is_some_and(|c|matches!(c.try_wait(),Ok(Some(_)))) {
            self.services=None;
            self.service_error.store(true,Ordering::Release);
        }
        json!({"pid":self.relay.as_ref().map(Child::id),"ended":self.ended,
            "services":self.services.is_some(),"serviceError":self.service_error.load(Ordering::Acquire),"log":*self.log.lock().unwrap()})
    }
    fn start(&mut self)->Result<(),String>{
        self.status();
        if self.relay.is_some(){return Ok(())}
        let mut child=cli().arg("relay").env("DOOTZ_DESKTOP","1")
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|_|"Check Node and dootz.")?;
        self.log=Log::default();
        watch(child.stdout.take().unwrap(),self.log.clone());
        watch(child.stderr.take().unwrap(),self.log.clone());
        self.relay=Some(child);
        self.ended=false;
        Ok(())
    }
    fn start_services(&mut self)->Result<(),String>{
        self.status();
        if self.services.is_some(){
            if self.service_error.load(Ordering::Acquire) {
                if !cli().arg("desktop-recover").output().is_ok_and(|out|out.status.success()){
                    return Err("Could not start coditz. Check the ports and database.".into())
                }
                self.service_error.store(false,Ordering::Release);
            }
            return Ok(())
        }
        let mut cmd=cli();
        cmd.arg("desktop-services").arg(paths().coditz);
        #[cfg(feature="fixture")]
        cmd.arg(std::env::var("FIXTURE_API").expect("fake API")).arg(std::env::var("FIXTURE_WEB").expect("fake web"));
        let mut child=cmd
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_|"Check Node.")?;
        let mut line=String::new();
        let mut output=BufReader::new(child.stdout.take().unwrap());
        let _=output.read_line(&mut line);
        if line.trim()!="ready" {
            child.stdin.take();
            let _=child.wait();
            return Err("Coditz could not start. Check ports 5500 and 5000 and the database.".into())
        }
        self.services=Some(child);
        self.service_error=Arc::new(AtomicBool::new(false));
        let failed=self.service_error.clone();
        thread::spawn(move||{
            for line in output.lines().map_while(Result::ok){
                failed.store(line!="ready",Ordering::Release);
            }
        });
        Ok(())
    }
    fn stop_services(&mut self) {
        self.service_error=Arc::new(AtomicBool::new(false));
        if let Some(mut c)=self.services.take(){
            c.stdin.take();
            let _=c.wait();
        }
    }
    fn stop_relay(&mut self)->Result<(),String>{
        if let Some(c)=self.relay.as_mut(){
            if matches!(c.try_wait(),Ok(None)){c.kill().map_err(|_|"Could not stop the relay.")?;}
            let _=c.wait();
        }
        self.relay=None;
        self.ended=false;
        Ok(())
    }
    pub fn close(&mut self)->Result<(),String>{
        self.stop_relay()?;
        self.stop_services();
        Ok(())
    }
}
pub fn pause(action:&str)->Result<(),String>{
    if cli().arg(action).output().is_ok_and(|out|out.status.success()){Ok(())}
    else {Err("Check dootz access.".into())}
}
#[tauri::command]
pub async fn control(state:tauri::State<'_,State>,action:String,pid:Option<u32>,since:Option<String>)->Result<(),String>{
    let mut children=state.lock().unwrap();
    match action.as_str(){
        "start"=>children.start(),
        "pause"|"resume"=>pause(&action),
        "start_coditz"=>children.start_services(),
        "stop_coditz"=>{children.stop_services();Ok(())},
        "stop"=>{
            let id=pid.ok_or("Refresh the window.")?;
            if children.relay.as_ref().is_some_and(|c|c.id()==id){return children.stop_relay()}
            if !super::confirm("Started outside. Stop this relay?"){return Ok(())}
            let ok=cli().arg("desktop-stop").arg(id.to_string()).arg(since.ok_or("Refresh the window.")?)
                .output().is_ok_and(|out|out.status.success());
            if ok {Ok(())} else {Err("Relay changed. Check again.".into())}
        }
        _=>Err("Unknown action.".into())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn log_never_echoes_input(){
        assert_eq!(safe_line("queued private message"),"Sent to Codex");
        assert_eq!(safe_line("secret"),"Check dootz status");
    }
    #[test]
    fn detects_exit_without_restarting(){
        let mut children=Children{relay:Some(super::super::node().arg("--version").stdout(Stdio::null()).spawn().unwrap()),..Default::default()};
        children.relay.as_mut().unwrap().wait().unwrap();
        assert_eq!(children.status()["ended"],true);
        assert!(children.relay.is_none());
    }
}
