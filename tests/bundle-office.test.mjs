import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";

import {
  buildOfficeHtml,
  bundleModules,
  compactLines,
  serializeJsonForHtmlScript,
} from "../scripts/bundle-office.mjs";
import { syncOfficeHtml } from "../scripts/sync-office.mjs";

const ROOT = resolve(import.meta.dirname, "..");

test("bundleModules emits deterministic scoped closures without top-level collisions", () => {
  const first = bundleModules("src/office-app.mjs", { rootDir: ROOT });
  const second = bundleModules("src/office-app.mjs", { rootDir: ROOT });
  assert.equal(first, second);
  assert.equal(/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b|\beval\s*\(|\bnew\s+Function\b/.test(first), false);
  assert.match(first, /const __wips_mod_0 = \(\(\) => \{/);

  const tempRoot = mkdtempSync(join(tmpdir(), "wips-bundle-unit-"));
  try {
    mkdirSync(join(tempRoot, "sub"), { recursive: true });
    writeFileSync(join(tempRoot, "sub/a.mjs"), 'const SECRET = 10;\nexport const value = SECRET;\n');
    writeFileSync(join(tempRoot, "sub/b.mjs"), 'const SECRET = 20;\nexport function getVal() { return SECRET; }\n');
    writeFileSync(
      join(tempRoot, "entry.mjs"),
      'import { value } from "./sub/a.mjs";\nimport { getVal } from "./sub/b.mjs";\nglobalThis.result = value + getVal();\n',
    );
    const bundled = bundleModules("entry.mjs", { rootDir: tempRoot });
    const sandbox = {};
    vm.runInNewContext(bundled, sandbox);
    assert.equal(sandbox.result, 30);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("buildOfficeHtml embeds bundled script, styles, and syncOfficeHtml check passes", () => {
  const html = buildOfficeHtml({
    rootDir: ROOT,
    snapshot: { snapshotDate: "2026-11-30", sourceUrl: "", results: [] },
  });
  assert.match(html, /<script type="application\/json" id="wips-office-data">[\s\S]*?<\/script>/);
  assert.match(html, /<script id="office-model">\s*\(\(\) => \{[\s\S]*?\}\)\(\);\s*<\/script>/);

  const checkResult = syncOfficeHtml({ rootDir: ROOT, check: true });
  assert.equal(checkResult.ok, true, `Expected sync check clean, got drifted: ${checkResult.drifted.join(", ")}`);
});

test("buildOfficeHtml escapes '<' in embedded #wips-office-data JSON to prevent script tag breakout", () => {
  const maliciousTitle = "</script><script>window.__xss=1</script>";
  const html = buildOfficeHtml({
    rootDir: ROOT,
    snapshot: {
      snapshotDate: "2026-11-27",
      sourceUrl: "",
      results: [{ id: "t1", title: maliciousTitle, owner: "sb", status: "진행" }],
    },
  });

  assert.equal(html.includes(maliciousTitle), false);
  assert.match(serializeJsonForHtmlScript({ title: maliciousTitle }), /\\u003c\/script>/);
  const dataMatch = html.match(/<script type="application\/json" id="wips-office-data">([\s\S]*?)<\/script>/);
  assert.ok(dataMatch);
  const parsed = JSON.parse(dataMatch[1]);
  assert.equal(parsed.results[0].title, maliciousTitle);
});

test("compactLines and bundleModules preserve strings, regexes, and multi-line templates despite unbalanced comment/literal tokens", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "wips-bundle-lexer-"));
  try {
    mkdirSync(join(tempRoot, "sub"), { recursive: true });
    writeFileSync(
      join(tempRoot, "sub/tricky.mjs"),
      [
        '// comment with unbalanced { and odd ` backtick',
        '/* multi-line block comment',
        '   containing } and ` and // */',
        'export function getValues() {',
        '  const api = "https://api.notion.com/v1"; // trailing comment with `',
        '  const quoteWithBacktick = "hello ` world \\" // /*";',
        "  const backslashEnd = 'dir\\\\';",
        '  const regexTest = /\\/}$/.test("a/}") && /[}`]/.test("`");',
        '  const spaceSafe = (() => { return/*inline*/40 + 2; })();',
        '  const asiSafe = (() => {',
        '    return /*',
        '      newline inside block comment preserves ASI',
        '    */ 99;',
        '  })();',
        '  const nestedTemplate = `  leading',
        '',
        '    mid ${',
        '      // comment inside interpolation with ` and }',
        '      (() => {',
        '        const obj = { label: `inner \\${ok} ${api.replace(/\\/$/, "")}` };',
        '        return obj.label;',
        '      })()',
        '    }  ',
        '  tail\\\\`;',
        '  return { api, quoteWithBacktick, backslashEnd, regexTest, spaceSafe, asiSafe, nestedTemplate };',
        '}',
      ].join("\n"),
    );
    writeFileSync(
      join(tempRoot, "entry.mjs"),
      'import { getValues } from "./sub/tricky.mjs";\nglobalThis.out = getValues();\n',
    );

    const bundled = bundleModules("entry.mjs", { rootDir: tempRoot });
    assert.equal(bundled.includes("unbalanced {"), false);
    assert.equal(bundled.includes("multi-line block comment"), false);
    assert.equal(bundled.includes("comment inside interpolation"), false);

    const sandbox = {};
    vm.runInNewContext(bundled, sandbox);
    assert.equal(sandbox.out.api, "https://api.notion.com/v1");
    assert.equal(sandbox.out.quoteWithBacktick, 'hello ` world " // /*');
    assert.equal(sandbox.out.backslashEnd, "dir\\");
    assert.equal(sandbox.out.regexTest, true);
    assert.equal(sandbox.out.spaceSafe, 42);
    assert.equal(sandbox.out.asiSafe, undefined);
    assert.equal(
      sandbox.out.nestedTemplate,
      "  leading\n\n    mid inner ${ok} https://api.notion.com/v1  \n  tail\\",
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const compacted = compactLines([
    "  const a = 1; // drop me",
    "  const b = `line1",
    "",
    "  line3`;  ",
    "  return/*gap*/a;",
  ].join("\n"));
  assert.equal(compacted, "const a = 1;\nconst b = `line1\n\n  line3`;\nreturn a;");
});
