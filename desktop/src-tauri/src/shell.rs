use super::{control, prefs,restore,save};
use tauri::{Manager,menu::{Menu,MenuItem},tray::TrayIconBuilder};
use windows_sys::Win32::{Foundation::{GetLastError,ERROR_ALREADY_EXISTS},System::Threading::{CreateEventW,SetEvent,WaitForSingleObject,INFINITE},UI::WindowsAndMessaging::{MessageBoxW,MB_ICONQUESTION,MB_YESNO,MB_DEFBUTTON2,IDYES}};
fn wide(text:&str)->Vec<u16>{text.encode_utf16().chain([0]).collect()}
pub fn confirm(text:&str)->bool{
    unsafe{MessageBoxW(std::ptr::null_mut(),wide(text).as_ptr(),wide("dootz").as_ptr(),MB_ICONQUESTION|MB_YESNO|MB_DEFBUTTON2)==IDYES}
}
// Windows owns this event until process exit. A second launch only signals Open.
pub fn instance()->Option<usize>{
    unsafe{
        let name=if cfg!(feature="fixture"){"Local\\com.codexsun.dootz.fixture"}else{"Local\\com.codexsun.dootz.open"};
        let event=CreateEventW(std::ptr::null(),0,0,wide(name).as_ptr());
        if event.is_null(){return None}
        if GetLastError()==ERROR_ALREADY_EXISTS{SetEvent(event);return None}
        Some(event as usize)
    }
}
fn show(app:&tauri::AppHandle){
    if let Some(w)=app.get_webview_window("main"){
        let _=w.show();let _=w.unminimize();let _=w.set_focus();
        let _=w.eval("document.dispatchEvent(new Event('visibilitychange'))");
    }
}
fn quit(app:&tauri::AppHandle){
    let result=app.state::<control::State>().lock().unwrap().close();
    if result.is_ok(){app.exit(0)}else{show(app)}
}
pub fn setup(app:&mut tauri::App,event:usize)->Result<(),Box<dyn std::error::Error>>{
    restore(&app.get_webview_window("main").unwrap());
    let handle=app.handle().clone();
    std::thread::spawn(move||while unsafe{WaitForSingleObject(event as _,INFINITE)}==0{show(&handle)});
    let open=MenuItem::with_id(app,"open","Open",true,None::<&str>)?;
    let pause=MenuItem::with_id(app,"pause","Pause",true,None::<&str>)?;
    let stop=MenuItem::with_id(app,"stop","Stop and close",true,None::<&str>)?;
    let menu=Menu::with_items(app,&[&open,&pause,&stop])?;
    TrayIconBuilder::new().icon(app.default_window_icon().unwrap().clone())
        .tooltip("dootz").menu(&menu).on_menu_event(|app,e|match e.id.as_ref(){
            "open"=>show(app),
            "pause"=>{if control::pause("pause").is_err(){show(app)}},
            "stop"=>quit(app),
            _=>{}
        }).build(app)?;
    Ok(())
}
pub fn window_event(w:&tauri::Window,event:&tauri::WindowEvent){
    if let tauri::WindowEvent::CloseRequested{api,..}=event{
        api.prevent_close();
        save(w);
        let path=prefs(w.app_handle()).map(|p|p.with_file_name("close-choice"));
        let tray=match path.as_ref().and_then(|p|std::fs::read_to_string(p).ok()).as_deref(){
            Some("tray")=>true,Some("stop")=>false,
            _=>{
                let keep=confirm("Keep working in the tray?\n\nYes: Keep working in the tray\nNo: Stop and close\n\nThis choice will be saved. Outside programs stay on.");
                if let Some(p)=path{let _=std::fs::write(p,if keep{"tray"}else{"stop"});}
                keep
            }
        };
        if tray{let _=w.hide();}else{quit(w.app_handle())}
    }
}
