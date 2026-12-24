// prints a files[] array (name, content_base64) for one scenario dir, minified JSON per file
import { readFileSync } from 'node:fs';
const dir = process.argv[2];
const out = ['scenario.yaml','sealed.yaml','rubric.yaml'].map(n => ({ name: n, content_base64: Buffer.from(JSON.stringify(JSON.parse(readFileSync(`${dir}/${n}`,'utf8')))).toString('base64') }));
console.log(JSON.stringify(out));
