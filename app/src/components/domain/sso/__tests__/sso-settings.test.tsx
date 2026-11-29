import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraphQLError } from 'graphql';
import { describe, expect, it } from 'vitest';
import { SsoSetupDocument } from '@/lib/graphql';
import { renderWithApollo } from '../../__tests__/helpers';
import { SsoSettings } from '../sso-settings';
import { configQuery, pairMutation, setup, setupProvider, setupQuery, unpairMutation } from './fixtures';

// Settings' sign-in body, as the admin sees it: every provider the login page
// offers, a Disconnect for each paired one, and the paste form while there is room.

const SETUP_URL = 'https://id.example.com/oidc#setup=abc&name=keycloak';

describe('SsoSettings', () => {
  it('says there are none, and offers the paste form', async () => {
    renderWithApollo(<SsoSettings />, [setupQuery(setup())]);
    expect(await screen.findByText('No providers yet. Paste a setup URL to pair one.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Setup URL' })).toBeInTheDocument();
  });

  it('lists each provider, with a Disconnect for a paired one', async () => {
    renderWithApollo(<SsoSettings />, [
      setupQuery(setup({ providers: [setupProvider('heautou'), setupProvider('keycloak')] })),
    ]);
    const list = await screen.findByRole('list', { name: 'Sign-in providers' });
    expect(within(list).getByText('Sign in with heautou')).toBeInTheDocument();
    expect(within(list).getByText('Paired with https://id.example.com/oidc/heautou.')).toBeInTheDocument();
    expect(within(list).getByText('Sign in with keycloak')).toBeInTheDocument();
    expect(within(list).getAllByRole('button', { name: 'Disconnect' })).toHaveLength(2);
    // There is room for more.
    expect(screen.getByRole('textbox', { name: 'Setup URL' })).toBeInTheDocument();
  });

  it("lists the environment's provider with its redirect URI, and no way to disconnect it", async () => {
    renderWithApollo(<SsoSettings />, [setupQuery(setup({ providers: [setupProvider('oidc', 'ENV')] }))]);
    expect(await screen.findByText('Sign in with oidc')).toBeInTheDocument();
    expect(screen.getByText('OIDC_ISSUER')).toBeInTheDocument();
    expect(screen.getByText('http://ethos.test/api/auth/sso/callback/oidc')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
  });

  it('says when the limit is reached, and hides the paste form', async () => {
    const providers = ['a', 'b'].map((id) => setupProvider(id));
    renderWithApollo(<SsoSettings />, [setupQuery(setup({ maxProviders: 2, providers }))]);
    expect(await screen.findByText('2 providers are paired')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Setup URL' })).toBeNull();
  });

  it('pairs a provider from a pasted setup URL, and lists it', async () => {
    const user = userEvent.setup();
    const after = setup({ providers: [setupProvider('keycloak')] });
    renderWithApollo(<SsoSettings />, [
      setupQuery(setup()),
      pairMutation(SETUP_URL, after),
      setupQuery(after),
      configQuery({ providers: ['keycloak'] }),
    ]);
    await user.type(await screen.findByRole('textbox', { name: 'Setup URL' }), `  ${SETUP_URL}  `);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('Sign in with keycloak')).toBeInTheDocument();
  });

  it('says why a provider would not pair', async () => {
    const user = userEvent.setup();
    const refusal = new GraphQLError('This setup URL has expired. Ask your provider for a new one.', {
      extensions: { code: 'BAD_USER_INPUT', reason: 'EXPIRED' },
    });
    renderWithApollo(<SsoSettings />, [setupQuery(setup()), pairMutation(SETUP_URL, refusal)]);
    await user.type(await screen.findByRole('textbox', { name: 'Setup URL' }), SETUP_URL);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('Could not pair')).toBeInTheDocument();
    expect(screen.getByText(/Ask your provider for a new one/)).toBeInTheDocument();
  });

  it('disconnects a provider once confirmed', async () => {
    const user = userEvent.setup();
    const before = setup({ providers: [setupProvider('heautou')] });
    renderWithApollo(<SsoSettings />, [
      setupQuery(before),
      unpairMutation('heautou', setup()),
      setupQuery(setup()),
      configQuery(),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/the one for device apps too/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('No providers yet. Paste a setup URL to pair one.')).toBeInTheDocument();
  });

  it('says why a provider could not be disconnected', async () => {
    const user = userEvent.setup();
    const refusal = new GraphQLError('Only the admin can change how people sign in.', {
      extensions: { code: 'FORBIDDEN', reason: 'NOT_ALLOWED_TO_PAIR' },
    });
    renderWithApollo(<SsoSettings />, [
      setupQuery(setup({ providers: [setupProvider('heautou')] })),
      unpairMutation('heautou', refusal),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Could not disconnect')).toBeInTheDocument();
    expect(screen.getByText('Only the admin can change how people sign in.')).toBeInTheDocument();
  });

  it('says it could not load, and asks again', async () => {
    renderWithApollo(<SsoSettings />, [
      { request: { query: SsoSetupDocument }, error: new Error('boom') },
      setupQuery(setup()),
    ]);
    const retry = await screen.findByRole('button', { name: /try again/i });
    await userEvent.setup().click(retry);
    await waitFor(() =>
      expect(screen.getByText('No providers yet. Paste a setup URL to pair one.')).toBeInTheDocument(),
    );
  });
});
