import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import LoginScreen from '../../app/login';
import { renderWithApollo } from '../components/domain/__tests__/helpers';
import {
  configQuery,
  setup,
  setupProvider,
  setupQuery,
  WINDOW_ENDS_AT,
} from '../components/domain/sso/__tests__/fixtures';
import { setupWindowEnd } from '../components/domain/sso/sso-settings';

// The screen lives under app/app, which Expo Router reads as routes, so its test sits here.

const search = vi.hoisted(() => ({ params: {} as { error?: string } }));

vi.mock('expo-router', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useLocalSearchParams: () => search.params,
}));

/** An instance that has accounts: nobody signed out may pair, and there is no window. */
const CLAIMED = setup({ canPair: false });

describe('LoginScreen', () => {
  it('offers the email form when the instance can send links', async () => {
    renderWithApollo(<LoginScreen />, [configQuery(), setupQuery(CLAIMED)]);
    expect(await screen.findByRole('button', { name: 'Send sign-in link' })).toBeTruthy();
  });

  it('offers the email form under SECURE_LOCAL_NET with no mail', async () => {
    renderWithApollo(<LoginScreen />, [configQuery({ secureLocalNet: true, magicLink: false }), setupQuery(CLAIMED)]);
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('offers a button for each provider, linking to its sign-in', async () => {
    renderWithApollo(<LoginScreen />, [configQuery({ providers: ['heautou', 'keycloak'] }), setupQuery(CLAIMED)]);
    const heautou = await screen.findByRole('link', { name: 'Sign in with heautou' });
    expect(heautou.getAttribute('href')).toBe('http://ethos.test/api/auth/oidc-pairing/sign-in/heautou');
    expect(screen.getByRole('link', { name: 'Sign in with keycloak' })).toBeTruthy();
    expect(screen.getByText('or sign in by email')).toBeTruthy();
  });

  it('hides the email form when only a provider signs in', async () => {
    renderWithApollo(<LoginScreen />, [configQuery({ magicLink: false, providers: ['heautou'] }), setupQuery(CLAIMED)]);
    expect(await screen.findByText('Sign in with heautou')).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
    expect(screen.queryByText('or sign in by email')).toBeNull();
  });

  it('says sign-in is not set up, with no form, when nothing signs in', async () => {
    renderWithApollo(<LoginScreen />, [configQuery({ magicLink: false }), setupQuery(CLAIMED)]);
    expect(await screen.findByText('Sign-in is not set up')).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
  });

  it('says a sign-in through a provider failed', async () => {
    search.params = { error: 'state_mismatch' };
    try {
      renderWithApollo(<LoginScreen />, [configQuery({ providers: ['heautou'] }), setupQuery(CLAIMED)]);
      expect(await screen.findByText("Signing in didn't work")).toBeTruthy();
      expect(screen.getByText(/state_mismatch/)).toBeTruthy();
    } finally {
      search.params = {};
    }
  });

  it('offers to set sign-in up on a new instance, and says until when', async () => {
    const open = setup({ setupWindowEndsAt: WINDOW_ENDS_AT });
    renderWithApollo(<LoginScreen />, [configQuery(), setupQuery(open)]);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Set up sign-in' }));
    expect(await screen.findByText(`Open until ${setupWindowEnd(WINDOW_ENDS_AT)}`)).toBeTruthy();
    expect(screen.getByText(/Restart the server to open it again/)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Setup URL' })).toBeTruthy();
  });

  it('offers setting up beside a provider already paired, while the window is open', async () => {
    const open = setup({ setupWindowEndsAt: WINDOW_ENDS_AT, providers: [setupProvider('heautou')] });
    renderWithApollo(<LoginScreen />, [configQuery({ providers: ['heautou'] }), setupQuery(open)]);
    expect(await screen.findByRole('button', { name: 'Set up sign-in' })).toBeTruthy();
    expect(screen.getByText('Sign in with heautou')).toBeTruthy();
  });

  it('says the window has closed on a new instance, and how to open it again', async () => {
    const closed = setup({ canPair: false, setupWindowEndsAt: WINDOW_ENDS_AT });
    renderWithApollo(<LoginScreen />, [configQuery(), setupQuery(closed)]);
    expect(await screen.findByText('Setting sign-in up here has closed')).toBeTruthy();
    expect(screen.getByText(/Restart the server to open it again/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up sign-in' })).toBeNull();
  });

  it('offers no setting up once the instance has accounts', async () => {
    renderWithApollo(<LoginScreen />, [configQuery(), setupQuery(CLAIMED)]);
    expect(await screen.findByRole('button', { name: 'Send sign-in link' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up sign-in' })).toBeNull();
    expect(screen.queryByText('Setting sign-in up here has closed')).toBeNull();
  });
});
