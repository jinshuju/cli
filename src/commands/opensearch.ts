import { JSON_OPTION, UsageError } from '../options.js';
import { call } from '../spec.js';
import { YES_OPTION, confirmed, overriding, payload } from './shared.js';
import type { Command } from './types.js';
import { uploadFormImage } from './upload.js';

export const OPENSEARCH: readonly Command[] = [
  {
    path: ['opensearch', 'list'],
    summary: 'List public queries',
    options: [{ name: '--form', type: 'string', placeholder: '<token>', description: 'Only the queries of this form' }],
    request: (input) =>
      call('listOpensearchQueries', { query: { form_token: input.options.form as string | undefined } })
  },
  {
    path: ['opensearch', 'get'],
    summary: 'Show a public query',
    args: [{ name: 'query', required: true, description: 'Public query token' }],
    request: (input) => call('getOpensearchQuery', { path: { query_token: input.args.query } })
  },
  {
    path: ['opensearch', 'fields'],
    summary: 'Suggest the fields a public query can use',
    options: [{ name: '--form', type: 'string', placeholder: '<token>', description: 'Form token' }],
    request: (input) => {
      const form = input.options.form as string | undefined;
      if (!form) throw new UsageError('--form <token> is required');
      return call('listOpensearchQuerySuggestions', { query: { form_token: form } });
    }
  },
  {
    path: ['opensearch', 'create'],
    body: {
      cases: [{ target: { operation: 'createOpensearchQuery' } }],
      given: {
        form_token: 'flag --form'
      }
    },
    summary: 'Create a public query',
    description: 'Ask `opensearch fields --form <token>` which fields a query may search on and return.',
    options: [
      { name: '--form', type: 'string', placeholder: '<token>', description: 'Form the query reads' },
      JSON_OPTION
    ],
    request: (input) => {
      const form = input.options.form as string | undefined;
      if (!form) throw new UsageError('--form <token> is required');
      return call('createOpensearchQuery', {
        body: overriding(payload(input) as Record<string, unknown>, { form_token: form })
      });
    }
  },
  {
    path: ['opensearch', 'edit'],
    body: {
      cases: [{ target: { operation: 'updateOpensearchQuery' } }],
      given: {
        enabled: 'flag --enable or --disable',
        'header.background_image.attachment_id': 'flag --header'
      }
    },
    summary: 'Edit a public query, or turn it on and off',
    description: '--header uploads an image and sets it as the header of the query page in one command.',
    args: [{ name: 'query', required: true, description: 'Public query token' }],
    options: [
      JSON_OPTION,
      { name: '--enable', type: 'boolean', description: 'Turn the query on' },
      { name: '--disable', type: 'boolean', description: 'Turn the query off' },
      { name: '--header', type: 'string', placeholder: '<file>', description: 'Image file to use as the header' }
    ],
    run: async (input, client) => {
      if (input.options.enable && input.options.disable) {
        throw new UsageError('--enable and --disable are opposites, pass one');
      }
      const rest = (input.options.json as Record<string, unknown> | undefined) ?? {};
      const enabled = input.options.enable ? true : input.options.disable ? false : undefined;
      const body = overriding(rest, { enabled });
      const header = input.options.header as string | undefined;
      if (header) {
        // A query's header goes up as one of its form's images, the way a theme's does.
        const image = await uploadFormImage(client, header, 'opensearch_header');
        body.header = { background_image: { attachment_id: image } };
      }
      return client.request(call('updateOpensearchQuery', { path: { query_token: input.args.query }, body }));
    },
    examples: ['jinshuju opensearch edit Qy7nR3 --disable', 'jinshuju opensearch edit Qy7nR3 --header ./banner.png']
  },
  {
    path: ['opensearch', 'delete'],
    summary: 'Delete a public query',
    description:
      'Its link stops working for good and nothing restores it. To close the link for now and keep ' +
      'the query, `opensearch edit <query> --disable` instead.',
    args: [{ name: 'query', required: true, description: 'Public query token' }],
    options: [YES_OPTION],
    request: (input) => {
      confirmed(input, `Deleting public query ${input.args.query}`);
      return call('deleteOpensearchQuery', { path: { query_token: input.args.query } });
    },
    examples: ['jinshuju opensearch delete Qy7nR3 --yes']
  }
];
