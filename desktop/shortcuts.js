// Windows Script Host. Both shortcuts point at the same exe and its embedded icon.
var shell = new ActiveXObject("WScript.Shell");
var folders = ["Desktop", "Programs"];
for (var i = 0; i < folders.length; i++) {
  var folder = shell.SpecialFolders.Item(folders[i]);
  if (!folder) throw new Error("Cannot find " + folders[i]);
  var shortcut = shell.CreateShortcut(folder + "\\dootz.lnk");
  shortcut.TargetPath = WScript.Arguments.Item(0);
  shortcut.Arguments = "";
  shortcut.WorkingDirectory = WScript.Arguments.Item(1);
  shortcut.IconLocation = WScript.Arguments.Item(0) + ",0";
  shortcut.Description = "dootz";
  shortcut.Save();
}
