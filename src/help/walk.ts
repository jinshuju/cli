import type { Operation, PayloadTarget } from '../spec.js';
import type { OpenApiDocument } from '../spec-live.js';
import { isRecord } from '../values.js';

/**
 * Finding one's way through a whole OpenAPI document: `$ref`s followed,
 * `allOf` folded in, a key looked for in every shape a schema may take. This is
 * the document as served, descriptions and all; src/spec.ts walks the generated
 * table, which keeps only constraints. A path is written the same in both:
 * properties joined by dots, `[]` stepping into a list's items
 * (`fields[].choices`), and `.` alone for the payload as a whole.
 *
 * A `$ref` that points back at a schema already on the way is followed no
 * further, so a recursive schema stops.
 */

export type Node = Record<string, unknown>;

/** A schema with its `$ref`s followed and its `allOf` parts folded in, and the names it was reached by. */
export interface Folded {
  readonly schema: Node;
  readonly names: readonly string[];
}

const SCHEMA_REF = '#/components/schemas/';

export interface Step {
  readonly name: string;
  readonly items: boolean;
}

export function stepsOf(path: string): Step[] {
  if (path === '.' || path === '') return [];
  return path.split('.').map((part) => {
    const items = part.endsWith('[]');
    return { name: items ? part.slice(0, -2) : part, items };
  });
}

interface FoundOperation {
  readonly operation: Node;
  readonly method: string;
  readonly route: string;
}

/**
 * An operation by its id, or by its method and path when the document has given
 * it another: it is still the same request. What a path calls its parameters
 * is not part of that.
 */
export function operationIn(
  document: OpenApiDocument,
  id: string,
  sent: Pick<Operation, 'method' | 'path'>
): FoundOperation | undefined {
  const all = Object.entries(document.paths).flatMap(([route, item]) =>
    Object.entries(isRecord(item) ? item : {}).flatMap(([method, operation]) =>
      isRecord(operation) ? [{ operation, method, route }] : []
    )
  );
  const shape = (route: string) => route.replace(/\{[^}]*\}/g, '{}');
  return (
    all.find(({ operation }) => operation.operationId === id) ??
    all.find(({ method, route }) => method.toUpperCase() === sent.method && shape(route) === shape(sent.path))
  );
}

export function rootSchema(document: OpenApiDocument, operation: Node, target: PayloadTarget): Node | undefined {
  if (target.param !== undefined) {
    const params = Array.isArray(operation.parameters) ? operation.parameters : [];
    for (const raw of params) {
      const param = isRecord(raw) ? deref(document, raw) : undefined;
      if (!param || param.name !== target.param) continue;
      const content = isRecord(param.content) ? param.content['application/json'] : undefined;
      const schema = isRecord(content) ? content.schema : param.schema;
      return isRecord(schema) ? schema : undefined;
    }
    return undefined;
  }
  const body = isRecord(operation.requestBody) ? deref(document, operation.requestBody) : undefined;
  const content = body && isRecord(body.content) ? body.content['application/json'] : undefined;
  return isRecord(content) && isRecord(content.schema) ? content.schema : undefined;
}

/** A `$ref` inside the document, followed once. */
function deref(document: OpenApiDocument, node: Node): Node | undefined {
  if (typeof node.$ref !== 'string') return node;
  if (!node.$ref.startsWith('#/')) return undefined;
  let here: unknown = document;
  for (const part of node.$ref.slice(2).split('/')) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isRecord(here) || !Object.hasOwn(here, key)) return undefined;
    here = here[key];
  }
  return isRecord(here) ? here : undefined;
}

export function refName(ref: unknown): string | undefined {
  return typeof ref === 'string' && ref.startsWith(SCHEMA_REF) ? ref.slice(SCHEMA_REF.length) : undefined;
}

/**
 * The schema as one object: `$ref`s followed, `allOf` parts merged in. A
 * schema already on the way is not entered again, which is what stops a
 * recursive one.
 */
export function fold(document: OpenApiDocument, node: Node, seen: Set<Node> = new Set()): Folded {
  const names: string[] = [];
  let here: Node | undefined = node;
  while (here && typeof here.$ref === 'string') {
    if (seen.has(here)) return { schema: {}, names };
    seen.add(here);
    const name = refName(here.$ref);
    if (name) names.push(name);
    here = deref(document, here);
  }
  if (!here || seen.has(here)) return { schema: {}, names };
  seen.add(here);
  const parts = Array.isArray(here.allOf) ? here.allOf.filter(isRecord) : [];
  if (parts.length === 0) return { schema: here, names };

  const merged: Node = { ...here };
  delete merged.allOf;
  const properties: Node = isRecord(here.properties) ? { ...here.properties } : {};
  const required = new Set(Array.isArray(here.required) ? here.required : []);
  for (const part of parts) {
    const inner = fold(document, part, seen);
    for (const [key, value] of Object.entries(inner.schema)) {
      if (key === 'properties' && isRecord(value)) {
        for (const [name, schema] of Object.entries(value))
          if (!Object.hasOwn(properties, name)) properties[name] = schema;
      } else if (key === 'required' && Array.isArray(value)) {
        for (const name of value) required.add(name);
      } else if (!Object.hasOwn(merged, key)) {
        merged[key] = value;
      }
    }
    if (names.length === 0) names.push(...inner.names);
  }
  if (Object.keys(properties).length > 0) merged.properties = properties;
  if (required.size > 0) merged.required = [...required];
  return { schema: merged, names };
}

interface Property {
  readonly schema: Node;
  readonly required: boolean;
  /** Reached through additionalProperties: any key is taken here. */
  readonly additional: boolean;
}

/**
 * What a walk through the shapes of a schema has been through, kept apart:
 * the schemas it read (as folded), and the branches it took (as written in
 * the document). One set for both would stop at every branch written out in
 * place, which folds to itself. A branch is a node of the document, the same
 * object each time it is reached, so a `$ref` that leads back is taken once
 * and the walk ends, even through an `allOf` that folds anew each time.
 */
interface Visited {
  readonly schemas: Set<Node>;
  readonly branches: Set<Node>;
}

function visited(): Visited {
  return { schemas: new Set(), branches: new Set() };
}

/** A property as the object declares it, or as any of the shapes it may take (oneOf, anyOf) does. */
export function propertyOf(document: OpenApiDocument, folded: Folded, name: string): Property | undefined {
  const found = shapesOfProperty(document, folded, name, visited());
  return found && { schema: asOne(found.shapes), required: found.required, additional: found.additional };
}

/** The same as a list, one schema for each distinct way the shapes write the property. */
function shapesOfProperty(
  document: OpenApiDocument,
  folded: Folded,
  name: string,
  seen: Visited
): { shapes: Node[]; required: boolean; additional: boolean } | undefined {
  const schema = folded.schema;
  if (seen.schemas.has(schema)) return undefined;
  seen.schemas.add(schema);
  const properties = isRecord(schema.properties) ? schema.properties : {};
  if (Object.hasOwn(properties, name) && isRecord(properties[name])) {
    const required = Array.isArray(schema.required) && schema.required.includes(name);
    return { shapes: [properties[name] as Node], required, additional: false };
  }
  let tried = 0;
  const found = variantsOf(schema).flatMap((variant) => {
    if (seen.branches.has(variant)) return [];
    seen.branches.add(variant);
    tried += 1;
    return shapesOfProperty(document, fold(document, variant), name, seen) ?? [];
  });
  if (found.length > 0) {
    return {
      shapes: distinct(found.flatMap((one) => one.shapes)),
      // Required only when every shape has the key and requires it: a shape
      // without it does not ask for it at all.
      required: found.length === tried && found.every((one) => one.required),
      additional: found.length === 1 && found[0]?.additional === true
    };
  }
  // An object open to any key (an entry, keyed by field api_code) takes this
  // one too: what it takes is what additionalProperties says.
  if (!isOpen(schema)) return undefined;
  const open = schema.additionalProperties;
  return { shapes: [isRecord(open) ? open : {}], required: false, additional: true };
}

/**
 * What a list's items are: its own `items`, or, for a key several shapes
 * share (`choices` under `fields.add[]`), the items of each shape that is a
 * list, as one union. Nothing when no shape is a list.
 */
export function itemsOf(document: OpenApiDocument, schema: Node): Node | undefined {
  const shapes = itemShapes(document, schema, new Set());
  return shapes.length > 0 ? asOne(shapes) : undefined;
}

function itemShapes(document: OpenApiDocument, schema: Node, seen: Set<Node>): Node[] {
  if (isRecord(schema.items)) return [schema.items];
  if (seen.has(schema)) return [];
  seen.add(schema);
  return distinct(variantsOf(schema).flatMap((variant) => itemShapes(document, fold(document, variant).schema, seen)));
}

/** A schema written out the same way twice (`answers` on a dozen question types) is kept once. */
function distinct(schemas: readonly Node[]): Node[] {
  const kept = new Map<string, Node>();
  for (const schema of schemas) {
    const key = JSON.stringify(schema);
    if (!kept.has(key)) kept.set(key, schema);
  }
  return [...kept.values()];
}

function asOne(shapes: readonly Node[]): Node {
  return shapes.length === 1 ? (shapes[0] as Node) : { anyOf: [...shapes] };
}

/** Whether a schema, or any shape it may take, is a list. */
export function isList(document: OpenApiDocument, schema: Node, seen: Set<Node> = new Set()): boolean {
  if (schema.type === 'array' || (Array.isArray(schema.type) && schema.type.includes('array'))) return true;
  if (seen.has(schema)) return false;
  seen.add(schema);
  return variantsOf(schema).some((variant) => isList(document, fold(document, variant).schema, seen));
}

/** A list's items as a command names them (`body.items`), when they are all in the document. */
export function namedItems(document: OpenApiDocument, names: readonly string[] | undefined): Node | undefined {
  if (!names || names.length === 0) return undefined;
  const schemas =
    isRecord(document.components) && isRecord(document.components.schemas) ? document.components.schemas : {};
  if (!names.every((name) => isRecord(schemas[name]))) return undefined;
  const refs = names.map((name) => ({ $ref: `${SCHEMA_REF}${name}` }));
  return refs.length === 1 ? refs[0] : { anyOf: refs };
}

/**
 * Whether an object takes keys it does not list: it says so, or it lists none
 * and does not forbid them (`entry: {type: object}` on a fill, keyed by
 * api_code). An object that lists its keys and says nothing more is read as
 * taking those, so a misspelt one is caught.
 */
export function isOpen(schema: Node): boolean {
  const open = schema.additionalProperties;
  if (open === true || isRecord(open)) return true;
  if (open === false) return false;
  const typed = schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'));
  return typed && !isRecord(schema.properties) && variantsOf(schema).length === 0;
}

/** Whether a schema says nothing of what it holds, beyond perhaps a description. */
export function isBlank(schema: Node): boolean {
  const words = ['type', 'enum', 'const', 'properties', 'items', 'additionalProperties', 'oneOf', 'anyOf'];
  return !words.some((word) => Object.hasOwn(schema, word));
}

export function variantsOf(schema: Node): Node[] {
  return [
    ...(Array.isArray(schema.oneOf) ? schema.oneOf : []),
    ...(Array.isArray(schema.anyOf) ? schema.anyOf : [])
  ].filter(isRecord);
}

/** The keys one level down, as their names: what a typo is compared against. */
export function siblingNames(document: OpenApiDocument, folded: Folded, seen: Visited = visited()): string[] {
  if (seen.schemas.has(folded.schema)) return [];
  seen.schemas.add(folded.schema);
  const names = new Set(Object.keys(isRecord(folded.schema.properties) ? folded.schema.properties : {}));
  for (const variant of variantsOf(folded.schema)) {
    if (seen.branches.has(variant)) continue;
    seen.branches.add(variant);
    for (const name of siblingNames(document, fold(document, variant), seen)) names.add(name);
  }
  return [...names];
}
