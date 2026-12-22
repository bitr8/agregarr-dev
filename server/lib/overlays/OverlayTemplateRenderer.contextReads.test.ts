import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

// Reads of context fields must be mirrored in elementDrawFields (the overlay
// input hash relies on it), so every use of `context` in the renderer is
// pinned here: line text with an exact count, and the callees it is passed to.
const ALLOWED_LINES: Record<string, number> = {
  'context: OverlayRenderContext': 7,
  'context: OverlayRenderContext,': 1,
  'const raw = context[colorScaleContextField(scale.field)];': 1,
  "(el) => el.type === 'variable' && evaluateCondition(el.condition, context)": 1,
  'const value = context[field];': 1,
  'if (!this.hasRequiredVariables(elements, context)) {': 1,
  '!evaluateCondition(element.condition, context)': 1,
  context: 5,
  'const variableValue = context[segment.field];': 1,
  '(props.colorScale && resolveColorScale(props.colorScale, context)) ||': 1,
  'const fieldValue = context[props.field];': 1,
};

const ALLOWED_CALLEES = [
  'evaluateCondition',
  'resolveColorScale',
  'this.hasRequiredVariables',
  'this.renderOverlayElements',
  'this.renderElement',
  'this.renderTileElement',
  'this.renderVariableElement',
  'this.renderMappedIconElement',
];

function stripComments(source: string): string {
  return source
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');
}

function contextLineCounts(source: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of stripComments(source).split('\n')) {
    const t = line.trim();
    if (/\bcontext\b/.test(t)) counts[t] = (counts[t] ?? 0) + 1;
  }
  return counts;
}

// Callee of every call that receives `context` as a bare argument.
function contextCallees(source: string): string[] {
  const text = stripComments(source);
  const callees: string[] = [];
  const re = /\bcontext\b(?!\s*[[:.])/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 0;
    let i = m.index - 1;
    for (; i >= 0; i--) {
      if (text[i] === ')') depth++;
      else if (text[i] === '(') {
        if (depth === 0) break;
        depth--;
      }
    }
    if (i < 0) continue;
    const before = text.slice(0, i).match(/[\w.$]+\s*$/);
    if (before) callees.push(before[0].trim());
  }
  return callees;
}

const source = readFileSync(
  path.join(__dirname, 'OverlayTemplateRenderer.ts'),
  'utf8'
);

describe('OverlayTemplateRenderer context reads', () => {
  it('uses context only on the known lines, the known number of times', () => {
    expect(contextLineCounts(source)).toEqual(ALLOWED_LINES);
  });

  it('passes context only to known callees', () => {
    const unknown = contextCallees(source).filter(
      (c) => !ALLOWED_CALLEES.includes(c)
    );
    expect(unknown).toEqual([]);
  });

  it('detects a duplicated read and an unknown callee', () => {
    const fake =
      source + '\nconst a = context[field];\nsomethingElse(x, context);\n';
    expect(contextLineCounts(fake)).not.toEqual(ALLOWED_LINES);
    expect(contextCallees(fake)).toContain('somethingElse');
  });
});
