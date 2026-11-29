import { useMutation, useQuery } from '@apollo/client';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Text } from 'react-native';
import { useAppForm } from '@/components/app-form';
import { CenteredCardLayout } from '@/components/centered-card-layout';
import { hasRoomForProvider, PairSsoForm, setupWindowEnd } from '@/components/domain/sso/sso-settings';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { Form } from '@/components/ui/form';
import { CircleCheck } from '@/components/ui/icons';
import { SegmentedButton, SegmentedGroup } from '@/components/ui/segmented';
import { setToken } from '@/lib/auth';
import { describeError } from '@/lib/errors';
import { AuthConfigDocument, SignInMagicLinkDocument, SsoSetupDocument } from '@/lib/graphql';

/** The login page's two faces, while a new instance can still set sign-in up from here. */
const Mode = {
  SignIn: 'sign-in',
  SetUp: 'set-up',
} as const;
type Mode = (typeof Mode)[keyof typeof Mode];

/**
 * Asks for an address, and either emails it a sign-in link or signs it straight in, when the instance
 * can do either; with no SMTP_URL and no SECURE_LOCAL_NET there is no address field at all. Each OIDC
 * provider the instance has gets a button, first, and a sign-in there that failed comes back here with
 * `?error=`. A new instance, with no accounts, also offers to pair one for the first minutes after the
 * server starts, so whoever installs it can set sign-in up before there is an admin to ask.
 */
export default function LoginScreen() {
  const router = useRouter();
  const { error: ssoError } = useLocalSearchParams<{ error?: string }>();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(Mode.SignIn);
  const [paired, setPaired] = useState<string | null>(null);
  const configQuery = useQuery(AuthConfigDocument);
  const setup = useQuery(SsoSetupDocument).data?.ssoSetup;
  const [signInMagicLink, { error }] = useMutation(SignInMagicLinkDocument);

  const config = configQuery.data?.authConfig;
  const providers = config?.ssoProviders ?? [];
  const isLocalNet = config?.secureLocalNet === true;
  // The address alone signs in, or it is where a link is mailed. With neither, the form is a dead end.
  const offersEmail = isLocalNet || config?.magicLink === true;
  // Only once the server has answered: a form that is merely still loading is not a broken instance.
  const cannotSignIn = config !== undefined && !offersEmail && providers.length === 0;
  // The window is only for an instance with no accounts: once there is one, the admin pairs from Settings.
  const isNewInstance = setup !== undefined && setup.setupWindowEndsAt !== null;
  const offerSetup = isNewInstance && setup.canPair && hasRoomForProvider(setup);
  const isWindowClosed = isNewInstance && setup.canPair === false;

  const form = useAppForm({
    defaultValues: { email: '' },
    onSubmit: ({ value }) => send(value.email.trim()),
  });

  async function send(email: string) {
    setSentTo(null);
    try {
      const { data } = await signInMagicLink({ variables: { email } });
      const result = data?.signInMagicLink;
      if (!result) {
        return;
      }
      // Under SECURE_LOCAL_NET the server answers with a session instead of sending a link.
      if (result.token) {
        setToken(result.token);
        router.replace('/');
        return;
      }
      setSentTo(email);
    } catch {
      // Rendered from `error` below.
    }
  }

  const signInForm = (
    <>
      {offersEmail ? (
        <form.AppForm>
          <Form className="gap-4">
            <form.AppField
              name="email"
              validators={{ onChange: ({ value }) => (value.trim() === '' ? 'Enter your email.' : undefined) }}
            >
              {(field) => <field.InputField label="Email" type="email" placeholder="you@example.com" />}
            </form.AppField>
            <form.SubmitButton
              createLabel={isLocalNet ? 'Sign in' : 'Send sign-in link'}
              loadingLabel={isLocalNet ? 'Signing in…' : 'Sending…'}
            />
          </Form>
        </form.AppForm>
      ) : null}

      {configQuery.error ? <Alert variant="destructive" description={describeError(configQuery.error)} /> : null}
      {error ? <Alert variant="destructive" description={describeError(error)} /> : null}

      {cannotSignIn ? (
        <Alert
          variant="destructive"
          title="Sign-in is not set up"
          description={
            <>
              This instance has no way to sign anyone in. Whoever runs it needs to set <Code>SMTP_URL</Code>, an OpenID
              Connect provider, or <Code>SECURE_LOCAL_NET=true</Code> on a private network.
            </>
          }
        />
      ) : null}

      {sentTo ? (
        <Alert
          iconSlot={<CircleCheck />}
          title="Check your email"
          description={`A sign-in link is on its way to ${sentTo}. It works once, and for 15 minutes.`}
        />
      ) : null}
    </>
  );

  return (
    <CenteredCardLayout
      className="bg-background"
      level={1}
      title="Ethos"
      description="Habits, and the days you keep them."
      contentClassName="gap-4"
      contentSlot={
        <>
          {offerSetup ? (
            <SegmentedGroup
              aria-label="Sign in or set up"
              value={mode}
              onValueChange={(next) => setMode(next as Mode)}
              className="self-center"
            >
              <SegmentedButton value={Mode.SignIn}>Sign in</SegmentedButton>
              <SegmentedButton value={Mode.SetUp}>Set up sign-in</SegmentedButton>
            </SegmentedGroup>
          ) : null}

          {offerSetup && mode === Mode.SetUp ? (
            <>
              <Text className="text-foreground/60 text-sm">
                Pair Ethos with an OpenID Connect provider, such as heautou, and its button joins the emailed link here.
                Paste the setup URL its admin made for Ethos.
              </Text>
              <Alert
                variant="info"
                title={`Open until ${setupWindowEnd(setup?.setupWindowEndsAt)}`}
                description="A provider can be paired from this page only in the first minutes after the server starts. Restart the server to open it again, or pair from Settings once you have signed in."
              />
              <PairSsoForm
                onPaired={(name) => {
                  setPaired(name);
                  setMode(Mode.SignIn);
                }}
              />
            </>
          ) : (
            <>
              {paired ? (
                <Alert
                  variant="info"
                  title={`Paired with ${paired}`}
                  description="Sign in with it below. The first account to sign in runs this instance."
                />
              ) : null}
              {ssoError ? (
                <Alert
                  variant="destructive"
                  title="Signing in didn't work"
                  description={`The sign-in came back with ${ssoError}. Try again, or ask whoever runs this instance.`}
                />
              ) : null}
              {isWindowClosed ? (
                <Alert
                  variant="info"
                  title="Setting sign-in up here has closed"
                  description={`A provider could be paired from this page until ${setupWindowEnd(setup?.setupWindowEndsAt)}, in the first minutes after the server started. Restart the server to open it again, or sign in another way and pair from Settings.`}
                />
              ) : null}
              {providers.length > 0 ? (
                <>
                  {providers.map((provider) => (
                    // A plain link, not the router's: the server sends the browser on to the provider.
                    <Button
                      key={provider.providerId}
                      content={`Sign in with ${provider.name}`}
                      linkSlot={<a href={provider.signInUrl} />}
                    />
                  ))}
                  {offersEmail ? (
                    <Text className="text-center text-foreground/60 text-sm">or sign in by email</Text>
                  ) : null}
                </>
              ) : null}
              {signInForm}
            </>
          )}
        </>
      }
    />
  );
}
