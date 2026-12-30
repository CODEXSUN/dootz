Changes: Added guarded Windows task mode for cxship-coditz-5000 with task health wait, one task start after timeout, fixed task restart commands, port-free wait, stop monitoring, and window-close safety. Classic child mode remains when the task or D:/cx-app/coditz/current.txt is missing. Version and changelog updated to 2.0.11.


Commit: ab59d9a — T710: Use the Windows coditz task


Checks:
Point 1: PASS — “task mode is ready immediately when the task already serves health on occupied ports”; test/desktop-services-task.test.ts.
Point 2: PASS — “task mode waits then starts a slow task once and never needs owned children”; test/desktop-services-task.test.ts.
Point 3: PASS — “task mode restart api, web, all and recover ends and starts only the fixed task”; test/desktop-services-task.test.ts. Commands use fixed task name and fixed schtasks arguments in src/desktop-services.ts.
Point 4: PASS — “closing the window leaves task mode alive and the monitor reports a stopped task”; test/desktop-services-task.test.ts. Reopening sees the already healthy task in the Point 1 test.
Point 5: PASS — restart test confirms mode is checked before every restart; same test. Stop monitor reports “stopped” within its configured polling interval; Point 4 test.
Point 6: PASS — task-mode tests use a fake task runner and allocated ephemeral ports; task missing/current.txt missing fallback tests pass; test/desktop-services-task.test.ts. No real task or ports 5000/5500 were touched.
pnpm test: 149 passed, 3 skipped, 0 failed. pnpm typecheck: passed.


Assumptions: The Dootz Tauri binary launches the TypeScript CLI from the installed Dootz folder; no Rust changes require a rebuild.


Open: Close and reopen the Dootz desktop window to load the updated service code. No desktop rebuild is needed. No real task, relay, or desktop window was restarted.
