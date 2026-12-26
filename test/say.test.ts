import assert from "node:assert/strict";
import test from "node:test";
import { sendMessage } from "../src/say.ts";

const fake = (wake: () => unknown, calls: string[]) => async <T>(method: string, path: string, body?: unknown) => {
  calls.push(`${method} ${path} ${JSON.stringify(body)}`);
  return (path.endsWith("/wake") ? wake() : { queued: true }) as T;
};
const input = { to: "tlabs", from: "sutra", text: "please post it" };

test("a message also wakes its receiver, after it is stored", async () => {
  const calls: string[] = [];
  assert.equal(await sendMessage(fake(() => ({ id: 5 }), calls), input), "sent to tlabs and woken");
  assert.deepEqual(calls, [
    'POST /deliveries {"worker":"tlabs","body":"[coditz] from sutra: please post it"}',
    'POST /workers/tlabs/wake {"note":"message from sutra"}',
  ]);
});

test("a refused wake is told, and the message still counts as sent", async () => {
  const calls: string[] = [];
  assert.match(await sendMessage(fake(() => { throw new Error("cdz has no bound chat"); }, calls), { ...input, to: "cdz" }), /queued for cdz, NOT woken: cdz has no bound chat/);
  assert.equal(calls.length, 2);
  assert.match(await sendMessage(fake(() => null, []), input), /NOT woken: not active/);
});

test("quiet sends without a wake", async () => {
  const calls: string[] = [];
  assert.match(await sendMessage(fake(() => ({ id: 1 }), calls), { ...input, quiet: true }), /not woken \(--quiet\)/);
  assert.equal(calls.length, 1);
});

test("a message that cannot be stored is an error, and nobody is woken", async () => {
  const calls: string[] = [];
  const api = async <T>(_m: string, path: string): Promise<T> => { calls.push(path); throw new Error("Worker 'x' not found"); };
  await assert.rejects(sendMessage(api, { ...input, to: "x" }), /not found/);
  assert.deepEqual(calls, ["/deliveries"]);
});
