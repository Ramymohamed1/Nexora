import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { publicPayload } from "../src/lib/activityPayload";

// Every seeded activity payload, as authored.
const seeded: any[] = [...readFileSync("prisma/seeds/03_hardware_activities.sql", "utf8").matchAll(/'(\{"(?:[^']|'')*\})'/g)]
  .map((m) => JSON.parse(m[1].replaceAll("''", "'")));
const ids = (list: any[]) => list.map((x) => x.id);

test("seed parser sees every activity", () => assert.equal(seeded.length, 388));

test("ordering activities are never served in the required order", () => {
  const ordering = seeded.filter((p) => p.config?.required_order);
  assert.equal(ordering.length, 4);
  for (const p of ordering) {
    const served = ids((publicPayload(p) as any).config.palette);
    assert.deepEqual([...served].sort(), ids(p.config.palette).sort(), "same steps");
    assert.notDeepEqual(served.filter((id) => p.config.required_order.includes(id)), p.config.required_order, p.id);
  }
});

test("the right entry is not given away by being first", () => {
  const seen: Record<string, { first: number; total: number }> = {};
  const count = (name: string, authored: any[] | undefined, served: any[] | undefined) => {
    const right = new Set((authored ?? []).filter((x) => x.correct === true).map((x) => x.id));
    if (!right.size) return;
    const s = (seen[name] ??= { first: 0, total: 0 });
    s.total++;
    if (right.has(served![0].id)) s.first++;
  };
  for (const p of seeded) {
    if (!p.config) continue;
    const out = (publicPayload(p) as any).config;
    for (const key of ["hypotheses", "fixes", "verify", "symptom_options", "justifications"]) count(key, p.config[key], out[key]);
    for (const key of ["check_questions", "follow_up_questions"])
      for (const q of p.config[key] ?? []) count("sub_questions", q.options, out[key].find((x: any) => x.id === q.id).options);
  }
  assert.equal(Object.keys(seen).length, 6);
  for (const [name, s] of Object.entries(seen)) assert.ok(s.first < s.total * 0.75, `${name}: ${s.first}/${s.total} served first`);
});

test("draggable items are not listed in the order of their targets", () => {
  let checked = 0;
  for (const p of seeded) {
    const { targets, items, answer } = p.config ?? {};
    if (!targets || !items || !answer || items.length < 4) continue;
    checked++;
    const order = ids(targets);
    const positions = (publicPayload(p) as any).config.items
      .map((i: any) => order.indexOf([answer[i.id]].flat()[0]))
      .filter((n: number) => n >= 0);
    assert.notDeepEqual(positions, [...positions].sort((a, b) => a - b), p.id);
  }
  assert.ok(checked >= 10);
});

test("served order is stable and does not depend on the authored order", () => {
  const list = ["s1", "s2", "s3", "s4", "s5", "s6"].map((id) => ({ id }));
  const a = publicPayload({ id: "X", config: { palette: list } });
  const b = publicPayload({ id: "X", config: { palette: [...list].reverse() } });
  assert.deepEqual(a, b);
  // plain choice questions keep their authored order (the app honours shuffle_options)
  assert.deepEqual(ids((publicPayload({ options: list }) as any).options), ids(list));
});

test("seeded ids do not spell out the answer", () => {
  const suffixes = new Set<string>();
  for (const p of seeded) {
    for (const q of [...(p.config?.check_questions ?? []), ...(p.config?.follow_up_questions ?? [])]) {
      assert.equal(new Set(ids(q.options)).size, q.options.length);
      suffixes.add(q.options.find((o: any) => o.correct).id.split("_").pop());
    }
    const answers = { ...p.config?.answer, ...p.config?.spec_label_task?.answer };
    for (const [label, target] of Object.entries(answers))
      for (const t of [target].flat())
        assert.ok(!(label.startsWith("lbl_") && String(t).replace(/^(t|line)_/, "") === label.slice(4)), `${p.id}: ${label} -> ${t}`);
  }
  assert.ok(suffixes.size > 1, "the right sub-question option always has the same id suffix");
});
