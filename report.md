Changes: Added guarded Windows task mode for cxship-coditz-5000 with task health wait, one task start after timeout, fixed task restart commands, port-free wait, stop monitoring, and window-close safety. Monitoring follows classic-to-task mode changes after restart. desktop/settings.json keeps the source path in coditz and sets coditz_live to D:/cx-app/coditz; task detection reads that value and defaults to coditz. Version and changelog updated to 2.0.11.


Commit: e4241ef — T710: Read live Coditz path from settings. Release subject: #2.0.11 - Use the Windows coditz task.


Checks:
Point 1: test “task mode is ready immediately when the task already serves health on occupied ports” passed, file test/desktop-services-task.test.ts.
Path setting: test “live Coditz path uses the named setting and defaults to the source path” passed, file test/desktop-services-task.test.ts.
Point 2: test “task mode waits then starts a slow task once and never needs owned children” passed, file test/desktop-services-task.test.ts.
Point 3: test “task mode restart api, web, all and recover ends and starts only the fixed task” passed, file test/desktop-services-task.test.ts; fixed task name and schtasks arguments are in src/desktop-services.ts.
Point 4: test “closing the window leaves task mode alive and the monitor reports a stopped task” passed, file test/desktop-services-task.test.ts; reopening sees the already healthy task in the Point 1 test.
Point 5: test “a classic-to-task restart switches monitoring to task health” passed and checked mode before restart; file test/desktop-services-task.test.ts. The test confirms the stopped notice after the fake task ends.
Point 6: test task-mode tests passed with a fake task runner and allocated ephemeral ports; task missing and current.txt missing fallback tests passed; file test/desktop-services-task.test.ts. No real task or ports 5000/5500 were touched.
pnpm test: 151 passed, 3 skipped, 0 failed. pnpm typecheck: passed.


Assumptions: The Dootz Tauri binary launches the TypeScript CLI from the installed Dootz folder; no Rust changes require a rebuild.


Open: Close and reopen the Dootz desktop window to load the updated service code. No desktop rebuild is needed. No real task, relay, or desktop window was restarted.
