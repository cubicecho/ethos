import type { MockedResponse } from '@apollo/client/testing';
import { GraphQLError } from 'graphql';
import type { SsoSource } from '@/__generated__/graphql';
import { AuthConfigDocument, PairSsoDocument, SsoSetupDocument, UnpairSsoDocument } from '@/lib/graphql';
import type { SsoSetup } from '../sso-settings';

// The sign-in setup as the server serves it, for the login page's and Settings' tests.

/** When a new instance's setup window closes, in the tests that have one. */
export const WINDOW_ENDS_AT = '2026-09-17T10:15:00.000Z';

/** The issuer every stand-in provider lives under. */
const ISSUER = 'https://id.example.com/oidc';

/**
 * One provider, as `ssoSetup` lists it.
 *
 * @param providerId - Its id.
 * @param [source] - Where it came from. Paired, by default.
 * @returns The provider.
 */
export function setupProvider(providerId: string, source: SsoSource = 'PAIRED'): SsoSetup['providers'][number] {
  return {
    __typename: 'SsoProviderSetup',
    providerId,
    name: providerId,
    source,
    issuer: `${ISSUER}/${providerId}`,
    redirectUri: `http://ethos.test/api/auth/sso/callback/${providerId}`,
  };
}

/**
 * What `ssoSetup` answers.
 *
 * @param [overrides] - The fields a test is about.
 * @returns The setup: nothing paired, and the caller may pair.
 */
export function setup(overrides: Partial<SsoSetup> = {}): SsoSetup {
  return {
    __typename: 'SsoSetup',
    canPair: true,
    maxProviders: 5,
    setupWindowEndsAt: null,
    providers: [],
    ...overrides,
  };
}

/**
 * The `ssoSetup` query, answered.
 *
 * @param answer - What it answers.
 * @returns The mock.
 */
export function setupQuery(answer: SsoSetup): MockedResponse {
  return { request: { query: SsoSetupDocument }, result: { data: { ssoSetup: answer } } };
}

/**
 * The `authConfig` query, answered.
 *
 * @param [options] - Which ways of signing in the instance offers. Only a link, by default.
 * @returns The mock.
 */
export function configQuery({
  secureLocalNet = false,
  magicLink = true,
  providers = [] as string[],
} = {}): MockedResponse {
  return {
    request: { query: AuthConfigDocument },
    result: {
      data: {
        authConfig: {
          __typename: 'AuthConfig',
          secureLocalNet,
          magicLink,
          ssoProviders: providers.map((providerId) => ({
            __typename: 'SsoProvider',
            providerId,
            name: providerId,
            signInUrl: `http://ethos.test/api/auth/oidc-pairing/sign-in/${providerId}`,
          })),
        },
      },
    },
  };
}

/**
 * The `pairSso` mutation, answered with a setup or refused.
 *
 * @param setupUrl - The URL it is sent.
 * @param answer - The setup it answers, or the error it is refused with.
 * @returns The mock.
 */
export function pairMutation(setupUrl: string, answer: SsoSetup | GraphQLError): MockedResponse {
  return {
    request: { query: PairSsoDocument, variables: { setupUrl } },
    result: answer instanceof GraphQLError ? { errors: [answer] } : { data: { pairSso: answer } },
  };
}

/**
 * The `unpairSso` mutation, answered with a setup or refused.
 *
 * @param providerId - The provider it is sent.
 * @param answer - The setup it answers, or the error it is refused with.
 * @returns The mock.
 */
export function unpairMutation(providerId: string, answer: SsoSetup | GraphQLError): MockedResponse {
  return {
    request: { query: UnpairSsoDocument, variables: { providerId } },
    result: answer instanceof GraphQLError ? { errors: [answer] } : { data: { unpairSso: answer } },
  };
}
