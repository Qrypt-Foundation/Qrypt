// CI deals the long offline suites out to parallel jobs. No scenario may fall between them, and a mistyped name must fail.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { pick } from "./lib/pick.ts";

const names = Array.from({ length: 17 }, (_, i) => `scenario ${String.fromCharCode(97 + i)}`);

test("the shares of a suite hold every scenario exactly once", () => {
  for (let of = 1; of <= names.length; of++) {
    const dealt = Array.from({ length: of }, (_, i) => pick(names, [`${i + 1}/${of}`])).flat();
    assert.deepEqual(dealt.sort(), names);
  }
});
test("CI's groups hold every share of every suite they split", () => {
  const groups = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "scripts/test-offline.ts", "--groups"], { encoding: "utf8" })) as string[];
  const shares = groups.flatMap((g) => /^(.*) (\d+) of (\d+)$/.exec(g)?.slice(1, 4) ?? []);
  assert(shares.length > 0);
  for (let i = 0; i < shares.length; i += 3) {
    const [suite, , of] = shares.slice(i, i + 3);
    for (let n = 1; n <= Number(of); n++) assert(groups.includes(`${suite} ${n} of ${of}`), `${suite} ${n} of ${of}`);
  }
});
test("a name that no scenario has, and a share that cannot be, are refused", () => {
  assert.throws(() => pick(names, ["scenario z"]), /no scenario is called "scenario z"/);
  assert.throws(() => pick(names, ["scenario a", "scenario z"]), /no scenario/);
  for (const share of ["0/3", "4/3", "1/18"]) assert.throws(() => pick(names, [share]), /cannot run share/);
  assert.throws(() => pick(names, ["1/2", "scenario a"]), /cannot run share/);
});
test("names choose scenarios, and none chooses all", () => {
  assert.deepEqual(pick(names, ["scenario c"]), ["scenario c"]);
  assert.deepEqual(pick(names, []), names);
});
