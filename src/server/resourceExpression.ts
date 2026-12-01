/**
 * Validation of resource expressions (one line of "requires" or
 * "template-filter"), mirroring plainbox.impl.resource.ResourceExpression:
 * the line is parsed by ast.parse, checked by ResourceNodeVisitor, must
 * reference a resource and, without parentheses, is evaluated by splitting
 * it at the last " or " (or " and ").
 *
 * The parser covers Python expressions. Statements and rare corners of the
 * grammar are reported as syntax errors or accepted leniently; plainbox
 * rejects them either way.
 */

export interface ExpressionProblem {
  message: string;
  /** Offsets in the expression text. */
  start: number;
  end: number;
}

/** How plainbox handles the expression (ResourceExpression constructor). */
export type Verdict = "ok" | "syntax" | "not-allowed" | "no-resources" | "crash";

interface Token {
  kind: "name" | "number" | "string" | "op" | "end";
  text: string;
  start: number;
  end: number;
  fstring?: boolean;
}

interface Node {
  type: string;
  start: number;
  end: number;
  children: Node[];
  /** Name id, called function name or operator text. */
  label?: string;
}

class SyntaxProblem extends Error {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number,
  ) {
    super(message);
  }
}

const KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
  "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal",
  "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
]);
const OPERATORS = [
  "**=", "//=", ">>=", "<<=", "...", "->", ":=", "==", "!=", "<=", ">=", "**", "//", "<<", ">>", "+=", "-=", "*=",
  "/=", "%=", "@=", "&=", "|=", "^=", "+", "-", "*", "/", "%", "@", "&", "|", "^", "~", "<", ">", "(", ")", "[",
  "]", "{", "}", ",", ":", ".", ";", "=", "!",
];
const STRING_PREFIX = /^(?:[rubft]|br|rb|fr|rf|tr|rt)$/i;
const NAME = /[\p{ID_Start}_][\p{ID_Continue}]*/uy;
const DIGITS = "[0-9](?:_?[0-9])*";
const EXPONENT = `[eE][+-]?${DIGITS}`;
const NUMBER = new RegExp(
  `0[xX](?:_?[0-9a-fA-F])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+` +
    `|(?:(?:${DIGITS})?\\.${DIGITS}|${DIGITS}\\.)(?:${EXPONENT})?[jJ]?|${DIGITS}${EXPONENT}[jJ]?|${DIGITS}[jJ]` +
    `|[1-9](?:_?[0-9])*|0+(?:_?0)*`,
  "y",
);

/** End of the string literal whose quote is at i (Python 3.12 f-strings). */
function scanString(s: string, i: number, fstring: boolean): number {
  const quote = s[i];
  const close = s.startsWith(quote.repeat(3), i) ? quote.repeat(3) : quote;
  let depth = 0;
  let j = i + close.length;
  while (j < s.length) {
    const c = s[j];
    if (c === "\\") {
      j += 2;
    } else if (depth === 0 && s.startsWith(close, j)) {
      return j + close.length;
    } else if (fstring && depth === 0 && (s.startsWith("{{", j) || s.startsWith("}}", j))) {
      j += 2;
    } else if (fstring && c === "{") {
      depth++;
      j++;
    } else if (fstring && c === "}" && depth > 0) {
      depth--;
      j++;
    } else if (depth > 0 && (c === "'" || c === '"')) {
      j = scanString(s, j, false);
    } else {
      j++;
    }
  }
  throw new SyntaxProblem("unterminated string literal", i, s.length);
}

function tokenize(s: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/[ \t\f]/.test(c)) {
      i++;
      continue;
    }
    if (c === "#") {
      break;
    }
    if (c === "\\") {
      const message = s.slice(i + 1).trim() === "" ? "unexpected end of line after '\\'" : "unexpected '\\'";
      throw new SyntaxProblem(message, i, i + 1);
    }
    if (c === "'" || c === '"') {
      const end = scanString(s, i, false);
      tokens.push({ kind: "string", text: s.slice(i, end), start: i, end });
      i = end;
      continue;
    }
    NUMBER.lastIndex = i;
    const number = /[0-9]/.test(c) || (c === "." && /[0-9]/.test(s[i + 1] ?? "")) ? NUMBER.exec(s) : null;
    if (number) {
      const end = i + number[0].length;
      NAME.lastIndex = end;
      const suffix = NAME.exec(s) ?? (/[0-9]/.test(s[end] ?? "") ? [s[end]] : null);
      // "1if x else 2" is valid (with a warning), "1abc" is not
      if (suffix && !KEYWORDS.has(suffix[0])) {
        throw new SyntaxProblem("invalid number literal", i, end + suffix[0].length);
      }
      tokens.push({ kind: "number", text: number[0], start: i, end });
      i = end;
      continue;
    }
    NAME.lastIndex = i;
    const name = NAME.exec(s);
    if (name) {
      const end = i + name[0].length;
      if (STRING_PREFIX.test(name[0]) && (s[end] === "'" || s[end] === '"')) {
        const close = scanString(s, end, /[ft]/i.test(name[0]));
        tokens.push({ kind: "string", text: s.slice(i, close), start: i, end: close, fstring: /[ft]/i.test(name[0]) });
        i = close;
      } else {
        tokens.push({ kind: "name", text: name[0], start: i, end });
        i = end;
      }
      continue;
    }
    const op = OPERATORS.find((o) => s.startsWith(o, i));
    if (!op) {
      throw new SyntaxProblem(`invalid character '${c}'`, i, i + 1);
    }
    tokens.push({ kind: "op", text: op, start: i, end: i + op.length });
    i += op.length;
  }
  tokens.push({ kind: "end", text: "", start: s.length, end: s.length });
  return tokens;
}

const COMPARISONS = new Set(["==", "!=", "<", ">", "<=", ">="]);
const BINARY_LEVELS = [["|"], ["^"], ["&"], ["<<", ">>"], ["+", "-"], ["*", "/", "//", "%", "@"]];
const EXPRESSION_START_KEYWORDS = new Set(["True", "False", "None", "not", "lambda", "await"]);
const EXPRESSION_START_OPS = new Set(["(", "[", "{", "-", "+", "~", "*", "..."]);

/** Recursive descent parser for a Python expression line (ast.parse). */
class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  parseModule(): Node | undefined {
    if (this.peek().kind === "end") {
      return undefined;
    }
    const node = this.isKeyword("yield") ? this.yieldExpression() : this.starExpressions();
    if (this.isOp("=")) {
      throw new SyntaxProblem("assignments are not supported, use '==' to compare", this.peek().start, this.peek().end);
    }
    if (this.peek().kind !== "end") {
      this.fail();
    }
    return node;
  }

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.pos + ahead, this.tokens.length - 1)];
  }

  private next(): Token {
    return this.tokens[this.pos++];
  }

  private isOp(text: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.kind === "op" && token.text === text;
  }

  private isKeyword(text: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.kind === "name" && token.text === text;
  }

  private fail(token = this.peek()): never {
    throw new SyntaxProblem("invalid syntax", token.start, token.end);
  }

  private expectOp(text: string): Token {
    if (!this.isOp(text)) {
      this.fail();
    }
    return this.next();
  }

  private expectKeyword(text: string): Token {
    if (!this.isKeyword(text)) {
      this.fail();
    }
    return this.next();
  }

  private startsExpression(): boolean {
    const token = this.peek();
    switch (token.kind) {
      case "name":
        return !KEYWORDS.has(token.text) || EXPRESSION_START_KEYWORDS.has(token.text);
      case "number":
      case "string":
        return true;
      case "op":
        return EXPRESSION_START_OPS.has(token.text);
      default:
        return false;
    }
  }

  private node(type: string, start: number, end: number, children: Node[] = [], label?: string): Node {
    return { type, start, end, children, label };
  }

  private opNode(type: string, token: Token, last = token): Node {
    return this.node(type, token.start, last.end, [], this.tokens.slice(this.tokens.indexOf(token), this.tokens.indexOf(last) + 1).map((t) => t.text).join(" "));
  }

  /** Comma separated items up to (not including) a closing token. */
  private sequence(first: Node, item: () => Node): Node[] {
    const items = [first];
    while (this.isOp(",")) {
      this.next();
      if (!this.startsExpression()) {
        break;
      }
      items.push(item());
    }
    return items;
  }

  private starExpressions(): Node {
    const first = this.starExpression();
    if (!this.isOp(",")) {
      return first;
    }
    const items = this.sequence(first, () => this.starExpression());
    return this.node("Tuple", first.start, this.peek(-1).end, items);
  }

  private starExpression(): Node {
    if (this.isOp("*")) {
      const star = this.next();
      const value = this.bitwise(0);
      return this.node("Starred", star.start, value.end, [value]);
    }
    return this.expression();
  }

  private starNamedExpression(): Node {
    if (this.isOp("*")) {
      return this.starExpression();
    }
    return this.namedExpression();
  }

  private namedExpression(): Node {
    const token = this.peek();
    if (token.kind === "name" && !KEYWORDS.has(token.text) && this.isOp(":=", 1)) {
      this.next();
      const walrus = this.next();
      const value = this.expression();
      return this.node("NamedExpr", walrus.start, walrus.end, [value]);
    }
    return this.expression();
  }

  private expression(): Node {
    if (this.isKeyword("lambda")) {
      const lambda = this.next();
      while (!this.isOp(":")) {
        const token = this.peek();
        if (token.kind === "op" && [",", "*", "**", "/"].includes(token.text)) {
          this.next();
        } else if (token.kind === "name" && !KEYWORDS.has(token.text)) {
          this.next();
          if (this.isOp("=")) {
            this.next();
            this.expression();
          }
        } else {
          this.fail();
        }
      }
      this.next();
      this.expression();
      return this.node("Lambda", lambda.start, lambda.end);
    }
    const body = this.disjunction();
    if (!this.isKeyword("if")) {
      return body;
    }
    const keyword = this.next();
    const test = this.disjunction();
    this.expectKeyword("else");
    const orelse = this.expression();
    return this.node("IfExp", keyword.start, keyword.end, [test, body, orelse]);
  }

  private boolOp(keyword: string, operand: () => Node): Node {
    const first = operand();
    if (!this.isKeyword(keyword)) {
      return first;
    }
    const op = this.opNode("boolop", this.peek());
    const values = [first];
    while (this.isKeyword(keyword)) {
      this.next();
      values.push(operand());
    }
    return this.node("BoolOp", first.start, values[values.length - 1].end, [op, ...values]);
  }

  private disjunction(): Node {
    return this.boolOp("or", () => this.conjunction());
  }

  private conjunction(): Node {
    return this.boolOp("and", () => this.inversion());
  }

  private inversion(): Node {
    if (this.isKeyword("not")) {
      const op = this.opNode("unaryop", this.next());
      const operand = this.inversion();
      return this.node("UnaryOp", op.start, operand.end, [op, operand]);
    }
    return this.comparison();
  }

  private comparison(): Node {
    const left = this.bitwise(0);
    const ops: Node[] = [];
    const comparators: Node[] = [];
    for (;;) {
      const token = this.peek();
      let last: Token | undefined;
      if (token.kind === "op" && COMPARISONS.has(token.text)) {
        last = token;
      } else if (this.isKeyword("in")) {
        last = token;
      } else if (this.isKeyword("not") && this.isKeyword("in", 1)) {
        last = this.peek(1);
      } else if (this.isKeyword("is")) {
        last = this.isKeyword("not", 1) ? this.peek(1) : token;
      } else {
        break;
      }
      ops.push(this.opNode("cmpop", token, last));
      this.pos = this.tokens.indexOf(last) + 1;
      comparators.push(this.bitwise(0));
    }
    if (!ops.length) {
      return left;
    }
    return this.node("Compare", left.start, comparators[comparators.length - 1].end, [left, ...ops, ...comparators]);
  }

  /** bitwise_or, xor, and, shift, sum and term levels. */
  private bitwise(level: number): Node {
    const operand = () => (level + 1 < BINARY_LEVELS.length ? this.bitwise(level + 1) : this.factor());
    let left = operand();
    while (this.peek().kind === "op" && BINARY_LEVELS[level].includes(this.peek().text)) {
      const op = this.opNode("operator", this.next());
      const right = operand();
      left = this.node("BinOp", left.start, right.end, [left, op, right]);
    }
    return left;
  }

  private factor(): Node {
    const token = this.peek();
    if (token.kind === "op" && ["+", "-", "~"].includes(token.text)) {
      const op = this.opNode("unaryop", this.next());
      const operand = this.factor();
      return this.node("UnaryOp", op.start, operand.end, [op, operand]);
    }
    return this.power();
  }

  private power(): Node {
    let base: Node;
    if (this.isKeyword("await")) {
      const keyword = this.next();
      const value = this.primary();
      base = this.node("Await", keyword.start, keyword.end, [value]);
    } else {
      base = this.primary();
    }
    if (!this.isOp("**")) {
      return base;
    }
    const op = this.opNode("operator", this.next());
    const exponent = this.factor();
    return this.node("BinOp", base.start, exponent.end, [base, op, exponent]);
  }

  private primary(): Node {
    let node = this.atom();
    for (;;) {
      if (this.isOp(".")) {
        this.next();
        const attr = this.peek();
        if (attr.kind !== "name" || KEYWORDS.has(attr.text)) {
          this.fail();
        }
        this.next();
        node = this.node("Attribute", node.start, attr.end, [node], attr.text);
      } else if (this.isOp("(")) {
        this.next();
        const args = this.callArguments();
        const close = this.expectOp(")");
        node = this.node("Call", node.start, close.end, [node, ...args]);
      } else if (this.isOp("[")) {
        const open = this.next();
        const slices = this.slices();
        const close = this.expectOp("]");
        node = this.node("Subscript", open.start, close.end, [node, slices]);
      } else {
        return node;
      }
    }
  }

  private callArguments(): Node[] {
    const args: Node[] = [];
    while (!this.isOp(")")) {
      if (this.isOp("*") || this.isOp("**")) {
        const star = this.next();
        const value = this.expression();
        args.push(this.node("Starred", star.start, value.end, [value]));
      } else if (this.peek().kind === "name" && this.isOp("=", 1)) {
        this.next();
        this.next();
        args.push(this.node("keyword", 0, 0, [this.expression()]));
      } else {
        const arg = this.namedExpression();
        args.push(this.isComprehension() ? this.comprehension("GeneratorExp", arg.start, [arg]) : arg);
      }
      if (!this.isOp(",")) {
        break;
      }
      this.next();
    }
    return args;
  }

  private slices(): Node {
    const first = this.slice();
    if (!this.isOp(",")) {
      return first;
    }
    const items = [first];
    while (this.isOp(",")) {
      this.next();
      if (this.isOp("]")) {
        break;
      }
      items.push(this.slice());
    }
    return this.node("Tuple", first.start, this.peek(-1).end, items);
  }

  private slice(): Node {
    const start = this.peek().start;
    const parts: Node[] = [];
    if (!this.isOp(":")) {
      if (this.isOp("*")) {
        return this.starExpression();
      }
      const lower = this.namedExpression();
      if (!this.isOp(":")) {
        return lower;
      }
      parts.push(lower);
    }
    this.next();
    if (this.startsExpression()) {
      parts.push(this.expression());
    }
    if (this.isOp(":")) {
      this.next();
      if (this.startsExpression()) {
        parts.push(this.expression());
      }
    }
    return this.node("Slice", start, this.peek(-1).end, parts);
  }

  private isComprehension(): boolean {
    return this.isKeyword("for") || (this.isKeyword("async") && this.isKeyword("for", 1));
  }

  private comprehension(type: string, start: number, elements: Node[]): Node {
    while (this.isComprehension()) {
      if (this.isKeyword("async")) {
        this.next();
      }
      this.next();
      const target = () => (this.isOp("*") ? this.starExpression() : this.bitwise(0));
      this.sequence(target(), target);
      this.expectKeyword("in");
      this.disjunction();
      while (this.isKeyword("if")) {
        this.next();
        this.disjunction();
      }
    }
    return this.node(type, start, this.peek().start, elements);
  }

  private yieldExpression(): Node {
    const keyword = this.next();
    if (this.isKeyword("from")) {
      this.next();
      this.expression();
    } else if (this.startsExpression()) {
      this.starExpressions();
    }
    return this.node("Yield", keyword.start, keyword.end);
  }

  private atom(): Node {
    const token = this.peek();
    if (token.kind === "name") {
      if (["True", "False", "None"].includes(token.text)) {
        this.next();
        return this.node("Constant", token.start, token.end);
      }
      if (KEYWORDS.has(token.text)) {
        this.fail();
      }
      this.next();
      return this.node("Name", token.start, token.end, [], token.text);
    }
    if (token.kind === "number") {
      this.next();
      return this.node("Constant", token.start, token.end);
    }
    if (token.kind === "string") {
      let fstring = false;
      let end = token.end;
      const bytes = (t: Token) => /^[a-z]*b/i.test(t.text);
      while (this.peek().kind === "string") {
        const part = this.next();
        if (bytes(part) !== bytes(token)) {
          throw new SyntaxProblem("cannot mix bytes and nonbytes literals", token.start, part.end);
        }
        fstring ||= !!part.fstring;
        end = part.end;
      }
      return this.node(fstring ? "JoinedStr" : "Constant", token.start, end);
    }
    if (this.isOp("...")) {
      this.next();
      return this.node("Constant", token.start, token.end);
    }
    if (this.isOp("(")) {
      return this.parenthesized();
    }
    if (this.isOp("[")) {
      return this.display("[", "]", "List", "ListComp");
    }
    if (this.isOp("{")) {
      return this.braces();
    }
    this.fail();
  }

  private parenthesized(): Node {
    const open = this.next();
    if (this.isOp(")")) {
      return this.node("Tuple", open.start, this.next().end);
    }
    if (this.isKeyword("yield")) {
      const value = this.yieldExpression();
      this.expectOp(")");
      return value;
    }
    const first = this.starNamedExpression();
    if (this.isComprehension()) {
      const node = this.comprehension("GeneratorExp", open.start, [first]);
      node.end = this.expectOp(")").end;
      return node;
    }
    if (this.isOp(",")) {
      const items = this.sequence(first, () => this.starNamedExpression());
      return this.node("Tuple", open.start, this.expectOp(")").end, items);
    }
    const close = this.expectOp(")");
    if (first.type === "Starred") {
      throw new SyntaxProblem("cannot use starred expression here", open.start, close.end);
    }
    return first;
  }

  private display(open: string, close: string, type: string, comprehension: string): Node {
    const start = this.expectOp(open).start;
    if (this.isOp(close)) {
      return this.node(type, start, this.next().end);
    }
    const first = this.starNamedExpression();
    if (this.isComprehension()) {
      const node = this.comprehension(comprehension, start, [first]);
      node.end = this.expectOp(close).end;
      return node;
    }
    const items = this.sequence(first, () => this.starNamedExpression());
    return this.node(type, start, this.expectOp(close).end, items);
  }

  private braces(): Node {
    const open = this.next();
    if (this.isOp("}")) {
      return this.node("Dict", open.start, this.next().end);
    }
    const dictItem = () => {
      if (this.isOp("**")) {
        this.next();
        return this.bitwise(0);
      }
      const key = this.expression();
      this.expectOp(":");
      this.expression();
      return key;
    };
    const isDict = this.isOp("**") || this.dictAhead();
    const first = isDict ? dictItem() : this.starNamedExpression();
    let node: Node;
    if (this.isComprehension()) {
      node = this.comprehension(isDict ? "DictComp" : "SetComp", open.start, [first]);
    } else {
      const items = this.sequence(first, isDict ? dictItem : () => this.starNamedExpression());
      node = this.node(isDict ? "Dict" : "Set", open.start, 0, items);
    }
    node.end = this.expectOp("}").end;
    return node;
  }

  /** Whether the brace display starting at the current token is a dict. */
  private dictAhead(): boolean {
    const saved = this.pos;
    try {
      this.expression();
      return this.isOp(":");
    } catch {
      return false;
    } finally {
      this.pos = saved;
    }
  }
}

/** ast.Node classes allowed by ResourceNodeVisitor._allowed_node_cls_list. */
const ALLOWED_NODES = new Set([
  "Expr", "Module", "Attribute", "BinOp", "BoolOp", "Compare", "List", "Name", "Tuple", "UnaryOp", "cmpop",
  "boolop", "Constant",
]);
const ALLOWED_CALLS = new Set(["len", "bool", "int", "float"]);

function describe(node: Node, field: string): string {
  const unsupported = (what: string) => `${what} ${what.endsWith("s") ? "are" : "is"} not supported in ${field}`;
  switch (node.type) {
    case "unaryop":
      return node.label === "not"
        ? `Unary 'not' is not supported in ${field}; use 'not in', '!=' or 'is not' instead`
        : `Unary operator '${node.label}' is not supported in ${field}`;
    case "operator":
      return `Operator '${node.label}' is not supported in ${field}`;
    case "Call":
      return `Function '${node.label}' is not supported in ${field}; only len, bool, int and float can be called`;
    case "Subscript":
      return unsupported("Subscripts");
    case "IfExp":
      return unsupported("Conditional expressions");
    case "Set":
      return `Sets are not supported in ${field}; use a list or a tuple`;
    case "Dict":
      return unsupported("Dictionaries");
    case "ListComp":
    case "SetComp":
    case "DictComp":
    case "GeneratorExp":
      return unsupported("Comprehensions");
    case "JoinedStr":
      return unsupported("f-strings");
    case "NamedExpr":
      return unsupported("Assignment expressions");
    case "Lambda":
      return unsupported("Lambdas");
    case "Starred":
      return unsupported("Unpacking with '*'");
    case "Await":
      return unsupported("'await'");
    case "Yield":
      return unsupported("'yield'");
    default:
      return unsupported(node.type);
  }
}

interface Analysis {
  verdict: Verdict;
  problems: ExpressionProblem[];
}

function analyze(text: string, field: string): Analysis {
  let root: Node | undefined;
  try {
    root = new Parser(tokenize(text)).parseModule();
  } catch (error) {
    if (!(error instanceof SyntaxProblem)) {
      throw error;
    }
    const start = error.start === error.end ? Math.max(0, error.start - 1) : error.start;
    const end = Math.max(error.end, start + 1);
    return { verdict: "syntax", problems: [{ message: `Syntax error in ${field}: ${error.message}`, start, end }] };
  }
  // ResourceNodeVisitor raises on the first rejected node; report every
  // rejected node, but stop where plainbox crashes (calling a non-Name).
  const names: string[] = [];
  const problems: ExpressionProblem[] = [];
  let crashed = false;
  const visit = (node: Node): void => {
    if (crashed) {
      return;
    }
    if (node.type === "Name") {
      names.push(node.label!);
    } else if (node.type === "Attribute") {
      // visit_Attribute only looks at a Name value and does not recurse
      if (node.children[0].type === "Name") {
        names.push(node.children[0].label!);
      }
    } else if (node.type === "Call") {
      // visit_Call checks node.func.id and does not recurse
      const func = node.children[0];
      if (func.type !== "Name") {
        crashed = true;
      } else if (!ALLOWED_CALLS.has(func.label!)) {
        problems.push({ message: describe({ ...node, label: func.label }, field), start: func.start, end: func.end });
      }
    } else if (!ALLOWED_NODES.has(node.type)) {
      problems.push({ message: describe(node, field), start: node.start, end: node.end });
    } else {
      node.children.forEach(visit);
    }
  };
  if (root) {
    visit(root);
  }
  if (problems.length) {
    return { verdict: "not-allowed", problems };
  }
  if (crashed) {
    return { verdict: "crash", problems };
  }
  if (!names.length) {
    const message = `Expression in ${field} does not reference any resource`;
    return { verdict: "no-resources", problems: [{ message, start: 0, end: Math.max(text.length, 1) }] };
  }
  return { verdict: "ok", problems };
}

/**
 * Mirrors ResourceExpression.evaluate: without "(", the text is split at
 * the last " or " (else the last " and ") and both sides are evaluated as
 * expressions, so a split inside a string literal fails at run time.
 */
function splitProblems(text: string, field: string): ExpressionProblem[] {
  if (text.includes("(")) {
    return [];
  }
  for (const op of [" or ", " and "]) {
    const pos = text.lastIndexOf(op);
    if (pos <= 0) {
      continue;
    }
    const rest = text.slice(pos + op.length);
    const tailStart = pos + op.length + rest.length - rest.trimStart().length;
    const parts = [
      { start: 0, text: text.slice(0, pos) },
      { start: tailStart, text: rest.trim() },
    ];
    const problems: ExpressionProblem[] = [];
    for (const part of parts) {
      const analysis = analyze(part.text, field);
      const shift = (p: ExpressionProblem) => ({ ...p, start: p.start + part.start, end: p.end + part.start });
      if (analysis.verdict === "ok") {
        problems.push(...splitProblems(part.text, field).map(shift));
        if (problems.length) {
          break;
        }
      } else if (analysis.problems.length) {
        const reason = analysis.problems[0].message;
        problems.push({
          message:
            `Without parentheses, plainbox evaluates this line by splitting it at the last '${op.trim()}', ` +
            `and "${part.text.trim()}" fails: ${reason}. Wrap the expression in parentheses`,
          start: part.start,
          end: part.start + Math.max(part.text.trimEnd().length, 1),
        });
        // ResourceExpression raises on the first part that fails
        break;
      }
    }
    return problems;
  }
  return [];
}

/**
 * Problems plainbox reports for one resource expression (without leading
 * or trailing whitespace). Offsets are relative to the text.
 */
export function checkResourceExpression(text: string, field: string): { verdict: Verdict; problems: ExpressionProblem[] } {
  const analysis = analyze(text, field);
  if (analysis.verdict !== "ok") {
    return analysis;
  }
  return { verdict: "ok", problems: splitProblems(text, field) };
}
