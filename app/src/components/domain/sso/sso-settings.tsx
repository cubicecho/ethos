import { useMutation, useQuery } from '@apollo/client';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { SsoSetupQuery } from '@/__generated__/graphql';
import { useAppForm } from '@/components/app-form';
import { ConfirmButton } from '@/components/confirm-button';
import { LoadFailure } from '@/components/domain/query/load-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { Alert } from '@/components/ui/alert';
import { Code } from '@/components/ui/code';
import { Form } from '@/components/ui/form';
import { describeError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { PairSsoDocument, SsoSetupDocument, UnpairSsoDocument } from '@/lib/graphql';

// Pairing the instance with OIDC providers (heautou, or any that supports Dynamic
// Client Registration) by pasting the setup URL each gives you. The login page's
// buttons are `authConfig.ssoProviders`, so both queries are asked again after a
// change: neither answer has an id to update in place.

const REFETCH = { refetchQueries: ['SsoSetup', 'AuthConfig'], awaitRefetchQueries: true };

/** What a provider with no name of its own is called. Matches the server's default. */
const UNNAMED = 'SSO';

/** What the paste field says to whoever is about to add a provider. */
const PAIRING_HINT =
  "Your provider's admin makes this for Ethos. It works once, and only for a short while. Anyone the provider vouches for can sign in as their address here.";

/** What `ssoSetup` answers. */
export type SsoSetup = SsoSetupQuery['ssoSetup'];
/** One of the providers it lists. */
type SsoProviderSetup = SsoSetup['providers'][number];

/**
 * Whether another provider can be paired beside the ones there are.
 *
 * @param setup - What `ssoSetup` answered.
 * @returns True while fewer than `maxProviders` are paired. The environment's provider is not counted.
 */
export function hasRoomForProvider(setup: SsoSetup): boolean {
  const paired = setup.providers.filter((provider) => provider.source === 'PAIRED');
  return paired.length < setup.maxProviders;
}

/**
 * Says when pairing from the login page closes, for an instance with no accounts.
 *
 * @param endsAt - `ssoSetup.setupWindowEndsAt`.
 * @returns The time, written out.
 */
export function setupWindowEnd(endsAt: string | null | undefined): string {
  return endsAt ? formatDateTime(endsAt) : 'a few minutes after it started';
}

type PairSsoFormProps = {
  /** Called with the new provider's name once it is paired. */
  onPaired?: ((name: string) => void) | undefined;
};

/** The paste-and-connect form. The server decides who may pair; this only asks. */
export function PairSsoForm({ onPaired }: PairSsoFormProps) {
  const [pairSso] = useMutation(PairSsoDocument, REFETCH);
  const known = useQuery(SsoSetupDocument).data?.ssoSetup.providers ?? [];
  const [error, setError] = useState<string | null>(null);

  const form = useAppForm({
    defaultValues: { setupUrl: '' },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      try {
        const { data } = await pairSso({ variables: { setupUrl: value.setupUrl.trim() } });
        formApi.reset();
        const knownIds = new Set(known.map((provider) => provider.providerId));
        const added = data?.pairSso.providers.find((provider) => knownIds.has(provider.providerId) === false);
        onPaired?.(added?.name ?? UNNAMED);
      } catch (cause) {
        setError(describeError(cause));
      }
    },
  });

  return (
    <form.AppForm>
      <Form className="gap-4">
        {error ? <Alert variant="destructive" title="Could not pair" description={error} /> : null}
        <form.AppField
          name="setupUrl"
          validators={{ onChange: ({ value }) => (value.trim() === '' ? 'Paste the setup URL.' : undefined) }}
        >
          {(field) => (
            <field.InputField
              label="Setup URL"
              type="url"
              placeholder="https://id.example.com/oidc#setup=…"
              description={PAIRING_HINT}
            />
          )}
        </form.AppField>
        <form.SubmitButton createLabel="Connect" loadingLabel="Connecting…" />
      </Form>
    </form.AppForm>
  );
}

/**
 * Says where a provider came from and what it signs in through.
 *
 * @param provider - One of `ssoSetup`'s providers.
 * @returns The row's description.
 */
function providerDetails(provider: SsoProviderSetup) {
  if (provider.source === 'ENV') {
    return (
      <>
        Set by <Code>OIDC_ISSUER</Code> in the server's environment, so it is changed there. Its redirect URI is{' '}
        <Code>{provider.redirectUri}</Code>.
      </>
    );
  }
  return provider.issuer ? `Paired with ${provider.issuer}.` : 'Paired.';
}

/**
 * Settings' sign-in body: the providers the login page offers, a disconnect for each paired one, and a paste field
 * to add another. A provider set in the server's environment is listed but cannot be changed here. Settings shows it
 * to the admin only.
 */
export function SsoSettings() {
  const { data, error, refetch } = useQuery(SsoSetupDocument);
  const [unpairSso] = useMutation(UnpairSsoDocument, REFETCH);
  const [unpairing, setUnpairing] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const setup = data?.ssoSetup;

  if (setup === undefined) {
    return error ? <LoadFailure error={error} onRetry={() => refetch()} what="the sign-in setup" compact /> : null;
  }

  async function unpair(providerId: string) {
    setActionError(null);
    setUnpairing(providerId);
    try {
      await unpairSso({ variables: { providerId } });
    } catch (cause) {
      setActionError(describeError(cause));
    } finally {
      setUnpairing(null);
    }
  }

  const hasRoom = hasRoomForProvider(setup);

  return (
    <View className="gap-4">
      {actionError ? <Alert variant="destructive" title="Could not disconnect" description={actionError} /> : null}
      {setup.providers.length === 0 ? (
        <Text className="text-foreground/60 text-sm">No providers yet. Paste a setup URL to pair one.</Text>
      ) : (
        <List
          label="Sign-in providers"
          contentSlot={setup.providers.map((provider) => (
            <ListItem
              key={provider.providerId}
              title={`Sign in with ${provider.name}`}
              description={providerDetails(provider)}
              actionSlot={
                provider.source === 'PAIRED' && setup.canPair ? (
                  <ConfirmButton
                    content="Disconnect"
                    variant="destructive-outline"
                    loading={unpairing === provider.providerId}
                    title={`Disconnect ${provider.name}?`}
                    description="Its button leaves the login page, and Ethos's clients are deleted at the provider, the one for device apps too. Accounts stay, and can still sign in with an emailed link or another provider."
                    confirmLabel="Disconnect"
                    onConfirm={() => void unpair(provider.providerId)}
                  />
                ) : undefined
              }
            />
          ))}
        />
      )}
      {setup.canPair && hasRoom ? <PairSsoForm /> : null}
      {setup.canPair && hasRoom === false ? (
        <Alert
          variant="info"
          title={`${setup.maxProviders} providers are paired`}
          description="That is as many as an instance can have. Disconnect one to add another."
        />
      ) : null}
    </View>
  );
}
