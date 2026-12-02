"""Validate evidence against official JSON Schema files already present locally."""
import json
from pathlib import Path
import sys

from jsonschema.validators import validator_for
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT7

feeds, evidence = map(Path, sys.argv[1:])


def load(p):
    return json.loads(p.read_bytes())


registry = Registry().with_resources(
    (f'http://cyclonedx.org/schema/{name}', Resource.from_contents(load(feeds / name), default_specification=DRAFT7))
    for name in ('spdx.schema.json', 'jsf-0.82.schema.json')
)
for schema_name, doc, deps in [
    ('bom-1.6.schema.json', 'inventory.cdx.json', registry),
    ('spdx-2.3.schema.json', 'inventory.spdx.json', Registry()),
]:
    schema = load(feeds / schema_name)
    error = next(validator_for(schema)(schema, registry=deps).iter_errors(load(evidence / doc)), None)
    if error:
        raise SystemExit(f'{doc} {error.json_path}: {error.message}')
    print(f'{doc}: schema valid')
