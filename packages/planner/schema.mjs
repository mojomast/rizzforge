// The subset used by the tracked compiler and board request schemas.
export function validate(schema, value, resolve, path = '$') {
  if (!schema || typeof schema !== 'object') throw new Error('Unsupported schema');
  if (schema.$ref) return validate(resolve(schema.$ref), value, resolve, path);
  if (schema.anyOf) return schema.anyOf.some(s => !validate(s, value, resolve, path)) ? null : path;
  if (Object.hasOwn(schema, 'const') && schema.const !== value) return path;
  if (schema.enum && !schema.enum.includes(value)) return path;
  if (Array.isArray(schema.type)) {
    return schema.type.some(type => !validate({ ...schema, type }, value, resolve, path)) ? null : path;
  }
  switch (schema.type) {
    case 'null': return value === null ? null : path;
    case 'integer':
      return !Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum ? path : null;
    case 'string': {
      if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) return path;
      const length = [...value].length;
      if (length < schema.minLength || length > schema.maxLength) return path;
      if (schema.pattern && !new RegExp(`(?:${schema.pattern})(?![\\s\\S])`).test(value)) return path;
      if (schema.format === 'date-time' && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value) || !Number.isFinite(Date.parse(value)))) return path;
      return null;
    }
    case 'array': {
      if (!Array.isArray(value) || value.length < schema.minItems || value.length > schema.maxItems) return path;
      // All uniqueItems schemas here are arrays of primitive tokens.
      if (schema.uniqueItems && new Set(value).size !== value.length) return path;
      for (let i = 0; i < value.length; i++) {
        const issue = validate(schema.items, value[i], resolve, `${path}/${i}`);
        if (issue) return issue;
      }
      return null;
    }
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return path;
      for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) return `${path}/${key}`;
      for (const key of Object.keys(value)) {
        if (!schema.properties || !Object.hasOwn(schema.properties, key)) {
          if (schema.additionalProperties === false) return path;
        } else {
          const issue = validate(schema.properties[key], value[key], resolve, `${path}/${key}`);
          if (issue) return issue;
        }
      }
      return null;
    default: return null;
  }
}
