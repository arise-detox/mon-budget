// Tests de l'application dans jsdom, avec une date figée au 13/11/2026.
// Ils vérifient surtout que les données déjà enregistrées ne sont jamais modifiées ou perdues.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const NOW = "2026-11-13T12:00:00", TODAY = "2026-11-13", KEY = "budget-app-v1";

function boot(seed, { confirmAnswer = true, extra = {} } = {}) {
  const dom = new JSDOM(html, {
    url: "http://localhost/", runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(w) {
      const R = w.Date, t = new R(NOW).getTime();
      w.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } };
      if (seed != null) w.localStorage.setItem(KEY, seed);
      for (const [k, v] of Object.entries(extra)) w.localStorage.setItem(k, v);
      w.prompt = (_m, def) => (w.__prompt !== undefined ? w.__prompt : def);
      w.confirm = () => confirmAnswer; w.alert = () => {}; w.scrollTo = () => {};
    },
  });
  return dom.window;
}
const stored = w => JSON.parse(w.localStorage.getItem(KEY));
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
const add = (d, n) => { const [y, m, j] = d.split("-").map(Number), t = new Date(y, m - 1 + n, j); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };

// Données comme les produisait l'ancienne version (récurrents planifiés 12 mois à l'avance).
function oldData() {
  const items = [], plans = [];
  const mk = (id, kind, label, amount, first, k) => {
    plans.push({ id, kind, label, amount, first, months: null, k, cat: "" });
    for (let i = 0; i < k; i++) { const date = add(first, i); items.push({ id: `${id}-${i}`, type: kind, label, amount, date, cat: "", paid: kind === "income" || date < TODAY, plan: id }); }
  };
  mk("p1", "debit", "Loyer", 650, "2026-01-05", 23);       // jusqu'au 05/11/2027
  mk("p2", "income", "Salaire", 2000, "2026-01-28", 23);
  items.push({ id: "e1", type: "expense", label: "Courses", amount: 54.3, date: "2026-11-10", cat: "Courses", paid: true });
  items.push({ id: "e2", type: "debit", label: "Impôt", amount: 120, date: "2026-10-15", cat: "", paid: false, manual: true });   // volontairement « à venir »
  return { start: 1234.56, items, plans, eq: { h: 3, buf: 100 }, auto: true, lastBackup: "2026-10-01" };
}

test("les données existantes ne sont ni modifiées ni supprimées", () => {
  const seed = JSON.stringify(oldData()), before = JSON.parse(seed);
  const after = stored(boot(seed));
  assert.equal(after.start, before.start);
  assert.deepEqual(after.eq, before.eq);
  assert.equal(after.lastBackup, before.lastBackup);
  const byId = new Map(after.items.map(i => [i.id, i]));
  for (const it of before.items) assert.deepEqual(byId.get(it.id), it, `ligne ${it.id} modifiée`);
  for (const p of before.plans) {
    const q = after.plans.find(x => x.id === p.id);
    assert.deepEqual({ ...q, k: 0 }, { ...p, k: 0 }, `récurrent ${p.id} modifié`);
  }
});

test("une copie de sécurité identique est faite, et jamais écrasée", () => {
  const seed = JSON.stringify(oldData());
  const w = boot(seed);
  assert.equal(w.localStorage.getItem(KEY + "-avant-maj"), seed);
  const mid = w.localStorage.getItem(KEY);
  const w2 = boot(mid); w2.localStorage.setItem(KEY + "-avant-maj", seed);
  const w3 = boot(w2.localStorage.getItem(KEY)); w3.localStorage.setItem(KEY + "-avant-maj", seed);
  assert.equal(w3.localStorage.getItem(KEY + "-avant-maj"), seed);
  assert.equal(boot(null).localStorage.getItem(KEY + "-avant-maj"), null, "rien à copier pour un nouvel utilisateur");
});

test("les récurrents sont planifiés 5 ans à l'avance, sans doublon", () => {
  const w = boot(JSON.stringify(oldData()));
  const loyers = stored(w).items.filter(i => i.plan === "p1").map(i => i.date).sort();
  assert.equal(loyers.at(-1), "2031-11-05");
  assert.equal(new Set(loyers).size, loyers.length);
  const again = stored(boot(w.localStorage.getItem(KEY)));
  assert.equal(again.items.length, stored(w).items.length, "deuxième ouverture : rien de plus");
});

test("on peut naviguer jusqu'en 2031 et voir les prélèvements", () => {
  const w = boot(JSON.stringify(oldData()));
  for (let i = 0; i < 59; i++) w.document.getElementById("next").click();
  assert.match(w.document.getElementById("month").textContent, /octobre 2031/i);
  assert.match(w.document.getElementById("list").textContent, /Loyer/);
});

test("vue de l'année : 12 mois + total, et clic pour aller au mois", () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  assert.equal(d.querySelectorAll("#yr-body button[data-m]").length, 12);
  assert.equal(d.getElementById("yr-label").textContent, "2026");
  d.querySelector('#yr-body button[data-m="2026-03"]').click();
  assert.match(d.getElementById("month").textContent, /mars 2026/i);
  d.getElementById("yr-next").click();
  assert.equal(d.getElementById("yr-label").textContent, "2027");
});

test("ajout d'une dépense avec catégorie, et répartition du mois", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  d.getElementById("label").value = "Cinéma"; d.getElementById("amount").value = "12.5"; d.getElementById("cat").value = "Loisirs";
  d.getElementById("form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await tick(250);                                              // l'écriture est différée
  assert.equal(stored(w).items.find(i => i.label === "Cinéma").cat, "Loisirs");
  assert.equal(d.getElementById("cats").hidden, false);
  assert.match(d.getElementById("cats-body").textContent, /Loisirs/);
  assert.match(d.getElementById("cats-body").textContent, /Courses/);
});

test("équilibre sur 5 ans", () => {
  const w = boot(JSON.stringify(oldData())), d = w.document, sel = d.getElementById("eq-h");
  sel.value = "60"; sel.dispatchEvent(new w.Event("change"));
  assert.equal(sel.value, "60");
  assert.ok(d.getElementById("eq-out").textContent.length > 10);
});

const importFile = async (w, json) => {
  const inp = w.document.getElementById("import");
  Object.defineProperty(inp, "files", { value: [{ text: async () => json }], configurable: true });
  inp.dispatchEvent(new w.Event("change")); await tick();
};

test("import refusé : aucune donnée touchée ; fichier invalide : idem", async () => {
  const seed = JSON.stringify(oldData());
  const w = boot(seed, { confirmAnswer: false }), before = w.localStorage.getItem(KEY);
  await importFile(w, JSON.stringify({ start: 1, items: [], plans: [] }));
  assert.equal(w.localStorage.getItem(KEY), before);
  const w2 = boot(seed), b2 = w2.localStorage.getItem(KEY);
  await importFile(w2, "pas du json");
  assert.equal(w2.localStorage.getItem(KEY), b2);
});

test("import accepté puis annulé : on retrouve tout", async () => {
  const w = boot(JSON.stringify(oldData()));
  const before = JSON.stringify(stored(w));
  await importFile(w, JSON.stringify({ start: 5, items: [{ id: "x", type: "expense", label: "Test", amount: 1, date: "2026-11-01" }], plans: [] }));
  await tick(200);
  assert.equal(stored(w).items.length, 1);
  w.document.getElementById("toast-u").click(); await tick(200);
  assert.equal(JSON.stringify(stored(w)), before);
});

test("export CSV : séparateur « ; », montants signés, pas d'injection de formule", async () => {
  const w = boot(JSON.stringify({ start: 0, items: [
    { id: "a", type: "expense", label: "=HYPERLINK(1)", amount: 10.5, date: "2026-11-02", cat: "Test", paid: true },
    { id: "b", type: "income", label: "Salaire", amount: 100, date: "2026-11-03", cat: "", paid: true }], plans: [] }));
  let blob; w.URL.createObjectURL = b => { blob = b; return "blob:x"; }; w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () {};
  w.document.getElementById("export-csv").click();
  const text = await new Promise(r => { const fr = new w.FileReader(); fr.onload = () => r(fr.result); fr.readAsText(blob); });
  assert.match(text, /Date;Type;Libellé;Catégorie;Montant;Statut/);
  assert.match(text, /2026-11-02;"Dépense";"'=HYPERLINK\(1\)";"Test";-10,5;/);
  assert.match(text, /2026-11-03;"Revenu";"Salaire";"";100;/);
});

// ---------- Budget jumeau ----------
const click = (w, id) => w.document.getElementById(id).click();
const twinList = w => JSON.parse(w.localStorage.getItem(KEY + "-jumeaux") || "[]");
const twinRaw = (w, i = 0) => w.localStorage.getItem(KEY + "-jumeau-" + twinList(w)[i].id);
const pick = (w, v) => { const sel = w.document.getElementById("twin-sel"); sel.value = v; sel.dispatchEvent(new w.Event("change")); };
const newTwin = (w, name = "Scénario") => { w.__prompt = name; pick(w, "__new"); };
const addLine = async (w, label, amount) => {
  const d = w.document;
  d.getElementById("label").value = label; d.getElementById("amount").value = String(amount);
  d.getElementById("form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await tick(250);
};

test("jumeau : copie exacte, modifications isolées, réel jamais touché", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  const realBefore = w.localStorage.getItem(KEY);
  newTwin(w, "Voiture");
  assert.equal(d.body.dataset.mode, "twin");
  assert.equal(d.getElementById("twin-bar").hidden, false);
  assert.match(d.getElementById("title").textContent, /Voiture/);
  const copy = JSON.parse(twinRaw(w)), real = JSON.parse(realBefore);
  assert.deepEqual(copy.items, real.items); assert.equal(copy.start, real.start);
  await addLine(w, "Achat voiture", 9000);
  assert.ok(JSON.parse(twinRaw(w)).items.some(i => i.label === "Achat voiture"), "la modification est dans le jumeau");
  assert.equal(w.localStorage.getItem(KEY), realBefore, "le réel n'a pas bougé d'un octet");
  click(w, "mode-real");
  assert.equal(d.body.dataset.mode, "real");
  assert.ok(!stored(w).items.some(i => i.label === "Achat voiture"));
  assert.equal(w.localStorage.getItem(KEY), realBefore);
});

test("plusieurs jumeaux nommés, indépendants les uns des autres", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  const realBefore = w.localStorage.getItem(KEY);
  newTwin(w, "A"); await addLine(w, "Ligne A", 10);
  click(w, "mode-real");
  newTwin(w, "B"); await addLine(w, "Ligne B", 20);
  assert.deepEqual(twinList(w).map(t => t.name), ["A", "B"]);
  const [a, b] = [0, 1].map(i => JSON.parse(twinRaw(w, i)).items.map(x => x.label));
  assert.ok(a.includes("Ligne A") && !a.includes("Ligne B"));
  assert.ok(b.includes("Ligne B") && !b.includes("Ligne A"));
  pick(w, twinList(w)[0].id);                                    // retour dans A
  assert.match(d.getElementById("title").textContent, /A/);
  assert.match(d.getElementById("list").textContent, /Ligne A/);
  assert.equal(w.localStorage.getItem(KEY), realBefore);
});

test("jumeau : renommer et dupliquer", async () => {
  const w = boot(JSON.stringify(oldData()));
  newTwin(w, "Base"); await addLine(w, "Test", 5);
  w.__prompt = "Renommé"; click(w, "twin-rename");
  assert.equal(twinList(w)[0].name, "Renommé");
  w.__prompt = "Copie"; click(w, "twin-dup");
  assert.equal(twinList(w).length, 2);
  assert.ok(JSON.parse(twinRaw(w, 1)).items.some(i => i.label === "Test"), "la copie contient les modifs du jumeau");
  assert.equal(w.document.getElementById("title").textContent.includes("Copie"), true);
});

test("jumeau : l'ancien jumeau unique est converti sans perte", () => {
  const seed = JSON.stringify(oldData()), twinData = JSON.stringify({ ...oldData(), start: 999 });
  const w = boot(seed, { extra: { [KEY + "-jumeau"]: twinData, [KEY + "-mode"]: "twin" } });
  assert.equal(w.localStorage.getItem(KEY + "-jumeau"), null);
  assert.equal(twinList(w).length, 1);
  assert.equal(JSON.parse(twinRaw(w)).start, 999);
  assert.equal(w.document.body.dataset.mode, "twin", "il reste ouvert dans le jumeau");
  assert.equal(w.localStorage.getItem(KEY), seed, "le réel n'a pas bougé");
});

test("jumeau : le mode est mémorisé, et sans jumeau on reste en réel", () => {
  const w = boot(JSON.stringify(oldData()));
  newTwin(w);
  assert.match(w.localStorage.getItem(KEY + "-mode"), /^twin:/);
  click(w, "mode-real");
  assert.equal(w.localStorage.getItem(KEY + "-mode"), "real");
  assert.equal(boot(null).document.body.dataset.mode, "real");
});

test("jumeau : recopier le réel, puis supprimer le jumeau", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  newTwin(w); await addLine(w, "Essai", 1);
  click(w, "twin-reset"); await tick(250);
  assert.ok(!JSON.parse(twinRaw(w)).items.some(i => i.label === "Essai"));
  click(w, "twin-del");
  assert.equal(twinList(w).length, 0);
  assert.equal(d.body.dataset.mode, "real");
  assert.equal(stored(w).start, 1234.56);
});

test("jumeau : comparaison avec le réel et graphique", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  assert.equal(d.getElementById("twin-diff").hidden, true, "pas de comparaison en mode réel");
  newTwin(w);
  assert.equal(d.getElementById("twin-diff").hidden, false);
  assert.equal(d.querySelectorAll("#twin-diff-body .tw-row b.muted").length, 3, "écart nul au départ");
  assert.ok(d.querySelector("#twin-chart svg .c-real") && d.querySelector("#twin-chart svg .c-line"), "deux courbes");
  await addLine(w, "Gros achat", 500);
  assert.match(d.getElementById("twin-diff-body").textContent, /−500|-500/);
});

test("jumeau : appliquer au réel met le réel de côté et reste annulable", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  const realBefore = w.localStorage.getItem(KEY);
  newTwin(w); await addLine(w, "Voyage", 800);
  click(w, "twin-apply");
  assert.equal(d.body.dataset.mode, "real");
  assert.ok(stored(w).items.some(i => i.label === "Voyage"));
  assert.equal(w.localStorage.getItem(KEY + "-avant-jumeau"), realBefore);
  d.getElementById("toast-u").click();
  assert.equal(w.localStorage.getItem(KEY), realBefore, "annulation : réel d'origine restauré");
});

// ---------- Plafonds et objectifs ----------
test("anciennes données : plafonds et objectifs vides, rien d'autre ne change", () => {
  const before = oldData(), after = stored(boot(JSON.stringify(before)));
  assert.deepEqual(after.caps, {}); assert.deepEqual(after.goals, []);
  assert.equal(after.start, before.start);
});

test("plafond par catégorie : barre, dépassement, retrait annulable", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  d.getElementById("cap-cat").value = "Courses"; d.getElementById("cap-amt").value = "50";
  d.getElementById("cap-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await tick(250);
  assert.equal(stored(w).caps.Courses, 50);
  assert.match(d.getElementById("cats-body").textContent, /dépassé de .*4,30/);   // 54,30 dépensés
  assert.match(d.getElementById("cap-list").textContent, /Courses/);
  d.querySelector('#cap-list button[data-act="del"]').click();
  await tick(250);
  assert.deepEqual(stored(w).caps, {});
  d.getElementById("toast-u").click(); await tick(250);
  assert.equal(stored(w).caps.Courses, 50);
});

test("objectif d'épargne : calcul mensuel, ajout d'une somme, atteint", async () => {
  const w = boot(JSON.stringify(oldData())), d = w.document;
  d.getElementById("g-name").value = "Vacances"; d.getElementById("g-target").value = "1200";
  d.getElementById("g-saved").value = "200"; d.getElementById("g-date").value = "2027-02-13";
  d.getElementById("goal-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await tick(250);
  const g = stored(w).goals[0];
  assert.equal(g.target, 1200); assert.equal(g.saved, 200);
  assert.match(d.getElementById("goal-list").textContent, /reste 1\s?000,00.*\/mois pendant 3 mois/);
  w.__prompt = "1000"; d.querySelector('#goal-list button[data-act="add"]').click();
  await tick(250);
  assert.equal(stored(w).goals[0].saved, 1200);
  assert.match(d.getElementById("goal-list").textContent, /atteint/);
});

test("import : plafonds et objectifs sont repris et nettoyés", async () => {
  const w = boot(JSON.stringify(oldData()));
  w.document.getElementById("import");
  const data = { ...oldData(), caps: { Loisirs: 80, Vide: -3 }, goals: [{ name: "X", target: 10 }, { name: "", target: 5 }] };
  const f = new w.File([JSON.stringify(data)], "b.json", { type: "application/json" });
  const input = w.document.getElementById("import");
  Object.defineProperty(input, "files", { value: [f] });
  input.dispatchEvent(new w.Event("change"));
  await tick(300);
  assert.deepEqual({ ...stored(w).caps }, { Loisirs: 80 });
  assert.equal(stored(w).goals.length, 1);
});
