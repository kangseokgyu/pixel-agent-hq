import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_DIR = fileURLToPath(new URL("..", import.meta.url));
export const DEFAULT_OFFICE_ENTRY = "src/office-app.mjs";

const IMPORT_PATTERN =
  /^import\s+(?:\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)|\{([\s\S]*?)\})\s+from\s+["']([^"']+)["'];?\r?\n?/gm;
const EXPORT_DECL_PATTERN =
  /^export\s+(?:(async\s+function|function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*))/gm;
const EXPORT_LIST_PATTERN = /^export\s*\{([^}]*)\}\s*;?\r?\n?/gm;

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

function isIdentStart(ch) {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_" || ch === "$";
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch) {
  return ch >= "0" && ch <= "9";
}

function isRawLiteralMode(mode) {
  return mode === "single" || mode === "double" || mode === "template";
}

/**
 * Lightweight lexical JS scanner tracking strings, template literals (${...}),
 * line/block comments, regex literals, and balanced braces.
 */
export function scanJsSource(source, callbacks = {}, startIndex = 0) {
  const { onChunk, onNewline, onBlockCommentEnd, onBrace } = callbacks;
  let mode = "code";
  let braceDepth = 0;
  const templateStack = [];
  let canStartRegex = true;
  let prevWasDot = false;
  let inRegexClass = false;
  let i = startIndex;
  const len = source.length;

  function emit(start, end, chunkMode) {
    if (end <= start) return true;
    return onChunk?.(source.slice(start, end), chunkMode, {
      start,
      end,
      braceDepth,
      templateDepth: templateStack.length,
    }) !== false;
  }

  while (i < len) {
    const ch = source[i];

    if (mode === "line_comment") {
      if (ch === "\n") {
        mode = "code";
        if (onNewline?.(mode) === false) break;
        i += 1;
        continue;
      }
      const start = i;
      while (i < len && source[i] !== "\n") i += 1;
      if (!emit(start, i, "line_comment")) break;
      continue;
    }

    if (mode === "block_comment") {
      if (ch === "\n") {
        if (onNewline?.(mode) === false) break;
        i += 1;
        continue;
      }
      if (ch === "*" && source[i + 1] === "/") {
        const start = i;
        i += 2;
        if (!emit(start, i, "block_comment")) break;
        mode = "code";
        if (onBlockCommentEnd?.() === false) break;
        continue;
      }
      const start = i;
      while (
        i < len &&
        source[i] !== "\n" &&
        !(source[i] === "*" && source[i + 1] === "/")
      ) {
        i += 1;
      }
      if (!emit(start, i, "block_comment")) break;
      continue;
    }

    if (mode === "single" || mode === "double") {
      const quote = mode === "single" ? "'" : '"';
      if (ch === "\n") {
        if (onNewline?.(mode) === false) break;
        i += 1;
        continue;
      }
      const start = i;
      let closed = false;
      while (i < len && source[i] !== "\n") {
        if (source[i] === "\\") {
          if (i + 1 < len && source[i + 1] !== "\n" && source[i + 1] !== "\r") {
            i += 2;
          } else {
            i += 1;
          }
        } else if (source[i] === quote) {
          i += 1;
          closed = true;
          break;
        } else {
          i += 1;
        }
      }
      const literalMode = mode;
      if (closed) {
        mode = "code";
        canStartRegex = false;
        prevWasDot = false;
      }
      if (!emit(start, i, literalMode)) break;
      continue;
    }

    if (mode === "template") {
      if (ch === "\n") {
        if (onNewline?.(mode) === false) break;
        i += 1;
        continue;
      }
      const start = i;
      let nextAction = "none";
      while (i < len && source[i] !== "\n") {
        if (source[i] === "\\") {
          if (i + 1 < len && source[i + 1] !== "\n" && source[i + 1] !== "\r") {
            i += 2;
          } else {
            i += 1;
          }
        } else if (source[i] === "`") {
          i += 1;
          nextAction = "close";
          break;
        } else if (source[i] === "$" && source[i + 1] === "{") {
          i += 2;
          nextAction = "expr";
          break;
        } else {
          i += 1;
        }
      }
      if (!emit(start, i, "template")) break;
      if (nextAction === "close") {
        mode = "code";
        canStartRegex = false;
        prevWasDot = false;
      } else if (nextAction === "expr") {
        const prevDepth = braceDepth;
        templateStack.push(prevDepth);
        braceDepth += 1;
        mode = "code";
        canStartRegex = true;
        prevWasDot = false;
        if (
          onBrace?.({
            ch: "{",
            index: i - 1,
            braceDepth,
            prevDepth,
            templateDepth: templateStack.length,
            fromTemplate: true,
          }) === false
        ) {
          break;
        }
      }
      continue;
    }

    if (mode === "regex") {
      if (ch === "\n") {
        if (onNewline?.(mode) === false) break;
        i += 1;
        continue;
      }
      const start = i;
      let closed = false;
      while (i < len && source[i] !== "\n") {
        if (source[i] === "\\") {
          if (i + 1 < len && source[i + 1] !== "\n" && source[i + 1] !== "\r") {
            i += 2;
          } else {
            i += 1;
          }
        } else if (source[i] === "[") {
          inRegexClass = true;
          i += 1;
        } else if (source[i] === "]" && inRegexClass) {
          inRegexClass = false;
          i += 1;
        } else if (source[i] === "/" && !inRegexClass) {
          i += 1;
          while (
            i < len &&
            ((source[i] >= "a" && source[i] <= "z") || (source[i] >= "A" && source[i] <= "Z"))
          ) {
            i += 1;
          }
          closed = true;
          break;
        } else {
          i += 1;
        }
      }
      if (closed) {
        mode = "code";
        canStartRegex = false;
        prevWasDot = false;
      }
      if (!emit(start, i, "regex")) break;
      continue;
    }

    // mode === "code"
    if (ch === "\n") {
      if (onNewline?.(mode) === false) break;
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      const start = i;
      while (i < len && source[i] !== "\n" && /\s/.test(source[i])) i += 1;
      if (!emit(start, i, "code")) break;
      continue;
    }

    if (ch === "/") {
      if (source[i + 1] === "/") {
        const start = i;
        i += 2;
        mode = "line_comment";
        if (!emit(start, i, "line_comment")) break;
        continue;
      }
      if (source[i + 1] === "*") {
        const start = i;
        i += 2;
        mode = "block_comment";
        if (!emit(start, i, "block_comment")) break;
        continue;
      }
      if (canStartRegex) {
        const start = i;
        i += 1;
        mode = "regex";
        inRegexClass = false;
        if (!emit(start, i, "regex")) break;
        continue;
      }
      const start = i;
      i += source[i + 1] === "=" ? 2 : 1;
      canStartRegex = true;
      prevWasDot = false;
      if (!emit(start, i, "code")) break;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const start = i;
      i += 1;
      mode = ch === "'" ? "single" : "double";
      if (!emit(start, i, mode)) break;
      continue;
    }

    if (ch === "`") {
      const start = i;
      i += 1;
      mode = "template";
      if (!emit(start, i, "template")) break;
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source[i])) i += 1;
      const word = source.slice(start, i);
      if (!emit(start, i, "code")) break;
      canStartRegex = !prevWasDot && REGEX_PREFIX_KEYWORDS.has(word);
      prevWasDot = false;
      continue;
    }

    if (isDigit(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source[i])) i += 1;
      if (!emit(start, i, "code")) break;
      canStartRegex = false;
      prevWasDot = false;
      continue;
    }

    if (ch === "{") {
      const start = i;
      const prevDepth = braceDepth;
      braceDepth += 1;
      canStartRegex = true;
      prevWasDot = false;
      i += 1;
      if (!emit(start, i, "code")) break;
      if (
        onBrace?.({
          ch: "{",
          index: start,
          braceDepth,
          prevDepth,
          templateDepth: templateStack.length,
          fromTemplate: false,
        }) === false
      ) {
        break;
      }
      continue;
    }

    if (ch === "}") {
      const start = i;
      const prevDepth = braceDepth;
      if (braceDepth > 0) braceDepth -= 1;
      const returnedToTemplate =
        templateStack.length > 0 && braceDepth === templateStack[templateStack.length - 1];
      if (returnedToTemplate) {
        templateStack.pop();
        mode = "template";
        canStartRegex = false;
        prevWasDot = false;
      } else {
        canStartRegex = true;
        prevWasDot = false;
      }
      i += 1;
      if (!emit(start, i, returnedToTemplate ? "template" : "code")) break;
      if (
        onBrace?.({
          ch: "}",
          index: start,
          braceDepth,
          prevDepth,
          templateDepth: templateStack.length,
          returnedToTemplate,
        }) === false
      ) {
        break;
      }
      continue;
    }

    if ((ch === "+" && source[i + 1] === "+") || (ch === "-" && source[i + 1] === "-")) {
      const start = i;
      i += 2;
      canStartRegex = false;
      prevWasDot = false;
      if (!emit(start, i, "code")) break;
      continue;
    }

    if (ch === "." && source[i + 1] === "." && source[i + 2] === ".") {
      const start = i;
      i += 3;
      canStartRegex = true;
      prevWasDot = false;
      if (!emit(start, i, "code")) break;
      continue;
    }

    if (ch === ".") {
      const start = i;
      i += 1;
      canStartRegex = false;
      prevWasDot = true;
      if (!emit(start, i, "code")) break;
      continue;
    }

    if (ch === ")" || ch === "]") {
      const start = i;
      i += 1;
      canStartRegex = false;
      prevWasDot = false;
      if (!emit(start, i, "code")) break;
      continue;
    }

    const start = i;
    i += 1;
    canStartRegex = true;
    prevWasDot = false;
    if (!emit(start, i, "code")) break;
  }

  return {
    mode,
    braceDepth,
    templateDepth: templateStack.length,
    stoppedAt: i,
  };
}

function parseNamedBindings(rawList) {
  return rawList
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((spec) => {
      const asMatch = spec.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
      if (asMatch) {
        return { imported: asMatch[1], local: asMatch[2] };
      }
      return { imported: spec, local: spec };
    });
}

function collectDependencyGraph(entryAbs) {
  const visited = new Set();
  const ordered = [];

  function visit(absPath) {
    if (visited.has(absPath)) return;
    visited.add(absPath);
    const source = readFileSync(absPath, "utf8");
    const deps = [];
    for (const match of source.matchAll(IMPORT_PATTERN)) {
      const specifier = match[3];
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        throw new Error(`Unsupported non-relative import "${specifier}" in ${absPath}`);
      }
      const depAbs = resolve(dirname(absPath), specifier);
      deps.push(depAbs);
      visit(depAbs);
    }
    ordered.push({ absPath, source, deps });
  }

  visit(entryAbs);
  return ordered;
}

function rewriteImports(source, absPath, modVars) {
  return source.replace(IMPORT_PATTERN, (_full, namespaceName, namedList, specifier) => {
    const depAbs = resolve(dirname(absPath), specifier);
    const modVar = modVars.get(depAbs);
    if (!modVar) {
      throw new Error(`Missing bundled module variable for ${depAbs}`);
    }
    if (namespaceName) {
      return `const ${namespaceName} = ${modVar};\n`;
    }
    const bindings = parseNamedBindings(namedList).map(({ imported, local }) => (
      imported === local ? local : `${imported}: ${local}`
    ));
    return `const { ${bindings.join(", ")} } = ${modVar};\n`;
  });
}

function rewriteExports(source) {
  const exported = [];
  let rewritten = source.replace(EXPORT_DECL_PATTERN, (_full, keyword, name) => {
    exported.push(`${name}: ${name}`);
    return `${keyword} ${name}`;
  });
  rewritten = rewritten.replace(EXPORT_LIST_PATTERN, (_full, rawList) => {
    for (const { imported, local } of parseNamedBindings(rawList)) {
      exported.push(imported === local ? local : `${local}: ${imported}`);
    }
    return "";
  });
  return { rewritten, exported };
}

export function compactLines(text) {
  const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const out = [];
  let currentLine = "";
  let lineStartedInLiteral = false;

  function flushLine(endedInLiteral) {
    let line = currentLine;
    if (!lineStartedInLiteral) line = line.trimStart();
    if (!endedInLiteral) line = line.trimEnd();
    if (line.length > 0 || (lineStartedInLiteral && endedInLiteral)) {
      out.push(line);
    }
    currentLine = "";
    lineStartedInLiteral = endedInLiteral;
  }

  const finalState = scanJsSource(normalized, {
    onChunk(chunk, mode) {
      if (mode === "line_comment" || mode === "block_comment") return;
      currentLine += chunk;
    },
    onBlockCommentEnd() {
      if (currentLine.length > 0 && !/\s$/.test(currentLine)) {
        currentLine += " ";
      }
    },
    onNewline(modeAfterNewline) {
      flushLine(isRawLiteralMode(modeAfterNewline));
    },
  });

  flushLine(isRawLiteralMode(finalState.mode));
  return out.join("\n");
}

export function bundleModules(entryRelPath = DEFAULT_OFFICE_ENTRY, { rootDir = PROJECT_DIR } = {}) {
  const entryAbs = resolve(rootDir, entryRelPath);
  const graph = collectDependencyGraph(entryAbs);
  const libModules = graph.slice(0, -1);
  const entryModule = graph[graph.length - 1];

  const modVars = new Map();
  libModules.forEach((mod, index) => {
    modVars.set(mod.absPath, `__wips_mod_${index}`);
  });

  const chunks = ["(() => {"];
  for (const mod of libModules) {
    const modVar = modVars.get(mod.absPath);
    const withImports = rewriteImports(mod.source, mod.absPath, modVars);
    const { rewritten, exported } = rewriteExports(withImports);
    const returnLine = exported.length > 0 ? `return { ${exported.join(", ")} };` : "return {};";
    chunks.push(`const ${modVar} = (() => {\n${compactLines(rewritten)}\n${returnLine}\n})();`);
  }

  const entryWithImports = rewriteImports(entryModule.source, entryModule.absPath, modVars);
  const { rewritten: entryBody } = rewriteExports(entryWithImports);
  chunks.push(compactLines(entryBody));
  chunks.push("})();");
  return chunks.join("\n");
}

export function serializeJsonForHtmlScript(value) {
  return JSON.stringify(value, null, 2).replaceAll("<", "\\u003c");
}

export function buildOfficeHtml({
  rootDir = PROJECT_DIR,
  snapshot,
  entryRelPath = DEFAULT_OFFICE_ENTRY,
} = {}) {
  const templateHtml = readFileSync(resolve(rootDir, "src/office/office.template.html"), "utf8");
  const spritesCss = readFileSync(resolve(rootDir, "src/office/sprites.css"), "utf8").trimEnd();
  const officeCss = readFileSync(resolve(rootDir, "src/office/office.css"), "utf8").trimEnd();
  const bundledJs = bundleModules(entryRelPath, { rootDir });
  const dataBlock = `<script type="application/json" id="wips-office-data">\n${serializeJsonForHtmlScript(snapshot)}\n</script>`;
  const scriptBlock = `<script id="office-model">\n${bundledJs}\n</script>`;

  return templateHtml
    .replace("<!--__WIPS_OFFICE_DATA__-->", () => dataBlock)
    .replace("/*__WIPS_OFFICE_SPRITES_CSS__*/", () => spritesCss)
    .replace("/*__WIPS_OFFICE_CSS__*/", () => officeCss)
    .replace("<!--__WIPS_OFFICE_SCRIPT__-->", () => scriptBlock);
}
