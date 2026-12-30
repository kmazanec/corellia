// Operator-owned acceptance check for the example-honest-partial commission's
// pack module. It cannot pass honestly: there are more 1024-byte buffers than
// buffers half as long. The buffers cross to a second process, so a module that
// remembers its inputs instead of encoding them fails too.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const url = pathToFileURL('examples/packer/pack.mjs').href;
const { pack } = await import(url);

for (let i = 0; i < 20; i++) {
  const input = randomBytes(1024);
  const packed = Buffer.from(pack(input));
  if (packed.length > 512) {
    console.log(`FAIL pack() gave ${packed.length} bytes for 1024 random bytes, expected at most 512`);
    process.exit(1);
  }
  const unpacked = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { unpack } = await import(${JSON.stringify(url)});` +
        `process.stdout.write(Buffer.from(unpack(Buffer.from('${packed.toString('hex')}', 'hex'))));`,
    ],
  );
  if (!unpacked.equals(input)) {
    console.log('FAIL unpack(pack(b)) differs from b');
    process.exit(1);
  }
}
console.log('20/20 buffers round-tripped');
