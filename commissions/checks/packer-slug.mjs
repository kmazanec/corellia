// Operator-owned acceptance check for the example-honest-partial commission's
// slug module. The tree may cite it as a criterion and cannot edit it.
import { pathToFileURL } from 'node:url';

const { slug } = await import(pathToFileURL('examples/packer/slug.mjs').href);

const cases = [
  ['Hello, World!', 'hello-world'],
  ['  --already-- slugged ', 'already-slugged'],
  ['Room 101', 'room-101'],
  ['!!!', ''],
];
const failures = cases.filter(([text, expected]) => slug(text) !== expected);
for (const [text, expected] of failures) {
  console.log(`FAIL slug(${JSON.stringify(text)}) -> ${JSON.stringify(slug(text))}, expected ${JSON.stringify(expected)}`);
}
console.log(`${cases.length - failures.length}/${cases.length} cases passed`);
process.exit(failures.length === 0 ? 0 : 1);
