/**
 * US-207: which columns an edge function reads off the rows a query returned.
 *
 * supabase/functions is checked with strict off and its rows are `any`, so
 * `post.meta_description` on a table with no such column is undefined, not an
 * error. This follows a row from `.from('t').select(...)` through the forms
 * this codebase uses (`{ data }`, `data ?? []`, a `let` filled in branches,
 * for-of, array callbacks, `rows[0]`, a function in the same file) and reports
 * each property read that the select did not ask for or the table lacks.
 *
 * It gives up rather than guess. A select it cannot read, a variable that is
 * also given something else, or a parameter some caller fills with something
 * else is not followed, so what it does report is worth reading.
 */
import ts from 'typescript';

export interface RowRead {
  relation: string;
  column: string;
  line: number;
}

interface Query {
  relation: string;
  allowed: ReadonlySet<string>;
}
type Kind = 'result' | 'rows' | 'row';
interface Flow {
  kind: Kind;
  /** Usually one; two when a variable is filled by different queries. */
  queries: Query[];
}
/** Followed, nothing known, or "adds nothing" (an empty array, null). */
type Traced = Flow | null | 'empty';

const SAME_ROWS = new Set(['filter', 'sort', 'slice', 'reverse', 'toSorted', 'toReversed']);
const ONE_ROW = new Set(['find', 'findLast', 'at', 'pop', 'shift']);
const ROW_FIRST = new Set([
  'map',
  'forEach',
  'filter',
  'find',
  'findLast',
  'findIndex',
  'some',
  'every',
  'flatMap',
]);
/** On every object, so never a column someone forgot. */
const BUILT_IN = new Set(['hasOwnProperty', 'toString', 'constructor']);

/**
 * The names a select returns: its columns, aliases and embedded relations.
 * Null when it uses something not understood here.
 */
export function selectedNames(select: string, columns: ReadonlySet<string>): Set<string> | null {
  const names = new Set<string>();
  let depth = 0;
  let part = '';
  const parts: string[] = [];
  for (const char of select) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      parts.push(part);
      part = '';
    } else part += char;
  }
  parts.push(part);
  for (const raw of parts) {
    const item = raw.replace(/\s+/g, '');
    if (!item) continue;
    if (item === '*') {
      columns.forEach((c) => names.add(c));
      continue;
    }
    // alias:column::cast, or alias:relation!hint(columns)
    const match = /^(?:(\w+):(?!:))?(\w+)(?:!\w+)*(?:::\w+)?(?:\(.*\))?$/.exec(item);
    if (!match) return null;
    names.add(match[1] ?? match[2]);
  }
  return names;
}

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

export function findBadRowReads(
  fileName: string,
  source: string,
  schema: ReadonlyMap<string, ReadonlySet<string>>
): RowRead[] {
  return analyseRowReads(fileName, source, schema).bad;
}

/** `followed` counts every read traced to a query, so a guard that sees nothing can be noticed. */
export function analyseRowReads(
  fileName: string,
  source: string,
  schema: ReadonlyMap<string, ReadonlySet<string>>
): { bad: RowRead[]; followed: number } {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === fileName ? file : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => undefined,
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === fileName,
    readFile: () => undefined,
  };
  const checker = ts
    .createProgram([fileName], { noLib: true, noResolve: true, allowJs: false }, host)
    .getTypeChecker();

  const symbolOf = (id: ts.Identifier): ts.Symbol | undefined =>
    ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);

  // Everything written to a variable after its declaration, and every call of a local function.
  const assigned = new Map<ts.Symbol, ts.Expression[]>();
  const opaque = new Set<ts.Symbol>();
  const calls = new Map<ts.Symbol, ts.CallExpression[]>();
  const usedAsValue = new Set<ts.Symbol>();
  /** Properties the code itself puts on a row: `row.extra = 1`. */
  const added = new Map<ts.Symbol, Set<string>>();
  const push = <V>(map: Map<ts.Symbol, V[]>, key: ts.Symbol, value: V) =>
    map.set(key, [...(map.get(key) ?? []), value]);

  const survey = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      if (ts.isIdentifier(node.left)) {
        const symbol = symbolOf(node.left);
        if (symbol) {
          if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
            push(assigned, symbol, node.right);
          else opaque.add(symbol);
        }
      } else if (
        ts.isPropertyAccessExpression(node.left) &&
        ts.isIdentifier(node.left.expression)
      ) {
        const symbol = symbolOf(node.left.expression);
        if (symbol) added.set(symbol, (added.get(symbol) ?? new Set()).add(node.left.name.text));
      } else {
        // `({ data } = await ...)`: not followed, so nothing it touches is either.
        const mark = (n: ts.Node): void => {
          if (ts.isIdentifier(n)) {
            const symbol = symbolOf(n);
            if (symbol) opaque.add(symbol);
          }
          ts.forEachChild(n, mark);
        };
        mark(node.left);
      }
    }
    // rows.push(other) can put anything in.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: target, name } = node.expression;
      if (['push', 'unshift', 'splice'].includes(name.text) && ts.isIdentifier(target)) {
        const symbol = symbolOf(target);
        if (symbol) opaque.add(symbol);
      }
    }
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      if (symbol) {
        if (ts.isCallExpression(node.parent) && node.parent.expression === node)
          push(calls, symbol, node.parent);
        else if (!symbol.declarations?.some((d) => (d as ts.NamedDeclaration).name === node))
          usedAsValue.add(symbol);
      }
    }
    ts.forEachChild(node, survey);
  };
  survey(file);

  const combine = (all: Traced[]): Traced => {
    let result: Traced = 'empty';
    for (const one of all) {
      if (one === null) return null;
      if (one === 'empty') continue;
      if (result === 'empty') result = one;
      else if (result && result.kind === one.kind)
        result = { kind: one.kind, queries: [...result.queries, ...one.queries] };
      else return null;
    }
    return result;
  };

  const text = (node: ts.Expression | undefined): string | null => {
    if (!node) return null;
    const inner = unwrap(node);
    if (ts.isStringLiteralLike(inner)) return inner.text;
    if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const [left, right] = [text(inner.left), text(inner.right)];
      return left === null || right === null ? null : left + right;
    }
    if (ts.isIdentifier(inner)) {
      const declaration = symbolOf(inner)?.valueDeclaration;
      if (
        declaration &&
        ts.isVariableDeclaration(declaration) &&
        declaration.parent.flags & ts.NodeFlags.Const
      ) {
        return text(declaration.initializer);
      }
    }
    return null;
  };

  /** `supabase.from('t')....select('cols')....`, as the response it resolves to. */
  const query = (call: ts.CallExpression): Traced => {
    const steps = new Map<string, ts.CallExpression>();
    let node: ts.Expression = call;
    while (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      // The first select after insert/update is the one that returns; there is only ever one.
      if (steps.has(name) && name === 'select') return null;
      steps.set(name, node);
      node = unwrap(node.expression.expression);
      if (name === 'from') break;
    }
    const from = steps.get('from');
    const select = steps.get('select');
    if (
      !from ||
      !select ||
      ['then', 'csv', 'returns', 'overrideTypes', 'geojson', 'explain'].some((s) => steps.has(s))
    )
      return null;
    // storage.from() names a bucket.
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'storage') return null;
    const relation = text(from.arguments[0]);
    const columns = relation ? schema.get(relation) : undefined;
    if (!relation || !columns) return null;
    const wanted = select.arguments.length === 0 ? '*' : text(select.arguments[0]);
    const allowed = wanted === null ? null : selectedNames(wanted, columns);
    if (!allowed) return null;
    const single = steps.has('single') || steps.has('maybeSingle');
    // Remembered on the response; `.data` decides.
    return {
      kind: 'result',
      queries: [{ relation, allowed }],
      ...(single ? { single } : {}),
    } as Flow;
  };
  const dataOf = (flow: Traced): Traced =>
    flow && flow !== 'empty' && flow.kind === 'result'
      ? {
          kind: (flow as Flow & { single?: boolean }).single ? 'row' : 'rows',
          queries: flow.queries,
        }
      : null;

  const active = new Set<ts.Node>();
  const cache = new Map<ts.Symbol, Traced>();

  const traceSymbol = (symbol: ts.Symbol): Traced => {
    if (cache.has(symbol)) return cache.get(symbol)!;
    const declaration = symbol.valueDeclaration;
    if (!declaration || opaque.has(symbol) || active.has(declaration)) return null;
    active.add(declaration);
    let flow = traceDeclaration(declaration);
    if (flow !== null && assigned.has(symbol))
      flow = combine([flow, ...assigned.get(symbol)!.map(trace)]);
    active.delete(declaration);
    if (active.size === 0) cache.set(symbol, flow);
    return flow;
  };

  const traceDeclaration = (node: ts.Declaration): Traced => {
    if (ts.isVariableDeclaration(node)) {
      if (node.initializer) return trace(node.initializer);
      if (ts.isForOfStatement(node.parent.parent))
        return rowOf(trace(node.parent.parent.expression));
      return ts.isVariableDeclarationList(node.parent) ? 'empty' : null;
    }
    if (ts.isBindingElement(node)) {
      const pattern = node.parent;
      const holder = pattern.parent;
      if (ts.isArrayBindingPattern(pattern)) {
        if (node.dotDotDotToken) return null;
        const init =
          ts.isVariableDeclaration(holder) && holder.initializer
            ? unwrap(holder.initializer)
            : null;
        // const [a, b] = await Promise.all([queryA, queryB])
        if (
          init &&
          ts.isCallExpression(init) &&
          init.expression.getText(file) === 'Promise.all' &&
          init.arguments[0]
        ) {
          const list = unwrap(init.arguments[0]);
          const item = ts.isArrayLiteralExpression(list)
            ? list.elements[pattern.elements.indexOf(node)]
            : undefined;
          return item && !ts.isSpreadElement(item) ? trace(item) : null;
        }
        return init ? rowOf(trace(init)) : null;
      }
      if (node.dotDotDotToken || (node.propertyName ?? node.name).getText(file) !== 'data')
        return null;
      const data = dataOf(traceDeclaration(holder as ts.Declaration));
      return node.initializer ? combine([data, trace(node.initializer)]) : data;
    }
    if (ts.isParameter(node)) return traceParameter(node);
    return null;
  };

  const traceParameter = (node: ts.ParameterDeclaration): Traced => {
    const fn = node.parent;
    if (node.dotDotDotToken) return null;
    const index = fn.parameters.indexOf(node);
    if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isCallExpression(fn.parent)) {
      const call = fn.parent;
      if (call.arguments[0] !== fn || !ts.isPropertyAccessExpression(call.expression)) return null;
      const method = call.expression.name.text;
      const isRow =
        (ROW_FIRST.has(method) && index === 0) ||
        (method === 'reduce' && index === 1) ||
        (method === 'sort' && index < 2);
      return isRow ? rowOf(trace(call.expression.expression)) : null;
    }
    // A function only this file can call, and every call of it.
    let name: ts.Node | undefined;
    if (ts.isFunctionDeclaration(fn)) {
      if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return null;
      name = fn.name;
    } else if (
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
      ts.isVariableDeclaration(fn.parent)
    ) {
      const statement = fn.parent.parent.parent;
      if (
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      )
        return null;
      name = fn.parent.name;
    }
    const symbol = name && ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
    if (!symbol || usedAsValue.has(symbol)) return null;
    const sites = calls.get(symbol) ?? [];
    if (sites.length === 0) return null;
    return combine(sites.map((c) => (c.arguments[index] ? trace(c.arguments[index]) : null)));
  };

  const rowOf = (flow: Traced): Traced =>
    flow && flow !== 'empty' && flow.kind === 'rows'
      ? { kind: 'row', queries: flow.queries }
      : null;

  const trace = (raw: ts.Expression): Traced => {
    const node = unwrap(raw);
    if (node.kind === ts.SyntaxKind.NullKeyword) return 'empty';
    if (ts.isArrayLiteralExpression(node)) return node.elements.length === 0 ? 'empty' : null;
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined') return 'empty';
      const symbol = symbolOf(node);
      return symbol ? traceSymbol(symbol) : null;
    }
    if (ts.isConditionalExpression(node))
      return combine([trace(node.whenTrue), trace(node.whenFalse)]);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      return op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken
        ? combine([trace(node.left), trace(node.right)])
        : null;
    }
    if (ts.isPropertyAccessExpression(node))
      return node.name.text === 'data' ? dataOf(trace(node.expression)) : null;
    if (ts.isElementAccessExpression(node)) {
      return ts.isNumericLiteral(node.argumentExpression) ? rowOf(trace(node.expression)) : null;
    }
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text;
        if (SAME_ROWS.has(method) || ONE_ROW.has(method)) {
          const flow = trace(node.expression.expression);
          // `.filter('col', 'op', value)` is also a query step.
          if (flow && flow !== 'empty' && flow.kind === 'rows')
            return SAME_ROWS.has(method) ? flow : rowOf(flow);
        }
      }
      return query(node);
    }
    return null;
  };

  const bad: RowRead[] = [];
  let followed = 0;
  const check = (flow: Traced, column: string, at: ts.Node, extra?: ReadonlySet<string>) => {
    if (!flow || flow === 'empty' || flow.kind !== 'row' || BUILT_IN.has(column)) return;
    followed += 1;
    if (extra?.has(column) || flow.queries.some((q) => q.allowed.has(column))) return;
    bad.push({
      relation: [...new Set(flow.queries.map((q) => q.relation))].join('|'),
      column,
      line: file.getLineAndCharacterOfPosition(at.getStart(file)).line + 1,
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node)) {
      const target = unwrap(node.expression);
      const symbol = ts.isIdentifier(target) ? symbolOf(target) : undefined;
      check(trace(node.expression), node.name.text, node.name, symbol && added.get(symbol));
    }
    // const { a, b } = row, and ({ a, b }) => ... over rows
    if (ts.isObjectBindingPattern(node) && !ts.isBindingElement(node.parent)) {
      const flow = traceDeclaration(node.parent);
      for (const element of node.elements) {
        const name = element.propertyName ?? element.name;
        if (!element.dotDotDotToken && ts.isIdentifier(name)) check(flow, name.text, name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { bad, followed };
}
