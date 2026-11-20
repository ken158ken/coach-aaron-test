/**
 * 從原始碼掃出全部 API 端點(routes/index.ts 的掛載前綴 + 各路由檔的 router.<method>("路徑"))。
 * 給「涵蓋率」用:每個端點至少要有一個對照案例,改寫者負責的檔要補齊。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { REPO_DIR } from "./devenv.js";

const require = createRequire(join(REPO_DIR, "backend", "package.json"));
const ts = require("typescript") as typeof import("typescript");

export interface Endpoint {
  method: string;
  path: string;
  file: string;
  line: number;
  regex: RegExp;
}

function sourceOf(p: string) {
  return ts.createSourceFile(p, readFileSync(p, "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
}

export function listEndpoints(backendDir = join(REPO_DIR, "backend")): Endpoint[] {
  const routesDir = join(backendDir, "routes");
  const idx = sourceOf(join(routesDir, "index.ts"));
  // import 名稱 → 檔名
  const importMap = new Map<string, string>();
  const mounts: Array<{ prefix: string; ident: string }> = [];
  const visitIdx = (n: import("typescript").Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const file = n.moduleSpecifier.text.replace(/^\.\//, "").replace(/\.js$/, "");
      const cl = n.importClause;
      if (cl?.name) importMap.set(cl.name.text, file);
      if (cl?.namedBindings && ts.isNamedImports(cl.namedBindings)) {
        for (const el of cl.namedBindings.elements) importMap.set(el.name.text, `${file}#${el.name.text}`);
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "use") {
      const [a, b] = n.arguments;
      if (a && b && ts.isStringLiteral(a) && ts.isIdentifier(b)) mounts.push({ prefix: a.text, ident: b.text });
    }
    ts.forEachChild(n, visitIdx);
  };
  visitIdx(idx);

  const out: Endpoint[] = [];
  const seen = new Set<string>();
  for (const { prefix, ident } of mounts) {
    const target = importMap.get(ident);
    if (!target) continue;
    const [file, named] = target.split("#");
    const sf = sourceOf(join(routesDir, `${file}.ts`));
    // 預設匯出的 router 變數名 / 具名匯出的 router
    let routerName = named ?? "router";
    if (!named) {
      sf.forEachChild((n) => {
        if (ts.isExportAssignment(n) && ts.isIdentifier(n.expression)) routerName = n.expression.text;
      });
    }
    const visit = (n: import("typescript").Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)
          && n.expression.expression.text === routerName && /^(get|post|put|patch|delete)$/.test(n.expression.name.text)) {
        const a = n.arguments[0];
        if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) {
          const method = n.expression.name.text.toUpperCase();
          const path = (prefix + (a.text === "/" ? "" : a.text)) || "/";
          const key = `${method} ${path}`;
          if (!seen.has(key)) {
            seen.add(key);
            const pattern = "^" + path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/:([A-Za-z_]+)/g, "[^/]+") + "/?$";
            out.push({ method, path, file: `routes/${file}.ts`, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, regex: new RegExp(pattern) });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

/** 案例(方法 + 路徑)對到哪個端點;同時符合多個時取最具體(:param 最少)的 */
export function matchEndpoint(eps: Endpoint[], method: string, pathWithQuery: string): Endpoint | null {
  const path = pathWithQuery.split("?")[0];
  const hits = eps.filter((e) => e.method === method && e.regex.test(path));
  if (!hits.length) return null;
  return hits.sort((a, b) => (a.path.match(/:/g)?.length ?? 0) - (b.path.match(/:/g)?.length ?? 0))[0];
}
