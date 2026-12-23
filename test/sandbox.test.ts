import test from "node:test";
import assert from "node:assert/strict";
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { agent, answers } from "../server/login.ts";
import { compare, probe } from "../server/probe.ts";
import { appFolder, command, readFinished, runBlender, SANDBOX, SCRIPTS } from "../server/sandbox.ts";
import { findBlender } from "../server/workshop.ts";

async function folder(t: test.TestContext) {
  const at = await realpath(await mkdtemp(path.join(tmpdir(), "vr-lsd-sandbox-")));
  t.after(() => rm(at, { recursive: true }));
  return at;
}

test("Blender is wrapped in the sandbox, with real paths and its whole app", async (t) => {
  const at = await folder(t);
  const program = path.join(at, "Blender.app", "Contents", "MacOS", "Blender");
  await mkdir(path.dirname(program), { recursive: true });
  await writeFile(program, "");
  await symlink(at, path.join(at, "shortcut"));
  const [run, args] = await command(path.join(at, "shortcut", "Blender.app", "Contents", "MacOS", "Blender"), ["--background"], path.join(at, "shortcut"), "/usr/bin/sandbox-exec");
  assert.equal(run, "/usr/bin/sandbox-exec");
  const rules = await realpath(path.join(SCRIPTS, "sandbox.sb"));
  assert.deepEqual(args, ["-D", `WORK=${at}`, "-D", `BLENDER=${at}/Blender.app`, "-D", `SCRIPTS=${path.dirname(rules)}`, "-f", rules, program, "--background"]);
  assert.deepEqual(await command("blender", ["-b"], at, null), ["blender", ["-b"]]);
  assert.equal(appFolder("/opt/blender-5.3/blender"), "/opt/blender-5.3");
});

test("the rules use only the names they are given, and their brackets match", async () => {
  const rules = (await readFile(path.join(SCRIPTS, "sandbox.sb"), "utf8")).replace(/;.*$/gm, "");
  assert.deepEqual([...new Set([...rules.matchAll(/\(param "(\w+)"\)/g)].map((m) => m[1]))].sort(), ["BLENDER", "SCRIPTS", "WORK"]);
  let depth = 0;
  for (const c of rules.replace(/"[^"]*"/g, "")) {
    depth += c === "(" ? 1 : c === ")" ? -1 : 0;
    assert.ok(depth >= 0);
  }
  assert.equal(depth, 0);
});

test("Blender gets a folder of its own as its home, which is gone afterwards", async (t) => {
  const at = await folder(t);
  const blender = path.join(at, "blender");
  await writeFile(blender, '#!/bin/sh\nprintf "%s|%s|%s" "$HOME" "$TMPDIR" "$PWD"\n');
  await chmod(blender, 0o755);
  const work = await runBlender(blender, "build.py", () => [], async (work, printed) => (assert.equal(printed, `${work}|${work}|${work}`), work), { sandbox: null });
  await assert.rejects(readFile(work), /ENOENT/);
});

test("only a real model file of a sensible size is taken", async (t) => {
  const at = await folder(t);
  const file = (name: string) => path.join(at, name);
  await writeFile(file("good"), "glTF and the rest");
  await writeFile(file("secret"), "glTF secrets elsewhere");
  await writeFile(file("other"), "something else entirely");
  await symlink(file("secret"), file("link"));
  assert.equal((await readFinished(file("good"), 100)).toString(), "glTF and the rest");
  await assert.rejects(readFinished(file("link"), 100), /ELOOP/);
  await assert.rejects(readFinished(file("other"), 100), /not a model/);
  await assert.rejects(readFinished(file("good"), 15), /usable/);
  await assert.rejects(readFinished(at, 100));
  await link(file("secret"), file("second name"));
  await assert.rejects(readFinished(file("second name"), 100), /usable/);
});

test("the login settings carry no secrets and survive odd folder names", () => {
  const file = agent("/opt/homebrew/bin/node", ["--blender", "--home"], { PORT: "9000", BLENDER: "/Apps & <more>/Blender", PASSCODE: "hush", ANTHROPIC_API_KEY: "sk-private" });
  assert.match(file, /<key>PORT<\/key><string>9000<\/string>/);
  assert.match(file, /\/Apps &amp; &lt;more&gt;\/Blender/);
  assert.doesNotMatch(file, /hush|sk-private/);
});

test("a port that nobody listens on is noticed", async () => assert.equal(await answers(9, 2), false));

test("a rule that does not hold is reported, and so is one that proves nothing", () => {
  const said: string[] = [];
  const it = (worked: boolean) => ({ worked, note: "" });
  const open = { net: it(true), file: it(true), app: it(false), "write to its own folder": it(true) };
  const closed = { net: it(false), file: it(true), app: it(false), "write to its own folder": it(true) };
  assert.equal(compare(open, closed, (line) => said.push(line)), 1);
  assert.deepEqual(said.map((line) => line.slice(0, 4)), ["ok  ", "BAD ", "ok  ", "ok  "]);
  assert.match(said[2]!, /proves nothing/);
});

const blender = await findBlender();
test("real Blender runs the probe, and the sandbox holds where there is one", { skip: blender ? false : "Blender is not installed here" }, async () => {
  const open = await probe(blender!, null);
  for (const what of ["read a file in the home folder", "connect to this computer", "start another program", "write to its own folder"]) assert.ok(open[what]?.worked, what);
  if (SANDBOX) assert.equal(compare(open, await probe(blender!, SANDBOX), console.log), 0);
});
