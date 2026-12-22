import type { PayloadTarget } from '../spec.js';
import type { OpenApiDocument } from '../spec-live.js';
import { isRecord } from '../values.js';

/**
 * A second reading of an OpenAPI document, for the test that walks every key
 * help can be asked about. It shares no code with src/help/walk.ts on purpose:
 * a mistake there must not be one here too. Where help folds schemas together,
 * this spells out every way a value may be written and asks each in turn.
 */

type Node = Record<string, unknown>;

/** One way an object or a list may be written: every oneOf / anyOf settled, every allOf added up. */
interface Way {
  readonly properties: ReadonlyMap<string, Node>;
  readonly required: ReadonlySet<unknown>;
  readonly items?: Node;
}

/** What a path leads to: the schemas a value there may be held to, any one of them. */
export type Place = readonly Node[];

const records = (value: unknown): Node[] => (Array.isArray(value) ? value.filter(isRecord) : []);

export function specOracle(document: OpenApiDocument) {
  const known = new Map<Node, Way[]>();

  function resolve(node: Node): Node {
    let here = node;
    while (typeof here.$ref === 'string') {
      here = here.$ref
        .slice(2)
        .split('/')
        .reduce<any>((at, part) => at[part], document) as Node;
    }
    return here;
  }

  function waysOf(node: Node, above: readonly Node[] = []): Way[] {
    const here = resolve(node);
    if (above.includes(here)) return [];
    const kept = known.get(here);
    if (kept) return kept;
    const on = [...above, here];
    const union = [...records(here.oneOf), ...records(here.anyOf)];
    const factors = records(here.allOf).map((part) => waysOf(part, on));
    if (union.length > 0) factors.push(union.flatMap((branch) => waysOf(branch, on)));
    let ways: Way[] = [
      {
        properties: new Map(Object.entries(isRecord(here.properties) ? here.properties : {}) as [string, Node][]),
        required: new Set(Array.isArray(here.required) ? here.required : []),
        items: isRecord(here.items) ? here.items : undefined
      }
    ];
    for (const factor of factors.filter((one) => one.length > 0)) {
      ways = ways.flatMap((way) =>
        factor.map((more) => ({
          properties: new Map([...more.properties, ...way.properties]),
          required: new Set([...way.required, ...more.required]),
          items: way.items ?? more.items
        }))
      );
    }
    if (above.length === 0) known.set(here, ways);
    return ways;
  }

  const ways = (place: Place) => place.flatMap((node) => waysOf(node));

  /** Every schema a value may be held to at once or by turns: through `$ref`, allOf, oneOf and anyOf. */
  function parts(place: Place, seen = new Set<Node>()): Node[] {
    return place.flatMap((node) => {
      const here = resolve(node);
      if (seen.has(here)) return [];
      seen.add(here);
      return [here, ...parts([...records(here.allOf), ...records(here.oneOf), ...records(here.anyOf)], seen)];
    });
  }

  function keys(place: Place): Map<string, Place> {
    const found = new Map<string, Set<Node>>();
    for (const way of ways(place)) {
      for (const [name, node] of way.properties) found.set(name, (found.get(name) ?? new Set()).add(node));
    }
    return new Map([...found].map(([name, nodes]) => [name, [...nodes]]));
  }

  function items(place: Place): Place {
    return [...new Set(ways(place).flatMap((way): Node[] => (way.items ? [way.items] : [])))].filter((node) =>
      parts([node]).some((part) => Object.keys(part).some((word) => word !== 'description'))
    );
  }

  function root(target: PayloadTarget): Place {
    const operation = Object.values(document.paths)
      .flatMap((item) => Object.values(item as Node))
      .find((one) => isRecord(one) && one.operationId === target.operation) as any;
    if (target.param === undefined) return [(resolve(operation.requestBody) as any).content['application/json'].schema];
    const param = records(operation.parameters)
      .map(resolve)
      .find((one) => one.name === target.param) as any;
    return [param.content['application/json'].schema];
  }

  return {
    root,
    keys,
    items,
    named: (names: readonly string[]): Place => names.map((name) => ({ $ref: `#/components/schemas/${name}` })),
    /** Whether every way of writing the object has the key and requires it. */
    requires: (place: Place, name: string) =>
      ways(place).every((way) => way.properties.has(name) && way.required.has(name)),
    isList: (place: Place) => parts(place).some((part) => [part.type].flat().includes('array')),
    values: (place: Place) =>
      new Set(
        parts(place).flatMap((part) => (Array.isArray(part.enum) ? part.enum : []).map((v) => JSON.stringify(v)))
      ),
    /** The same for two places that hold the same schemas, which is where a walk may stop. */
    identity: (() => {
      const ids = new Map<Node, number>();
      return (place: Place) =>
        [...new Set(place.map(resolve))].map((node) => ids.get(node) ?? ids.set(node, ids.size).size - 1).join();
    })()
  };
}
