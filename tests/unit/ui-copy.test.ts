/**
 * On-screen text rules (docs/ui-copy.md), checked on every test run:
 * - no explanatory notes: no paragraphs, hints or subtitles on any screen;
 * - every label, heading, button and table header in Title Case;
 * - labels as short as possible, messages one short sentence.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PORTALS, SYSTEM_ROLES } from "@/server/authz/catalog";
import { PROPERTY_TYPES } from "@/database/seeds/property-types";

const ROOT = join(__dirname, "..", "..");
const MAX_LABEL_WORDS = 4;
const MAX_MESSAGE_WORDS = 10;

/** Words that stay lower case inside a Title Case label (they may also be capitalized). */
const MINOR_WORDS = new Set([
  "a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on", "or", "per", "so", "the", "to", "up", "via", "vs", "with", "yet",
]);

const LABEL_ATTRIBUTES = new Set(["label", "title", "caption", "pendingLabel", "aria-label", "placeholder", "alt"]);
const LABEL_PROPERTIES = new Set(["label", "title", "header"]);
const FORBIDDEN_ATTRIBUTES = new Set(["hint", "subtitle", "description"]);
const MESSAGE_CALLS = new Set(["forbidden", "conflict", "denied", "validationFailed", "notFoundError"]);

/** Words of a label that must be capitalized; dynamic parts and symbols are skipped. */
function titleCaseProblems(text: string): string[] {
  const words = text.replace(/\$\{[^}]*\}/g, "X").split(/\s+/).filter(Boolean);
  if (words.every((word) => MINOR_WORDS.has(word.toLowerCase()))) return [];
  const problems: string[] = [];
  words.forEach((raw, index) => {
    const word = raw.replace(/^[("“'‘]+|[)"”'’:,.…?!]+$/g, "");
    if (!word || !/^\p{L}/u.test(word) || word.includes("@")) return;
    const isEdge = index === 0 || index === words.length - 1;
    const bad = word.split("-").some((part) => {
      if (!part || !/^\p{L}/u.test(part)) return false;
      if (!isEdge && MINOR_WORDS.has(part.toLowerCase())) return false;
      return part[0] !== part[0]!.toUpperCase();
    });
    if (bad) problems.push(raw);
  });
  return problems;
}

function wordCount(text: string): number {
  return text.replace(/\$\{[^}]*\}/g, "X").split(/\s+/).filter(Boolean).length;
}

function sourceFiles(dir: string, extensions: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path, extensions));
    else if (extensions.some((extension) => entry.endsWith(extension))) out.push(path);
  }
  return out;
}

interface Finding {
  file: string;
  line: number;
  text: string;
  problem: string;
}

/** The static text of a string or template literal, or null for anything computed. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => "${x}" + span.literal.text).join("");
  }
  return null;
}

/** String branches of `a ? "x" : "y"` and plain literals. */
function literalTexts(node: ts.Node): string[] {
  if (ts.isParenthesizedExpression(node)) return literalTexts(node.expression);
  if (ts.isConditionalExpression(node)) return [...literalTexts(node.whenTrue), ...literalTexts(node.whenFalse)];
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    return literalTexts(node.right);
  }
  const text = literalText(node);
  return text === null ? [] : [text];
}

function scan(file: string): Finding[] {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const findings: Finding[] = [];
  const add = (node: ts.Node, value: string, problem: string) =>
    findings.push({ file: relative(ROOT, file), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: value, problem });

  const checkLabel = (node: ts.Node, value: string) => {
    const bad = titleCaseProblems(value);
    if (bad.length > 0) add(node, value, `not Title Case (${bad.join(", ")})`);
    if (wordCount(value) > MAX_LABEL_WORDS) add(node, value, `more than ${MAX_LABEL_WORDS} words`);
  };
  const checkMessage = (node: ts.Node, value: string) => {
    if (wordCount(value) > MAX_MESSAGE_WORDS) add(node, value, `message longer than ${MAX_MESSAGE_WORDS} words`);
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      const value = node.text.replace(/\s+/g, " ").trim();
      if (value) {
        if (/[.?!]$/.test(value)) checkMessage(node, value);
        else checkLabel(node, value);
      }
    }
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === "p") {
      add(node, "<p>", "paragraph text on a screen");
    }
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(source);
      if (FORBIDDEN_ATTRIBUTES.has(name)) add(node, name, "explanatory text attribute");
      if (LABEL_ATTRIBUTES.has(name) && node.initializer) {
        const target = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (target) for (const value of literalTexts(target)) checkLabel(node, value);
      }
    }
    if (ts.isPropertyAssignment(node) && file.endsWith(".tsx")) {
      const name = node.name.getText(source);
      if (LABEL_PROPERTIES.has(name)) for (const value of literalTexts(node.initializer)) checkLabel(node, value);
    }
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "error") {
      for (const value of literalTexts(node.initializer)) checkMessage(node, value);
    }
    if (ts.isCallExpression(node) && MESSAGE_CALLS.has(node.expression.getText(source)) && node.arguments[0]) {
      for (const value of literalTexts(node.arguments[0])) checkMessage(node, value);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

function report(findings: Finding[]): string {
  return findings.map((finding) => `${finding.file}:${finding.line} "${finding.text}": ${finding.problem}`).join("\n");
}

describe("on-screen text", () => {
  it("has no notes, and every label and heading is short and in Title Case", () => {
    const files = [
      ...sourceFiles(join(ROOT, "app"), [".tsx", ".ts"]),
      ...sourceFiles(join(ROOT, "components"), [".tsx"]),
      ...sourceFiles(join(ROOT, "modules"), [".ts"]),
    ];
    const findings = files.flatMap(scan);
    expect(report(findings)).toBe("");
  });

  it("names roles, portals and property types in a few Title Case words", () => {
    const names = [
      ...SYSTEM_ROLES.map((role) => role.name),
      ...Object.values(PORTALS).map((portal) => portal.label),
      ...PROPERTY_TYPES.map((type) => type.label),
    ];
    for (const name of names) {
      expect(titleCaseProblems(name), name).toEqual([]);
      expect(wordCount(name), name).toBeLessThanOrEqual(3);
      expect(name, name).not.toMatch(/[/()]/);
    }
  });

  it("shows no record numbers", () => {
    // PROP-000001, CTR-000001, WO-000001 ... stay on records but never reach a screen. Numbers
    // people type in (a contractor's invoice number, a check number) are externalReference.
    const files = [...sourceFiles(join(ROOT, "app"), [".tsx"]), ...sourceFiles(join(ROOT, "components"), [".tsx"])];
    const findings = files.flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          /(\.reference\b|[a-z]Reference\b)/.test(line.replace(/\b(external|transaction)Reference\b/g, "")) && !/\bkey=/.test(line)
            ? [`${relative(ROOT, path)}:${index + 1} ${line.trim()}`]
            : [],
        ),
    );
    expect(findings.join("\n")).toBe("");
  });

  it("knows Title Case when it sees it", () => {
    expect(titleCaseProblems("Sign In to Accept")).toEqual([]);
    expect(titleCaseProblems("Last Sign-In")).toEqual([]);
    expect(titleCaseProblems("Pending Invitations (${x})")).toEqual([]);
    expect(titleCaseProblems("Their email address")).toEqual(["email", "address"]);
    expect(titleCaseProblems("Last sign-in")).toEqual(["sign-in"]);
    expect(titleCaseProblems("to the Point")).toEqual(["to"]);
  });
});
