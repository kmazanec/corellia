import { describe, it, expect } from 'vitest';
import { testCases } from '../../src/library/test-cases.js';

describe('testCases', () => {
  it('names JavaScript and TypeScript cases, tables included', () => {
    const source = `
describe('math', () => {
  it('adds', () => {});
  test.only("doesn't overflow", () => {});
  it.each([[1, 2], [3, 4]])('doubles %s', () => {});
  it(\`handles \${kind}\`, () => {});
  test.beforeEach(() => {});
  expect(/x/.test('it("not a case")')).toBe(true);
  // it('commented out', () => {});
});
`;
    expect(testCases('tests/math.test.ts', source)).toEqual([
      'adds',
      "doesn't overflow",
      'doubles %s',
      'handles ${kind}',
    ]);
  });

  it('does not count a skipped case, or any case in a skipped suite', () => {
    const source = `
it.skip('one', () => {});
xit('two', () => {});
it.todo('three');
describe.skip('suite', () => { it('four', () => {}); });
it('five', () => {});
`;
    expect(testCases('a.test.js', source)).toEqual(['five']);
  });

  it('names Python and Go cases', () => {
    const python = 'def helper(): pass\n\n@pytest.mark.skip\ndef test_off(): pass\n\nclass TestX:\n    async def test_on(self): pass\n';
    expect(testCases('tests/test_x.py', python)).toEqual(['test_on']);
    expect(testCases('x_test.go', 'func TestAdd(t *testing.T) {}\nfunc helper() {}\n')).toEqual(['TestAdd']);
  });

  it('answers null, not zero, for a language it cannot read', () => {
    expect(testCases('spec/x_spec.rb', "it 'adds' do\nend\n")).toBeNull();
  });
});
