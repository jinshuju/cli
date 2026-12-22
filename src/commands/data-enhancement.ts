import type { HttpRequest } from '../http.js';
import { CONTAINER_OPTIONS, JSON_OPTION, UsageError, resolveContainer, type OptionSpec } from '../options.js';
import { bodyChoices, call, type CallParts, type OperationId } from '../spec.js';
import { YES_OPTION, confirmed, overriding } from './shared.js';
import type { Command, CommandInput } from './types.js';

export const DATA_ENHANCEMENT_NOTE =
  'Configure a company or express lookup on a text field of a form or table. ' +
  'Company lookups fill 工商信息 such as tax numbers, legal representatives, invoice addresses and bank details; ' +
  'express lookups fill 物流信息 such as delivery status and tracking history. ' +
  'Available output keys: ' +
  bodyChoices('updateDataEnhancement', 'outputs[]')?.join(', ') +
  '. ' +
  'The API creates read-only output fields and charges the form owner AI points for lookups. ' +
  'Read data-enhancement create --help before configuring; list after writing to verify fields and points. ' +
  'Deleting a lookup deletes its output fields and data.';

const LOOKUP = { name: 'id', required: true, description: 'Data enhancement id from data-enhancement list' };
const OUTPUTS: OptionSpec = {
  name: '--outputs',
  type: 'list',
  placeholder: '<output,...>',
  description:
    'Complete list of outputs wanted; omitted outputs lose their fields. Choices: ' +
    bodyChoices('updateDataEnhancement', 'outputs[]')?.join(', ')
};
const PHONE: OptionSpec = {
  name: '--phone-field',
  type: 'string',
  placeholder: '<api_code>',
  description: 'Express only: field holding the sender or recipient phone; required by SF Express and ZTO'
};

// The API serves both forms and tables under the forms path.
function request(input: CommandInput, operation: OperationId, parts: CallParts = {}): HttpRequest {
  return call(operation, { ...parts, path: { ...parts.path, form_token: resolveContainer(input.options).token } });
}

function body(input: CommandInput): Record<string, unknown> {
  return overriding((input.options.json as Record<string, unknown> | undefined) ?? {}, {
    outputs: input.options.outputs,
    phone_field_api_code: input.options.phone_field
  });
}

export const DATA_ENHANCEMENT: readonly Command[] = [
  {
    path: ['data-enhancement', 'list'],
    summary: 'List company and express lookups, output field codes and the most AI points one entry costs',
    options: CONTAINER_OPTIONS,
    request: (input) => request(input, 'listDataEnhancements'),
    examples: ['jinshuju data-enhancement list --form Kp7mQ2']
  },
  {
    path: ['data-enhancement', 'create'],
    body: {
      cases: [{ target: { operation: 'createDataEnhancement' } }],
      given: {
        trigger_field_api_code: 'flag --trigger-field',
        phone_field_api_code: 'flag --phone-field'
      }
    },
    summary: 'Automatically fill company information or express tracking into read-only fields',
    description:
      'Read `jinshuju field list --form <token>` first and choose an existing single-line or multi-line text field as the trigger. ' +
      'The server creates the output fields after it; do not create or write those fields yourself. ' +
      'One lookup per trigger: list and edit the existing one rather than creating it again. ' +
      'The account must have data enhancement enabled. ' +
      'On the fill page a visitor picks a company from suggestions shown while typing, abbreviations included, ' +
      'or enters a tracking number, and sees the outputs at once. ' +
      'Entries written through the CLI, the API or an import are filled after they are saved and match a company ' +
      'by its full name or tax number only; an abbreviation fills nothing. ' +
      "Lookups spend the form owner's AI points: filling one entry costs at most the points in the answer, " +
      'a company looked up again within 24 hours costs nothing, and on the fill page each company search ' +
      'a visitor runs while typing costs 2 more points and each express query 1 more point. ' +
      'An express lookup needs the sender or recipient phone field for SF and ZTO. ' +
      'Creating a lookup does not itself fill existing entries.',
    options: [
      ...CONTAINER_OPTIONS,
      {
        name: '--type',
        type: 'string',
        choices: bodyChoices('createDataEnhancement', 'type'),
        placeholder: '<company|express>',
        description: 'Lookup source'
      },
      {
        name: '--trigger-field',
        type: 'string',
        placeholder: '<api_code>',
        description: 'Existing text field containing the company name / tax number or tracking number'
      },
      OUTPUTS,
      PHONE,
      JSON_OPTION
    ],
    request: (input) => {
      const payload = overriding(body(input), {
        type: input.options.type,
        trigger_field_api_code: input.options.trigger_field
      });
      for (const key of ['type', 'trigger_field_api_code', 'outputs']) {
        if (payload[key] === undefined) throw new UsageError(`${key} is required: use its flag or --json`);
      }
      return request(input, 'createDataEnhancement', { body: payload });
    },
    payload: [
      '{"type":"company","trigger_field_api_code":"field_1","outputs":["tax_number","legal_person"]}',
      '',
      'Choose field codes with jinshuju field list --form <token>.'
    ],
    examples: [
      'jinshuju data-enhancement create --form Kp7mQ2 --type company --trigger-field field_1 --outputs tax_number,legal_person,invoice_address',
      'jinshuju data-enhancement create --table Vn4xR8 --type express --trigger-field field_2 --phone-field field_3 --outputs state,company,latest_trace,updated_at'
    ]
  },
  {
    path: ['data-enhancement', 'edit'],
    body: {
      cases: [{ target: { operation: 'updateDataEnhancement' } }],
      given: {
        phone_field_api_code: 'flag --phone-field'
      }
    },
    summary: 'Change the outputs or phone field of a lookup',
    description:
      'List first. outputs replaces the whole selection, not just additions: include every output you want to keep. ' +
      'An omitted output loses its field; putting it back restores the field and the values it had. ' +
      'New outputs get read-only fields automatically. Omit outputs to keep the current selection. ' +
      'Use --json \'{"phone_field_api_code":null}\' to clear the phone field of an express lookup. ' +
      'The type and trigger cannot be changed by editing. Read the configuration and `jinshuju field list --form <token>` back after writing.',
    args: [LOOKUP],
    options: [...CONTAINER_OPTIONS, OUTPUTS, PHONE, JSON_OPTION],
    request: (input) => {
      const payload = body(input);
      if (Object.keys(payload).length === 0)
        throw new UsageError('Give --outputs, --phone-field or --json to change the lookup');
      return request(input, 'updateDataEnhancement', { path: { id: input.args.id }, body: payload });
    },
    payload: [
      '{"outputs":["tax_number","legal_person","invoice_address"]}',
      '',
      'To clear an express phone field: {"phone_field_api_code":null}'
    ],
    examples: [
      'jinshuju data-enhancement edit 6b1600000000000000000001 --form Kp7mQ2 --outputs tax_number,legal_person,invoice_address'
    ]
  },
  {
    path: ['data-enhancement', 'delete'],
    summary: 'Delete a lookup together with its output fields and their data',
    description:
      'Deletes the output fields and their data. List first and check the output field codes and their data before deleting.',
    args: [LOOKUP],
    options: [...CONTAINER_OPTIONS, YES_OPTION],
    request: (input) => {
      confirmed(input, `Deleting data enhancement ${input.args.id}`, 'also deletes its output fields and their data');
      return request(input, 'deleteDataEnhancement', { path: { id: input.args.id } });
    }
  }
];
