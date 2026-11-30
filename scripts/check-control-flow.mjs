import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from '@babel/parser';

const messageMethods = new Set(['includes', 'startsWith', 'endsWith', 'match', 'matchAll', 'search']);
const comparisonOperators = new Set(['==', '!=', '===', '!==', '<', '<=', '>', '>=']);
const functionScopes = new Set([
  'ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration',
  'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod', 'StaticBlock',
]);
const metadata = new Set(['loc', 'start', 'end', 'extra', 'errors']);

function isMember(node) {
  return node?.type === 'MemberExpression' || node?.type === 'OptionalMemberExpression';
}

function memberName(member) {
  if (member.computed && member.property.type === 'StringLiteral') return member.property.value;
  if (!member.computed && member.property.type === 'Identifier') return member.property.name;
}

function isMessageMember(node) {
  return isMember(node) && memberName(node) === 'message';
}

function isDirectMessageMatch(node) {
  if (node.type === 'BinaryExpression') {
    return comparisonOperators.has(node.operator) && (isMessageMember(node.left) || isMessageMember(node.right));
  }
  if ((node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') || !isMember(node.callee)) {
    return false;
  }
  const method = memberName(node.callee);
  return method === 'test'
    ? isMessageMember(node.arguments[0])
    : messageMethods.has(method) && isMessageMember(node.callee.object);
}

export function findControlFlowViolations(file, text) {
  const source = parse(text, {
    sourceType: 'unambiguous',
    sourceFilename: file,
    plugins: ['typescript', ...(file.endsWith('.tsx') ? ['jsx'] : [])],
    attachComment: false,
  });
  const violations = [];
  const report = (node, rule) => {
    violations.push({ file, line: node.loc.start.line, rule });
  };

  function visit(node, ifDepth, conditionalDepth, isElseIf = false) {
    if (functionScopes.has(node.type)) {
      ifDepth = 0;
      conditionalDepth = 0;
    }
    if (node.type === 'IfStatement' && !isElseIf) {
      ifDepth += 1;
      if (ifDepth > 2) report(node, 'MAX_IF_DEPTH');
    }
    if (node.type === 'ConditionalExpression') {
      conditionalDepth += 1;
      if (conditionalDepth > 1) report(node, 'NO_NESTED_TERNARY');
    }
    if (node.type === 'CatchClause' && node.body.body.length === 0) {
      report(node, 'NO_EMPTY_CATCH');
    }
    if (isDirectMessageMatch(node)) {
      report(node, 'NO_DIRECT_MESSAGE_MATCH');
    }
    for (const [key, value] of Object.entries(node)) {
      if (metadata.has(key)) continue;
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child?.type) visit(child, ifDepth, conditionalDepth);
        }
      } else if (value?.type) {
        visit(value, ifDepth, conditionalDepth, node.type === 'IfStatement' && key === 'alternate');
      }
    }
  }

  visit(source.program, 0, 0);
  return violations;
}

export async function checkControlFlow(root, targets) {
  const violations = [];
  for (const [file, rules] of Object.entries(targets)) {
    const text = await readFile(join(root, file), 'utf8');
    violations.push(...findControlFlowViolations(file, text).filter(({ rule }) => rules.includes(rule)));
  }
  return violations;
}
