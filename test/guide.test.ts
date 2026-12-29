import assert from "node:assert/strict";
import {test} from "node:test";
import {formatGuide} from "../src/guide.ts";

test("next stays compatible with old servers and shows three faults before the checklist",()=>{
 assert.equal(formatGuide(),"");
 const text=formatGuide({faults:["Ports","Version","Tests","Other"],points:[{number:"2",text:"Print"}]});
 assert.ok(!text.includes("Other"));
 assert.match(text,/Ports · Version · Tests\nOne proof/);
 assert.ok(text.endsWith("[ ] 2. Print"));
});
