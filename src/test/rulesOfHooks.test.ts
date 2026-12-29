import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'dist', 'backend'].includes(entry.name)) continue;
      results.push(...collectSourceFiles(full));
    } else if ((full.endsWith('.tsx') || full.endsWith('.ts')) && !full.includes('.test.')) {
      results.push(full);
    }
  }
  return results;
}

function getHookName(node: ts.Node): string | null {
  if (!ts.isCallExpression(node)) return null;
  let name: string | null = null;
  if (ts.isIdentifier(node.expression)) {
    name = node.expression.text;
  } else if (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.name) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'React'
  ) {
    name = node.expression.name.text;
  }
  return name && /^use[A-Z]/.test(name) ? name : null;
}

function isComponentOrHook(name: string): boolean {
  return /^[A-Z]/.test(name) || /^use[A-Z]/.test(name);
}

describe('React Rules of Hooks AST guard (prevents Minified React error #310)', () => {
  it('has no React hooks called after early returns or inside dynamic branches', () => {
    const root = path.resolve(__dirname, '../..');
    const files = [
      ...collectSourceFiles(path.join(root, 'app')),
      ...collectSourceFiles(path.join(root, 'src')),
    ];
    const violations: string[] = [];

    const checkBody = (
      relFile: string,
      sf: ts.SourceFile,
      fnName: string,
      body: ts.Block,
    ) => {
      let firstEarlyReturnLine: number | null = null;

      const scanExpr = (node: ts.Node | undefined, insideBranch: boolean, desc: string) => {
        if (!node) return;
        if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;

        const hook = getHookName(node);
        if (hook) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          // Static test-env mock guard in app/_layout.tsx (typeof useRouter === 'function')
          const isStaticEnvGuard =
            relFile === 'app/_layout.tsx' && fnName === 'RootLayoutNav' && hook === 'useRouter';
          if (!isStaticEnvGuard) {
            if (insideBranch) {
              violations.push(`${relFile}:${line} [${fnName}] hook "${hook}" inside ${desc}`);
            } else if (firstEarlyReturnLine !== null) {
              violations.push(
                `${relFile}:${line} [${fnName}] hook "${hook}" after early return at line ${firstEarlyReturnLine}`,
              );
            }
          }
        }

        if (ts.isConditionalExpression(node)) {
          scanExpr(node.condition, insideBranch, desc);
          scanExpr(node.whenTrue, true, 'ternary branch');
          scanExpr(node.whenFalse, true, 'ternary branch');
          return;
        }
        if (
          ts.isBinaryExpression(node) &&
          (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
            node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
          scanExpr(node.left, insideBranch, desc);
          scanExpr(node.right, true, 'logical short-circuit');
          return;
        }
        ts.forEachChild(node, (child) => scanExpr(child, insideBranch, desc));
      };

      const containsReturn = (node: ts.Node | undefined): boolean => {
        if (!node || ts.isFunctionLike(node)) return false;
        if (ts.isReturnStatement(node)) return true;
        let found = false;
        ts.forEachChild(node, (child) => {
          if (containsReturn(child)) found = true;
        });
        return found;
      };

      const checkStmt = (stmt: ts.Statement | undefined, insideBranch: boolean, desc: string) => {
        if (!stmt) return;
        if (ts.isReturnStatement(stmt)) {
          scanExpr(stmt.expression, insideBranch, desc);
          return;
        }
        if (ts.isIfStatement(stmt)) {
          scanExpr(stmt.expression, insideBranch, desc);
          const visitSub = (sub: ts.Statement | undefined, subDesc: string) => {
            if (!sub) return;
            if (ts.isBlock(sub)) {
              sub.statements.forEach((s) => checkStmt(s, true, subDesc));
            } else {
              checkStmt(sub, true, subDesc);
            }
          };
          visitSub(stmt.thenStatement, 'if-branch');
          visitSub(stmt.elseStatement, 'else-branch');
          if (
            !insideBranch &&
            firstEarlyReturnLine === null &&
            (containsReturn(stmt.thenStatement) || containsReturn(stmt.elseStatement))
          ) {
            firstEarlyReturnLine = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
          }
          return;
        }
        if (
          ts.isForStatement(stmt) ||
          ts.isForOfStatement(stmt) ||
          ts.isForInStatement(stmt) ||
          ts.isWhileStatement(stmt) ||
          ts.isDoStatement(stmt)
        ) {
          scanExpr(stmt, true, 'loop');
          return;
        }
        if (ts.isSwitchStatement(stmt)) {
          scanExpr(stmt.expression, insideBranch, desc);
          stmt.caseBlock.clauses.forEach((c) =>
            c.statements.forEach((s) => checkStmt(s, true, 'switch case')),
          );
          return;
        }
        if (ts.isTryStatement(stmt)) {
          stmt.tryBlock.statements.forEach((s) => checkStmt(s, insideBranch, desc));
          if (stmt.catchClause) {
            stmt.catchClause.block.statements.forEach((s) => checkStmt(s, true, 'catch block'));
          }
          if (stmt.finallyBlock) {
            stmt.finallyBlock.statements.forEach((s) => checkStmt(s, insideBranch, desc));
          }
          return;
        }
        scanExpr(stmt, insideBranch, desc);
      };

      for (const stmt of body.statements) {
        checkStmt(stmt, false, '');
      }
    };

    for (const file of files) {
      const relFile = path.relative(root, file).replace(/\\/g, '/');
      const code = fs.readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(
        file,
        code,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );

      const visit = (node: ts.Node) => {
        if (ts.isFunctionDeclaration(node) && node.name && isComponentOrHook(node.name.text) && node.body) {
          checkBody(relFile, sf, node.name.text, node.body);
        } else if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          isComponentOrHook(node.name.text) &&
          node.initializer
        ) {
          let init: ts.Expression = node.initializer;
          if (
            ts.isCallExpression(init) &&
            init.arguments.length > 0 &&
            ts.isFunctionLike(init.arguments[0])
          ) {
            init = init.arguments[0];
          }
          if (ts.isFunctionLike(init) && init.body && ts.isBlock(init.body)) {
            checkBody(relFile, sf, node.name.text, init.body);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(violations).toEqual([]);
  });
});
