import { DeleteOutcome } from './registration.ts';

// The endpoints' documented shapes. better-auth serves them as OpenAPI, and @cubicecho/graphql-better-auth
// builds GraphQL types from them, so each field a client reads is named and described here.

/** A response body, as better-auth's endpoint metadata takes it. */
function documented(description: string, schema: Record<string, unknown>) {
  return {
    openapi: {
      description,
      responses: { '200': { description: 'Success', content: { 'application/json': { schema } } } },
    },
  };
}

const PROVIDER_SCHEMA = {
  type: 'object',
  description: 'A sign-in provider.',
  properties: {
    providerId: { type: 'string', description: 'Its id, and the last part of its callback path.' },
    name: { type: 'string', description: 'What the sign-in button calls it.' },
    source: {
      type: 'string',
      enum: ['env', 'paired'],
      description: '`env` when the server environment sets it, `paired` when a setup URL added it.',
    },
    issuer: {
      type: 'string',
      nullable: true,
      description: 'Its issuer URL. Only for a caller who may change how people sign in.',
    },
  },
  required: ['providerId', 'name', 'source'],
};

/** `listOidcProviders`. */
export const LIST_METADATA = documented('The sign-in providers, and whether the caller may change them.', {
  type: 'object',
  properties: {
    canPair: { type: 'boolean', description: 'Whether the caller may pair and unpair providers.' },
    providers: { type: 'array', items: PROVIDER_SCHEMA },
  },
  required: ['canPair', 'providers'],
});

/** `pairOidcProvider`. */
export const PAIR_METADATA = documented(
  'Pairs a sign-in provider from the setup URL it gave: registers this app with it and keeps it.',
  PROVIDER_SCHEMA,
);

/** `unpairOidcProvider`. */
export const UNPAIR_METADATA = documented(
  'Removes a paired sign-in provider, after deleting this app at the provider. It is removed even when the provider cannot be reached.',
  {
    type: 'object',
    properties: {
      providerId: { type: 'string' },
      deletedAtProvider: {
        type: 'string',
        enum: Object.values(DeleteOutcome),
        description: 'What the provider said to deleting this app there.',
      },
    },
    required: ['providerId', 'deletedAtProvider'],
  },
);

/** `verifyOidcSignIn`. */
export const VERIFY_METADATA = documented(
  'Spends the one-time token a provider sign-in ended with, for the session it opened.',
  {
    type: 'object',
    properties: {
      token: { type: 'string', description: 'The session token, sent back as `Authorization: Bearer`.' },
      userId: { type: 'string' },
    },
    required: ['token', 'userId'],
  },
);
