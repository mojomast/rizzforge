import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';

const load = name => JSON.parse(readFileSync(new URL(`../../contracts/${name}`, import.meta.url)));
const sources = { 'compiler-input': 'CompilerInput', 'compiler-output': 'CompilerOutput', event: 'ProjectEvent' };
export const document = load('openapi.json');
for (const [name, key] of Object.entries(sources)) document.components.schemas[key] = load(`${name}.schema.json`);
function rewrite(node) {
  if (!node || typeof node !== 'object') return;
  if (node.$ref?.startsWith('./')) {
    const key = sources[node.$ref.slice(2).replace(/\.schema\.json$/, '')];
    if (!key) throw new Error('Unknown contract reference');
    node.$ref = `#/components/schemas/${key}`;
  }
  Object.values(node).forEach(rewrite);
}
rewrite(document);
const ajv = new Ajv({ strict: false, ownProperties: true, validateFormats: true });
formats(ajv);
function validator(schema) {
  const rebase = JSON.stringify(schema).replaceAll('"#/components/schemas/', '"urn:rizzforge:v1#/$defs/');
  return ajv.compile(JSON.parse(rebase));
}
ajv.addSchema({ $id: 'urn:rizzforge:v1', $defs: JSON.parse(JSON.stringify(document.components.schemas).replaceAll('"#/components/schemas/', '"#/$defs/')) });
export const schemas = Object.fromEntries(Object.keys(document.components.schemas).map(k => [k, validator({$ref:`#/components/schemas/${k}`})]));
export const routes = Object.entries(document.paths).flatMap(([path, methods]) => Object.entries(methods).map(([verb, op]) => {
  const names = [], pattern = path.split('/').map(part => part.startsWith('{') ? (names.push(part.slice(1,-1)), '([A-Za-z0-9][A-Za-z0-9_-]{0,95})') : part.replaceAll('.', '\\.')).join('/');
  const status = Number(Object.keys(op.responses).find(s => s.startsWith('2')));
  const body = op.requestBody?.content['application/json'].schema;
  const response = op.responses[status].content?.['application/json']?.schema;
  return {path, method:verb.toUpperCase(), names, regex:new RegExp(`^${pattern}$`), op:op.operationId, scope:op['x-required-scope'], status,
    input:body && validator(body), output:response && validator(response),
    parameters:(op.parameters || []).map(p => ({...p, valid:validator(p.schema)}))};
}));
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
