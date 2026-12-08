import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = fs.realpathSync(process.argv[2] ?? ".");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 24);

const listModules = (dir) => {
  const out = {};
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const p = path.join(dir, name);
    if (name.startsWith("@")) {
      const st = fs.lstatSync(p);
      if (st.isDirectory()) {
        for (const sub of fs.readdirSync(p)) out[`${name}/${sub}`] = path.join(p, sub);
        continue;
      }
    }
    out[name] = p;
  }
  return out;
};

const resolveEntry = (p) => {
  const st = fs.lstatSync(p);
  if (!st.isSymbolicLink()) return { kind: "real", target: p };
  try {
    return { kind: "link", target: fs.realpathSync(p) };
  } catch {
    return { kind: "dangling", target: fs.readlinkSync(p) };
  }
};

const projectDirs = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    if (e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.name === "node_modules") {
      projectDirs.push(dir);
      continue;
    }
    walk(p);
  }
};
walk(root);

const isWorkspacePath = (p) =>
  (p === root || p.startsWith(root + path.sep)) && !p.split(path.sep).includes("node_modules");

const nodes = new Map();
const contentHash = (dir) => {
  const h = crypto.createHash("sha256");
  const rec = (d, rel) => {
    const entries = fs
      .readdirSync(d, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const p = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === "node_modules/.bin" || r === "node_modules/.modules.yaml") continue;
      if (e.isSymbolicLink()) {
        h.update(`L ${r} -> ${fs.readlinkSync(p)}\n`);
      } else if (e.isDirectory()) {
        rec(p, r);
      } else if (e.isFile()) {
        const st = fs.statSync(p);
        h.update(`F ${r} ${st.mode & 0o111 ? "x" : "-"} ${st.size}\n`);
        h.update(fs.readFileSync(p));
      }
    }
  };
  rec(dir, "");
  return h.digest("hex").slice(0, 24);
};

const queue = [];
const nodeFor = (target, viaName) => {
  if (nodes.has(target)) return target;
  if (isWorkspacePath(target)) {
    nodes.set(target, { id: `ws:${path.relative(root, target) || "."}`, deps: {}, ws: true });
    return target;
  }
  let name = viaName;
  let version = "?";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
    name = pkg.name ?? viaName;
    version = pkg.version ?? "?";
  } catch {}
  nodes.set(target, { id: `${name}@${version}`, deps: {}, ws: false, dir: target, viaName });
  queue.push(target);
  return target;
};

const linkDeps = (node, modulesDir, selfPath) => {
  for (const [name, p] of Object.entries(listModules(modulesDir))) {
    if (p === selfPath) continue;
    const r = resolveEntry(p);
    if (r.kind === "dangling") node.deps[name] = "DANGLING";
    else if (r.target === selfPath) continue;
    else node.deps[name] = nodeFor(r.target, name);
  }
};

const projects = {};
for (const dir of projectDirs) {
  const rel = path.relative(root, dir) || ".";
  const target = nodeFor(dir, rel);
  const node = nodes.get(target);
  if (!node.ws) continue;
  linkDeps(node, path.join(dir, "node_modules"), null);
  projects[rel] = node;
}

while (queue.length > 0) {
  const target = queue.pop();
  const node = nodes.get(target);
  const scoped = path.basename(path.dirname(target)).startsWith("@");
  const modulesDir = scoped ? path.dirname(path.dirname(target)) : path.dirname(target);
  if (path.basename(modulesDir) === "node_modules") linkDeps(node, modulesDir, target);
  node.content = contentHash(target);
}

const hoistDir = path.join(root, "node_modules/.pnpm/node_modules");
const hoistNode = { id: "hoist", deps: {}, ws: true };
linkDeps(hoistNode, hoistDir, null);

let cur = new Map();
for (const [k, n] of nodes) cur.set(k, sha(n.ws ? n.id : `${n.id} ${n.content}`));
const base = new Map(cur);
for (let i = 0; i < 40; i++) {
  const next = new Map();
  for (const [k, n] of nodes) {
    const deps = Object.entries(n.deps)
      .map(([name, t]) => `${name}=${t === "DANGLING" ? t : cur.get(t)}`)
      .sort()
      .join(",");
    next.set(k, sha(`${base.get(k)}|${deps}`));
  }
  cur = next;
}

const out = { projects: {}, hoist: {}, instances: {}, counts: {} };
for (const [rel, node] of Object.entries(projects)) {
  out.projects[rel] = Object.fromEntries(
    Object.entries(node.deps)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, t]) => [name, t === "DANGLING" ? t : `${nodes.get(t).id}#${cur.get(t)}`]),
  );
}
for (const [name, t] of Object.entries(hoistNode.deps).sort(([a], [b]) => (a < b ? -1 : 1))) {
  out.hoist[name] = t === "DANGLING" ? t : `${nodes.get(t).id}#${cur.get(t)}`;
}
for (const [k, n] of nodes) {
  if (n.ws) continue;
  const key = `${n.id}#${cur.get(k)}`;
  out.instances[key] = { content: n.content, n: (out.instances[key]?.n ?? 0) + 1 };
}
out.counts = {
  projects: Object.keys(out.projects).length,
  instances: [...nodes.values()].filter((n) => !n.ws).length,
  hoist: Object.keys(out.hoist).length,
  danglingHoist: Object.values(out.hoist).filter((v) => v === "DANGLING").length,
};
if (process.argv[3]) {
  const rel = (t) =>
    t === "DANGLING" ? t : nodes.get(t).ws ? nodes.get(t).id : t.replace(/^.*\/links\//, "");
  const graph = {};
  for (const [k, n] of nodes) {
    if (n.ws) continue;
    graph[rel(k)] = Object.fromEntries(
      Object.entries(n.deps)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, t]) => [name, rel(t)]),
    );
  }
  fs.writeFileSync(process.argv[3], JSON.stringify(graph));
}
process.stdout.write(JSON.stringify(out, null, 1));
